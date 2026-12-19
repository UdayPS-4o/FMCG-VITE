import { useEffect, useRef, type RefObject } from 'react';

/** Festive effects layer: above page content + bottom nav (50), below the promotion popup (90) */
export const FESTIVE_FX_Z = 60;

/**
 * Canvas effects for festival themes (see context/FestivalThemeContext).
 *
 *   <FestiveBurst effect="rockets" | "chakri" playKey={n} />
 *       Full-screen overlay that plays once per playKey and then stops:
 *       a fireworks show: rockets rise and burst over the whole screen for ~7 s;
 *       two decorated chakris spin and spray sparks over the tiles for ~4.5 s.
 *
 *   <FestiveBurst effect="snowfall" | "santa" playKey={n} anchor={headerBottom} />
 *       Christmas: snow drifts down for ~7 s and piles up on the header edge;
 *       Santa's sleigh flies across dropping gifts, then "Merry Christmas".
 *
 *   <FestiveLights />          Diwali: fairy-light curtains + marigold toran
 *   <FestiveTwinkleLights />   Christmas: coloured bulbs in swags + gold star
 *       Fill their (relative) parent. Loop while on screen; pause when
 *       scrolled away or the app is hidden.
 *
 * New festivals get a new effect here plus a matching key in
 * server/routes/app/festivalThemes.js EFFECTS.
 */

interface Particle {
    x: number; y: number; vx: number; vy: number;
    life: number; max: number; color: string; size: number;
    gravity?: number; twinkle?: boolean;
}

/** Sizes a canvas to its CSS box at device pixel ratio (max 2) and returns its 2D context in CSS pixels. */
const fitCanvas = (canvas: HTMLCanvasElement) => {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const { width, height } = canvas.getBoundingClientRect();
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    const ctx = canvas.getContext('2d')!;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    return { ctx, w: width, h: height };
};

const dot = (ctx: CanvasRenderingContext2D, x: number, y: number, r: number, color: string, alpha: number) => {
    ctx.globalAlpha = alpha;
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();
};

/** Soft radial glow. `color` must be '#rrggbb' so it can fade to the same colour at 0 alpha (fading to transparent black would leave a grey haze on light backgrounds). */
const glow = (ctx: CanvasRenderingContext2D, x: number, y: number, r: number, color: string, alpha: number) => {
    const g = ctx.createRadialGradient(x, y, 0, x, y, r);
    g.addColorStop(0, color);
    g.addColorStop(1, `${color}00`);
    ctx.globalAlpha = alpha;
    ctx.fillStyle = g;
    ctx.fillRect(x - r, y - r, r * 2, r * 2);
};

/**
 * Timing: all speeds/lifetimes are in "60 fps frames". Each frame advances by
 * dt = real elapsed time / 16.7 ms, so effects last the same on 60, 90 and
 * 120 Hz phones (and on slow phones that drop frames).
 */
const frameDelta = (now: number, last: number) => (last ? Math.min((now - last) / (1000 / 60), 3) : 1);

/** Moves, draws and culls particles; returns the survivors. */
const stepParticles = (ctx: CanvasRenderingContext2D, parts: Particle[], h: number, tick: number, dt: number) =>
    parts.filter(p => {
        p.x += p.vx * dt; p.y += p.vy * dt; p.vy += (p.gravity ?? 0) * dt; p.vx *= 0.982 ** dt; p.life -= dt;
        const fade = Math.max(p.life / p.max, 0);
        dot(ctx, p.x, p.y, p.size, p.color, p.twinkle ? fade * (0.6 + 0.4 * Math.sin(tick / 3 + p.x)) : fade);
        return p.life > 0 && p.y < h + 10;
    });

/* ── Fireworks show (rockets) ────────────────────────────────────────────────
   Real-looking rockets: a bright head with a tail of sparks rises on a ballistic
   arc and bursts near its apex into one of several shell types. Drawn with
   additive blending, and the canvas is faded a little each frame instead of
   cleared, so every spark leaves a long-exposure streak. Glitter twinkles down
   across the whole page while the show runs, ending in a finale salvo. */

interface Spark {
    x: number; y: number; px: number; py: number; vx: number; vy: number;
    life: number; max: number; color: string; size: number;
    drag: number; gravity: number;
    flicker?: boolean;   // glitter: random brightness each frame
    trail?: number;      // drops a falling gold spark every N frames (willow / palm)
    crackle?: boolean;   // pops into tiny white sparks when it dies
    trailTimer?: number;
}

interface Rocket {
    x: number; y: number; vx: number; vy: number;
    hist: { x: number; y: number }[];
    shell: ShellKind; colors: [string, string];
}

type ShellKind = 'peony' | 'willow' | 'ring' | 'crackle' | 'palm';
const SHELLS: ShellKind[] = ['peony', 'peony', 'willow', 'ring', 'crackle', 'palm'];
// [main, light] pairs; the light shade is the white-hot core of each colour
const SHELL_COLORS: [string, string][] = [
    ['#ff4d6d', '#ffd6de'], ['#ffd166', '#fff3c4'], ['#4dabf7', '#d0ebff'],
    ['#69db7c', '#d3f9d8'], ['#c77dff', '#f1dcff'], ['#ff922b', '#ffe8cc'],
];
const GOLD = ['#ffd27a', '#ffb347', '#fff1c1'];
const GLITTER = ['#ffffff', '#fff6d6', '#ffe08a'];

const SHOW_FRAMES = 420;      // ~7 s of launches at 60 fps
const FINALE_FROM = 340;      // last ~1.3 s: rapid salvo
const GRAVITY = 0.085;        // rocket gravity, px / frame²
const MAX_SPARKS = 1600;      // cap for slow phones

const pick = <T,>(a: T[]) => a[Math.floor(Math.random() * a.length)];
const rand = (a: number, b: number) => a + Math.random() * (b - a);

const createFireworksShow = (ctx: CanvasRenderingContext2D, w: number, h: number) => {
    const S = Math.max(0.8, Math.min(w, h) / 380); // burst size scales with the screen
    let sparks: Spark[] = [];
    let rockets: Rocket[] = [];
    let nextLaunch = 4;
    let flash = 0;
    let flashColor = '#ffffff';

    const spark = (s: Partial<Spark> & { x: number; y: number; vx: number; vy: number; color: string }) => {
        if (sparks.length >= MAX_SPARKS) return;
        const life = s.life ?? 60;
        sparks.push({ px: s.x, py: s.y, life, max: life, size: 1.6, drag: 0.975, gravity: 0.035, ...s } as Spark);
    };

    const launch = () => {
        const x = w * rand(0.12, 0.88);
        const apex = h * rand(0.1, 0.5); // anywhere in the top half, so bursts fill the page
        const startY = h + 10; // from behind the bottom nav
        rockets.push({
            x, y: startY,
            vx: rand(-0.35, 0.35) + (w / 2 - x) * 0.0015, // lean slightly towards the middle
            vy: -Math.sqrt(2 * GRAVITY * (startY - apex)),
            hist: [], shell: pick(SHELLS), colors: pick(SHELL_COLORS),
        });
    };

    const burst = (r: Rocket) => {
        const { x, y } = r;
        const [main, light] = r.colors;
        flash = Math.max(flash, 0.16);
        flashColor = r.shell === 'willow' || r.shell === 'palm' || r.shell === 'crackle' ? '#ffcf6b' : main;
        glow(ctx, x, y, 90 * S, light.length === 7 ? light : '#ffffff', 0.55);

        // White-hot core that dies fast
        for (let k = 0; k < 14; k++) {
            const a = Math.random() * Math.PI * 2, sp = rand(0.5, 2.2) * S;
            spark({ x, y, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp, color: '#ffffff', life: rand(12, 22), size: 2 });
        }

        switch (r.shell) {
            case 'peony': {
                const n = 110;
                for (let k = 0; k < n; k++) {
                    const a = (k / n) * Math.PI * 2 + Math.random() * 0.05;
                    const sp = (3.6 + Math.random() * 0.6) * S * (Math.random() < 0.25 ? 0.65 : 1); // shell edge + inner layer
                    spark({ x, y, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp, color: Math.random() < 0.12 ? light : main, life: rand(65, 90), size: 2.1, flicker: Math.random() < 0.3 });
                }
                break;
            }
            case 'willow': {
                for (let k = 0; k < 85; k++) {
                    const a = Math.random() * Math.PI * 2, sp = rand(2.2, 3.6) * S;
                    spark({ x, y, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp, color: pick(GOLD), life: rand(120, 160), size: 1.7, drag: 0.962, gravity: 0.03, trail: 3 });
                }
                break;
            }
            case 'ring': {
                const tilt = rand(0.35, 0.75), rot = Math.random() * Math.PI;
                for (let k = 0; k < 70; k++) {
                    const a = (k / 70) * Math.PI * 2, sp = 3.8 * S;
                    const cx = Math.cos(a) * sp, cy = Math.sin(a) * sp * tilt; // tilted circle
                    spark({ x, y, vx: cx * Math.cos(rot) - cy * Math.sin(rot), vy: cx * Math.sin(rot) + cy * Math.cos(rot), color: main, life: rand(70, 85), size: 2 });
                }
                for (let k = 0; k < 35; k++) {
                    const a = Math.random() * Math.PI * 2, sp = rand(0.8, 1.8) * S;
                    spark({ x, y, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp, color: light, life: rand(50, 70), size: 1.6, flicker: true });
                }
                break;
            }
            case 'crackle': {
                for (let k = 0; k < 90; k++) {
                    const a = Math.random() * Math.PI * 2, sp = rand(1.5, 4) * S;
                    spark({ x, y, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp, color: pick(GOLD), life: rand(45, 70), size: 1.6, crackle: true });
                }
                break;
            }
            case 'palm': {
                const arms = 9;
                for (let k = 0; k < arms; k++) {
                    const a = (k / arms) * Math.PI * 2 + rand(-0.1, 0.1), sp = rand(3.4, 4.2) * S;
                    spark({ x, y, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp - 0.6, color: '#ffd27a', life: rand(90, 110), size: 3.2, drag: 0.972, gravity: 0.04, trail: 1 });
                }
                for (let k = 0; k < 40; k++) {
                    const a = Math.random() * Math.PI * 2, sp = rand(1, 2.5) * S;
                    spark({ x, y, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp, color: main, life: rand(50, 70), size: 1.6, flicker: true });
                }
                break;
            }
        }
    };

    /** One frame; returns false once the show is completely over. */
    return (tick: number, dt: number) => {
        // Long-exposure fade: keep ~75% of last frame
        ctx.globalCompositeOperation = 'destination-out';
        ctx.globalAlpha = 1;
        ctx.fillStyle = `rgba(0,0,0,${1 - 0.75 ** dt})`;
        ctx.fillRect(0, 0, w, h);
        ctx.globalCompositeOperation = 'lighter';

        // Launch schedule: singles and pairs, then a finale salvo
        if (tick < SHOW_FRAMES && tick >= nextLaunch) {
            if (tick >= FINALE_FROM) { launch(); nextLaunch += rand(7, 12); }
            else {
                launch();
                if (Math.random() < 0.35) launch();
                nextLaunch += rand(26, 48);
            }
        }

        // Sky flash on bursts
        if (flash > 0.01) {
            ctx.globalAlpha = flash * 0.35;
            ctx.fillStyle = flashColor;
            ctx.fillRect(0, 0, w, h);
            flash *= 0.8 ** dt;
        }

        // Glitter drifting down over the whole page while the show runs
        if (tick < SHOW_FRAMES + 60) {
            for (let k = 0, n = Math.round(2 * dt); k < n; k++) {
                spark({ x: Math.random() * w, y: Math.random() * h * 0.7, vx: rand(-0.15, 0.15), vy: rand(0.3, 0.9), color: pick(GLITTER), life: rand(50, 90), size: rand(0.8, 1.6), drag: 0.995, gravity: 0.004, flicker: true });
            }
        }

        // Rockets
        rockets = rockets.filter(r => {
            r.hist.push({ x: r.x, y: r.y });
            if (r.hist.length > 10) r.hist.shift();
            r.vy += GRAVITY * dt;
            r.x += r.vx * dt + Math.sin(tick / 4 + r.x) * 0.15; // slight wobble
            r.y += r.vy * dt;

            // Tapered glowing tail
            for (let i = 1; i < r.hist.length; i++) {
                const t = i / r.hist.length;
                ctx.globalAlpha = t * 0.9;
                ctx.strokeStyle = t > 0.7 ? '#fff4d6' : '#ffb347';
                ctx.lineWidth = 0.6 + t * 2.4;
                ctx.beginPath();
                ctx.moveTo(r.hist[i - 1].x, r.hist[i - 1].y);
                ctx.lineTo(i === r.hist.length - 1 ? r.x : r.hist[i].x, i === r.hist.length - 1 ? r.y : r.hist[i].y);
                ctx.stroke();
            }
            // Sparks falling off the tail
            for (let k = 0, n = Math.round(2 * dt); k < n; k++) {
                spark({ x: r.x + rand(-1.5, 1.5), y: r.y + 4, vx: rand(-0.6, 0.6), vy: rand(0.5, 1.6), color: pick(GOLD), life: rand(14, 26), size: 1.2, drag: 0.96, gravity: 0.05 });
            }
            // Bright head
            glow(ctx, r.x, r.y, 10, '#ffe7a8', 0.9);
            dot(ctx, r.x, r.y, 1.8, '#ffffff', 1);

            if (r.vy >= -0.7) { burst(r); return false; } // apex
            return true;
        });

        // Sparks as short streaks (previous → current position)
        const born: Spark[] = [];
        sparks = sparks.filter(p => {
            p.px = p.x; p.py = p.y;
            p.vx *= p.drag ** dt; p.vy = p.vy * p.drag ** dt + p.gravity * dt;
            p.x += p.vx * dt; p.y += p.vy * dt;
            p.life -= dt;
            const f = Math.max(p.life / p.max, 0);
            let alpha = f < 0.35 ? f / 0.35 : 1;
            if (p.flicker) alpha *= Math.random() < 0.45 ? 0.25 : 1;
            ctx.globalAlpha = alpha;
            ctx.strokeStyle = p.color;
            ctx.lineWidth = p.size * (0.5 + 0.5 * f);
            ctx.lineCap = 'round';
            ctx.beginPath();
            ctx.moveTo(p.px, p.py);
            ctx.lineTo(p.x + 0.01, p.y + 0.01);
            ctx.stroke();

            if (p.trail) {
                p.trailTimer = (p.trailTimer ?? 0) + dt;
                if (p.trailTimer >= p.trail) {
                    p.trailTimer = 0;
                    born.push({ x: p.x, y: p.y, px: p.x, py: p.y, vx: rand(-0.2, 0.2), vy: rand(0.2, 0.6), life: 28, max: 28, color: pick(GOLD), size: 1, drag: 0.95, gravity: 0.03 });
                }
            }
            if (p.life <= 0) {
                if (p.crackle) {
                    for (let k = 0; k < 3; k++) {
                        const a = Math.random() * Math.PI * 2, sp = rand(0.6, 1.6);
                        born.push({ x: p.x, y: p.y, px: p.x, py: p.y, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp, life: 10, max: 10, color: '#ffffff', size: 1.3, drag: 0.9, gravity: 0, flicker: true });
                    }
                }
                return false;
            }
            return p.y < h + 20 && p.x > -20 && p.x < w + 20;
        });
        if (born.length) sparks.push(...born.slice(0, Math.max(0, MAX_SPARKS - sparks.length)));

        ctx.globalCompositeOperation = 'source-over';
        ctx.globalAlpha = 1;
        return tick < SHOW_FRAMES || rockets.length > 0 || sparks.length > 0;
    };
};

/* ── Chakri (ground spinner) ─────────────────────────────────────────────────
   Drawn like the real thing: a decorated paper wheel (spiral-striped outer coil,
   dotted yellow band, red band with yellow teeth, blue centre) spinning fast,
   with two fire jets on the rim spraying long streaks of gold / white sparks.
   It ignites and speeds up, burns for a few seconds, then slows and fades. */

const CHAKRI_FRAMES = 270;   // ~4.5 s at 60 fps
const CHAKRI_IGNITE = 24;    // spin-up
const CHAKRI_FADE = 45;      // slow down + fade at the end
const SPARK_COLORS = ['#ffffff', '#fff3c4', '#ffd166', '#ffb347', '#ff8c42'];

interface Streak { x: number; y: number; vx: number; vy: number; life: number; max: number; color: string; width: number }

const ring = (ctx: CanvasRenderingContext2D, r0: number, r1: number, color: string) => {
    ctx.beginPath();
    ctx.arc(0, 0, r1, 0, Math.PI * 2);
    ctx.arc(0, 0, r0, 0, Math.PI * 2, true);
    ctx.fillStyle = color;
    ctx.fill();
};

const dotRing = (ctx: CanvasRenderingContext2D, r: number, count: number, size: number, color: string, offset = 0) => {
    ctx.fillStyle = color;
    for (let i = 0; i < count; i++) {
        const a = offset + (i / count) * Math.PI * 2;
        ctx.beginPath();
        ctx.arc(Math.cos(a) * r, Math.sin(a) * r, size, 0, Math.PI * 2);
        ctx.fill();
    }
};

/** The decorated chakri wheel, centred on (0,0), rotated by `angle`. */
const drawChakriDisc = (ctx: CanvasRenderingContext2D, R: number, angle: number) => {
    ctx.save();
    ctx.rotate(angle);

    // Outer coil: red with spiral white / yellow stripes (the wound fuse paper)
    ring(ctx, R * 0.74, R, '#c81e1e');
    const n = 18, step = (Math.PI * 2) / n, twist = 0.45;
    for (let i = 0; i < n; i++) {
        const a = i * step;
        ctx.beginPath();
        ctx.arc(0, 0, R, a, a + step * 0.42);
        ctx.arc(0, 0, R * 0.74, a + step * 0.42 + twist, a + twist, true);
        ctx.closePath();
        ctx.fillStyle = i % 2 ? '#ffffff' : '#ffd23f';
        ctx.fill();
    }
    ctx.lineWidth = Math.max(1.5, R * 0.04);
    ctx.strokeStyle = '#7a0f0f';
    ctx.beginPath(); ctx.arc(0, 0, R, 0, Math.PI * 2); ctx.stroke();

    // Yellow band with red dots
    ring(ctx, R * 0.6, R * 0.74, '#ffd23f');
    dotRing(ctx, R * 0.67, 16, R * 0.035, '#c81e1e');

    // Red band with yellow teeth pointing outwards
    ring(ctx, R * 0.45, R * 0.6, '#e63946');
    ctx.fillStyle = '#ffd23f';
    for (let i = 0; i < 14; i++) {
        const a = (i / 14) * Math.PI * 2, da = Math.PI / 14;
        ctx.beginPath();
        ctx.moveTo(Math.cos(a - da * 0.7) * R * 0.47, Math.sin(a - da * 0.7) * R * 0.47);
        ctx.lineTo(Math.cos(a) * R * 0.585, Math.sin(a) * R * 0.585);
        ctx.lineTo(Math.cos(a + da * 0.7) * R * 0.47, Math.sin(a + da * 0.7) * R * 0.47);
        ctx.closePath();
        ctx.fill();
    }

    // White ring, blue band with white dots, yellow ring, dark centre
    ring(ctx, R * 0.4, R * 0.45, '#ffffff');
    ring(ctx, R * 0.24, R * 0.4, '#1e40af');
    dotRing(ctx, R * 0.32, 10, R * 0.03, '#ffffff', 0.3);
    ring(ctx, R * 0.15, R * 0.24, '#ffd23f');
    ctx.fillStyle = '#0b1d51';
    ctx.beginPath(); ctx.arc(0, 0, R * 0.15, 0, Math.PI * 2); ctx.fill();
    ctx.restore();

    // Fixed highlight (doesn't spin) so it reads as a glossy disc
    const g = ctx.createRadialGradient(-R * 0.35, -R * 0.4, 0, -R * 0.35, -R * 0.4, R * 0.9);
    g.addColorStop(0, 'rgba(255,255,255,0.28)');
    g.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = g;
    ctx.beginPath(); ctx.arc(0, 0, R, 0, Math.PI * 2); ctx.fill();
};

const createChakriShow = (ctx: CanvasRenderingContext2D, w: number, h: number) => {
    const R = Math.max(34, Math.min(Math.min(w, h) * 0.14, 72));
    const S = R / 50;
    // Two chakris over the product grid, spinning opposite ways
    const wheels = [
        { x: w * 0.3, y: h * 0.58, dir: 1, angle: 0 },
        { x: w * 0.7, y: h * 0.76, dir: -1, angle: 1.3 },
    ];
    let sparks: Streak[] = [];

    return (tick: number, dt: number) => {
        ctx.clearRect(0, 0, w, h);
        const burning = tick < CHAKRI_FRAMES;
        // 0 -> 1 while igniting, 1 while burning, -> 0 at the end
        const power = !burning ? 0
            : tick < CHAKRI_IGNITE ? tick / CHAKRI_IGNITE
                : tick > CHAKRI_FRAMES - CHAKRI_FADE ? (CHAKRI_FRAMES - tick) / CHAKRI_FADE : 1;

        wheels.forEach(wl => {
            wl.angle += wl.dir * (0.08 + 0.34 * power) * dt;
            if (power <= 0) return;

            ctx.globalCompositeOperation = 'lighter';
            glow(ctx, wl.x, wl.y, R * 3, '#ff9f43', 0.35 * power);
            glow(ctx, wl.x, wl.y, R * 1.6, '#ffe8a3', 0.35 * power);
            ctx.globalCompositeOperation = 'source-over';

            ctx.save();
            ctx.translate(wl.x, wl.y);
            ctx.globalAlpha = Math.min(1, power * 1.4);
            drawChakriDisc(ctx, R, wl.angle);
            ctx.restore();

            // Two fire jets on the rim; sparks fly backwards along the tangent (that is what spins it)
            for (let j = 0; j < 2; j++) {
                const na = wl.angle + j * Math.PI;
                const nx = wl.x + Math.cos(na) * R, ny = wl.y + Math.sin(na) * R;
                const tangent = na - wl.dir * (Math.PI / 2);
                const count = Math.round(rand(6, 9) * power * dt);
                for (let k = 0; k < count; k++) {
                    const a = tangent + rand(-0.35, 0.35);
                    const sp = rand(4, 9.5) * S * (0.6 + 0.4 * power);
                    const life = rand(14, 30);
                    sparks.push({ x: nx, y: ny, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp, life, max: life, color: pick(SPARK_COLORS), width: rand(1, 2.4) });
                }
                // White-hot flame at the nozzle
                ctx.globalCompositeOperation = 'lighter';
                glow(ctx, nx, ny, 12 * S, '#fff6d6', 0.9 * power);
                ctx.globalCompositeOperation = 'source-over';
            }
        });

        // Sparks as motion streaks
        ctx.globalCompositeOperation = 'lighter';
        ctx.lineCap = 'round';
        sparks = sparks.filter(p => {
            p.vx *= 0.965 ** dt;
            p.vy = p.vy * 0.965 ** dt + 0.14 * dt;
            p.x += p.vx * dt; p.y += p.vy * dt;
            p.life -= dt;
            const f = Math.max(p.life / p.max, 0);
            ctx.globalAlpha = f;
            ctx.strokeStyle = p.color;
            ctx.lineWidth = p.width * (0.4 + 0.6 * f);
            ctx.beginPath();
            ctx.moveTo(p.x - p.vx * 2.4, p.y - p.vy * 2.4);
            ctx.lineTo(p.x, p.y);
            ctx.stroke();
            // Occasional tiny star where a spark breaks up
            if (f < 0.4 && Math.random() < 0.05) dot(ctx, p.x, p.y, 1.4, '#ffffff', f * 2);
            return p.life > 0 && p.y < h + 20;
        });
        ctx.globalCompositeOperation = 'source-over';
        ctx.globalAlpha = 1;
        return burning || sparks.length > 0;
    };
};

/* ── Snowfall (Christmas) ────────────────────────────────────────────────────
   Small round flakes and larger six-armed crystals drift down and sway over the
   whole screen for ~7 s. Some settle along the bottom edge of the page header
   (`pileY`) into a little snow bank; then everything melts away. */

const SNOW_FRAMES = 420;     // ~7 s of snowfall
const SNOW_MELT = 50;        // fade at the end
const MAX_FLAKES = 320;

interface Flake { x: number; y: number; z: number; r: number; vy: number; phase: number; rot: number; crystal: boolean }

const drawCrystal = (ctx: CanvasRenderingContext2D, x: number, y: number, r: number, rot: number, alpha: number) => {
    ctx.globalAlpha = alpha;
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 1;
    ctx.lineCap = 'round';
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(rot);
    for (let i = 0; i < 6; i++) {
        ctx.rotate(Math.PI / 3);
        ctx.beginPath();
        ctx.moveTo(0, 0); ctx.lineTo(0, r);
        ctx.moveTo(0, r * 0.55); ctx.lineTo(r * 0.3, r * 0.8);
        ctx.moveTo(0, r * 0.55); ctx.lineTo(-r * 0.3, r * 0.8);
        ctx.stroke();
    }
    ctx.restore();
};

const createSnowfallShow = (ctx: CanvasRenderingContext2D, w: number, h: number, pileY: number) => {
    const speed = Math.max(1, h / 600); // crosses a tall phone in about the same time as a short one
    const COL = 5;                       // snow bank column width, px
    const pile = new Array(Math.ceil(w / COL) + 1).fill(0);
    let flakes: Flake[] = [];

    const spawn = () => {
        const z = Math.random();
        const crystal = z >= 0.75;
        flakes.push({
            x: Math.random() * w, y: -10, z, crystal,
            r: crystal ? 4 + z * 4 : 1 + z * 2.2,
            vy: (0.6 + z * 1.2) * speed,
            phase: Math.random() * 6, rot: Math.random() * 6,
        });
    };

    return (tick: number, dt: number) => {
        ctx.clearRect(0, 0, w, h);
        const fade = tick > SNOW_FRAMES ? Math.max(1 - (tick - SNOW_FRAMES) / SNOW_MELT, 0) : 1;
        if (tick < SNOW_FRAMES - 60) {
            for (let k = 0, n = Math.ceil(1.6 * dt); k < n && flakes.length < MAX_FLAKES; k++) spawn();
        }

        flakes = flakes.filter(p => {
            p.y += p.vy * dt;
            p.x += Math.sin(tick / 40 + p.phase) * 0.5 * dt * (1 + p.z);
            p.rot += 0.01 * dt;
            // Settle on the header edge now and then
            if (pileY > 0 && p.y >= pileY - 4 && p.y < pileY + 2 && Math.random() < 0.05) {
                const k = Math.floor(p.x / COL);
                if (k >= 0 && k < pile.length && pile[k] < 7) { pile[k] += 0.8; return false; }
            }
            if (p.crystal) drawCrystal(ctx, p.x, p.y, p.r, p.rot, 0.85 * fade);
            else dot(ctx, p.x, p.y, p.r, '#ffffff', (0.5 + 0.5 * p.z) * fade);
            return p.y < h + 10;
        });

        // Snow bank along the header edge (each column smoothed with its neighbours)
        if (pileY > 0) {
            ctx.globalAlpha = 0.95 * fade;
            ctx.fillStyle = '#ffffff';
            ctx.beginPath();
            ctx.moveTo(0, pileY);
            for (let k = 0; k < pile.length; k++) {
                const a = pile[k] + (pile[k - 1] ?? 0) * 0.5 + (pile[k + 1] ?? 0) * 0.5;
                ctx.lineTo(k * COL + COL / 2, pileY - a * 0.7);
            }
            ctx.lineTo(w, pileY);
            ctx.closePath();
            ctx.fill();
        }
        ctx.globalAlpha = 1;
        return fade > 0;
    };
};

/* ── Santa's sleigh (Christmas) ──────────────────────────────────────────────
   Santa in his sleigh, pulled by three reindeer (Rudolph's nose glowing in
   front), flies across the screen in a rising arc with a gold sparkle trail,
   dropping small gifts over the tiles. Then a "Merry Christmas" greeting
   fades in and out. Light snow falls the whole time. */

const SANTA_FLY = 300;       // ~5 s crossing
const SANTA_END = 420;       // greeting stays until here
const SANTA_FADE = 40;
const GIFT_COLORS = ['#16a34a', '#2563eb', '#facc15', '#ffffff'];

interface Gift { x: number; y: number; vx: number; vy: number; rot: number; color: string; life: number }

const drawReindeer = (ctx: CanvasRenderingContext2D, ox: number, oy: number, t: number, rudolph: boolean) => {
    const stride = Math.sin(t / 4) * 4;
    ctx.globalAlpha = 1;
    ctx.fillStyle = '#8b5a2b';
    ctx.strokeStyle = '#5b3a1a';
    ctx.lineWidth = 1.6;
    ctx.lineCap = 'round';
    // Legs (galloping)
    ctx.beginPath();
    ctx.moveTo(ox - 6, oy + 4); ctx.lineTo(ox - 9 - stride, oy + 13);
    ctx.moveTo(ox - 3, oy + 4); ctx.lineTo(ox - 2 + stride, oy + 13);
    ctx.moveTo(ox + 6, oy + 4); ctx.lineTo(ox + 3 + stride, oy + 13);
    ctx.moveTo(ox + 9, oy + 3); ctx.lineTo(ox + 12 - stride, oy + 12);
    ctx.stroke();
    // Body, neck, head
    ctx.beginPath(); ctx.ellipse(ox, oy, 11, 5, -0.1, 0, Math.PI * 2); ctx.fill();
    ctx.beginPath();
    ctx.moveTo(ox + 8, oy - 2); ctx.lineTo(ox + 13, oy - 9); ctx.lineTo(ox + 16, oy - 7); ctx.lineTo(ox + 12, oy + 1);
    ctx.fill();
    ctx.beginPath(); ctx.ellipse(ox + 16, oy - 9, 4.5, 3, 0.3, 0, Math.PI * 2); ctx.fill();
    // Antlers
    ctx.beginPath();
    ctx.moveTo(ox + 14, oy - 11); ctx.lineTo(ox + 12, oy - 18); ctx.lineTo(ox + 9, oy - 20);
    ctx.moveTo(ox + 12, oy - 16); ctx.lineTo(ox + 15, oy - 20);
    ctx.moveTo(ox + 16, oy - 11); ctx.lineTo(ox + 17, oy - 18);
    ctx.stroke();
    // Tail
    ctx.fillStyle = '#f5e6d3';
    ctx.beginPath(); ctx.ellipse(ox - 10, oy - 2, 2.5, 2, 0, 0, Math.PI * 2); ctx.fill();
    // Nose
    if (rudolph) {
        glow(ctx, ox + 20, oy - 8, 12, '#ff3b3b', 0.7 + 0.3 * Math.sin(t / 5));
        dot(ctx, ox + 20.5, oy - 8, 2.4, '#ff2020', 1);
    } else {
        dot(ctx, ox + 20.5, oy - 8, 1.6, '#2b1a0e', 1);
    }
    ctx.globalAlpha = 1;
};

const drawSleigh = (ctx: CanvasRenderingContext2D, ox: number, oy: number, t: number) => {
    const bob = Math.sin(t / 6) * 2;
    ctx.globalAlpha = 1;
    // Sack of presents
    ctx.fillStyle = '#7c2d12';
    ctx.beginPath(); ctx.ellipse(ox - 14, oy - 14, 11, 10, 0, 0, Math.PI * 2); ctx.fill();
    // Santa: coat, belt trim, face, beard, hat
    ctx.fillStyle = '#dc2626';
    ctx.beginPath(); ctx.ellipse(ox + 2, oy - 13, 9, 11, 0, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(ox - 7, oy - 6, 18, 3);
    ctx.fillStyle = '#fcd9b6';
    ctx.beginPath(); ctx.arc(ox + 5, oy - 26, 5.5, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = '#ffffff';
    ctx.beginPath(); ctx.moveTo(ox, oy - 25); ctx.quadraticCurveTo(ox + 6, oy - 12, ox + 11, oy - 24); ctx.fill();
    ctx.fillStyle = '#dc2626';
    ctx.beginPath();
    ctx.moveTo(ox - 1, oy - 29); ctx.quadraticCurveTo(ox + 4, oy - 42, ox - 8, oy - 38 + bob); ctx.lineTo(ox + 11, oy - 29);
    ctx.fill();
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(ox - 1, oy - 31, 12, 3);
    dot(ctx, ox - 8, oy - 38 + bob, 2.6, '#ffffff', 1);
    // Sleigh body with gold trim
    ctx.fillStyle = '#b91c1c';
    ctx.beginPath();
    ctx.moveTo(ox - 28, oy - 12); ctx.lineTo(ox + 20, oy - 12);
    ctx.quadraticCurveTo(ox + 24, oy + 2, ox + 12, oy + 4);
    ctx.lineTo(ox - 22, oy + 4);
    ctx.quadraticCurveTo(ox - 32, oy - 2, ox - 28, oy - 12);
    ctx.fill();
    ctx.fillStyle = '#facc15';
    ctx.fillRect(ox - 24, oy - 10, 40, 2);
    // Runners
    ctx.strokeStyle = '#facc15';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(ox - 26, oy + 10); ctx.lineTo(ox + 22, oy + 10); ctx.quadraticCurveTo(ox + 30, oy + 10, ox + 28, oy + 3);
    ctx.moveTo(ox - 16, oy + 4); ctx.lineTo(ox - 16, oy + 10);
    ctx.moveTo(ox + 10, oy + 4); ctx.lineTo(ox + 10, oy + 10);
    ctx.stroke();
};

const roundedRect = (ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) => {
    // ctx.roundRect is missing on older Android WebViews
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
};

const createSantaShow = (ctx: CanvasRenderingContext2D, w: number, h: number) => {
    const S = Math.max(1, Math.min(w / 280, 1.6)); // sleigh size scales with the screen
    let trail: Particle[] = [];
    let gifts: Gift[] = [];
    let giftTimer = 0;
    const snow = Array.from({ length: 45 }, () => ({ x: Math.random() * w, y: Math.random() * h, z: Math.random() }));

    return (tick: number, dt: number) => {
        ctx.clearRect(0, 0, w, h);
        const fade = tick > SANTA_END ? Math.max(1 - (tick - SANTA_END) / SANTA_FADE, 0) : 1;

        // Light background snow
        snow.forEach(s => {
            s.y += (0.4 + s.z * 0.8) * dt;
            s.x += Math.sin(tick / 50 + s.z * 9) * 0.3;
            if (s.y > h) { s.y = -5; s.x = Math.random() * w; }
            dot(ctx, s.x, s.y, 0.8 + s.z * 1.6, '#ffffff', (0.35 + 0.4 * s.z) * fade);
        });

        if (tick < SANTA_FLY) {
            const u = tick / SANTA_FLY;
            const span = 150 * S;
            const sx = -span + u * (w + 2 * span);
            const sy = h * 0.66 - u * h * 0.46 - Math.sin(u * Math.PI) * h * 0.12 + Math.sin(tick / 8) * 3;

            // Gold dust behind the sleigh
            for (let k = 0, n = Math.round(dt); k < n; k++) {
                trail.push({ x: sx - 28 * S, y: sy + 8 * S, vx: rand(-0.3, 0.3), vy: 0.25, life: 50, max: 50, color: Math.random() < 0.5 ? '#fde047' : '#ffffff', size: 1.4, twinkle: true });
            }
            // A gift every ~0.6 s while over the screen
            giftTimer += dt;
            if (u > 0.15 && u < 0.85 && giftTimer >= 38) {
                giftTimer = 0;
                gifts.push({ x: sx - 4 * S, y: sy - 4 * S, vx: 0.6, vy: -0.5, rot: 0, color: GIFT_COLORS[gifts.length % GIFT_COLORS.length], life: 120 });
            }

            ctx.save();
            ctx.translate(sx, sy);
            ctx.scale(S, S);
            ctx.rotate(-0.22); // nose up, climbing
            drawReindeer(ctx, 128, -34, tick, true);
            drawReindeer(ctx, 96, -26, tick + 5, false);
            drawReindeer(ctx, 64, -18, tick + 10, false);
            ctx.globalAlpha = 0.9;
            ctx.strokeStyle = '#e5c07b';
            ctx.lineWidth = 1;
            ctx.beginPath();
            ctx.moveTo(22, -6); ctx.lineTo(56, -18); ctx.lineTo(88, -26); ctx.lineTo(120, -34);
            ctx.stroke();
            drawSleigh(ctx, 0, 0, tick);
            ctx.restore();
        }

        trail = trail.filter(p => {
            p.x += p.vx * dt; p.y += p.vy * dt; p.life -= dt;
            const f = Math.max(p.life / p.max, 0);
            dot(ctx, p.x, p.y, p.size * f + 0.4, p.color, f * fade * (Math.random() < 0.3 ? 0.4 : 1));
            return p.life > 0;
        });

        gifts = gifts.filter(g => {
            g.vy += 0.12 * dt; g.x += g.vx * dt; g.y += g.vy * dt; g.rot += 0.08 * dt; g.life -= dt;
            ctx.globalAlpha = Math.min(g.life / 30, 1) * fade;
            ctx.save();
            ctx.translate(g.x, g.y);
            ctx.rotate(g.rot);
            ctx.scale(S, S);
            ctx.fillStyle = g.color;
            ctx.fillRect(-5, -5, 10, 10);
            ctx.fillStyle = g.color === '#facc15' ? '#dc2626' : '#facc15'; // ribbon
            ctx.fillRect(-1, -5, 2, 10);
            ctx.fillRect(-5, -1, 10, 2);
            ctx.restore();
            return g.life > 0 && g.y < h + 10;
        });

        // "Merry Christmas" greeting as Santa leaves
        if (tick > SANTA_FLY - 30) {
            const a = Math.min((tick - SANTA_FLY + 30) / 30, 1) * fade;
            const bw = 190 * S, bh = 48 * S, by = h * 0.45;
            ctx.globalAlpha = a * 0.92;
            ctx.fillStyle = '#7f1d1d';
            roundedRect(ctx, w / 2 - bw / 2, by - bh / 2, bw, bh, bh / 2);
            ctx.fill();
            ctx.strokeStyle = '#facc15';
            ctx.lineWidth = 1.5;
            ctx.stroke();
            ctx.globalAlpha = a;
            ctx.fillStyle = '#fef3c7';
            ctx.font = `600 ${Math.round(20 * S)}px Georgia, serif`;
            ctx.textAlign = 'center';
            ctx.textBaseline = 'middle';
            ctx.fillText('Merry Christmas', w / 2, by + 1);
        }

        ctx.globalAlpha = 1;
        return fade > 0;
    };
};

/* ── One-shot overlay: rockets / chakri / snowfall / santa ──────────────────── */

export type BurstEffect = 'rockets' | 'chakri' | 'snowfall' | 'santa';

/** `anchor`: bottom edge of the page header (px), where snowfall piles up; 0 for none. */
export const FestiveBurst = ({ effect, playKey, anchor = 0 }: { effect: BurstEffect; playKey: number; anchor?: number }) => {
    const ref = useRef<HTMLCanvasElement>(null);
    // Read once when a show starts; header moves mid-show don't restart it
    const anchorRef = useRef(anchor);
    useEffect(() => { anchorRef.current = anchor; }, [anchor]);

    useEffect(() => {
        const canvas = ref.current;
        if (!canvas) return;
        const { ctx, w, h } = fitCanvas(canvas);
        let tick = 0;
        let last = 0;
        let raf = 0;
        const show = effect === 'rockets' ? createFireworksShow(ctx, w, h)
            : effect === 'chakri' ? createChakriShow(ctx, w, h)
                : effect === 'snowfall' ? createSnowfallShow(ctx, w, h, anchorRef.current)
                    : createSantaShow(ctx, w, h);

        const frame = (now: number) => {
            const dt = frameDelta(now, last);
            last = now;
            tick += dt;
            if (show(tick, dt)) raf = requestAnimationFrame(frame);
            else ctx.clearRect(0, 0, w, h);
        };
        raf = requestAnimationFrame(frame);

        // Stop immediately if the app goes to the background
        const onHide = () => { if (document.hidden) { cancelAnimationFrame(raf); ctx.clearRect(0, 0, w, h); } };
        document.addEventListener('visibilitychange', onHide);
        return () => { cancelAnimationFrame(raf); document.removeEventListener('visibilitychange', onHide); };
    }, [effect, playKey]);

    return (
        <canvas
            ref={ref}
            aria-hidden="true"
            // In front of the page and bottom nav (z-50); below popups like the promotion (z-90)
            className="pointer-events-none fixed inset-0 h-full w-full"
            style={{ zIndex: FESTIVE_FX_Z }}
        />
    );
};

/* ── Looping lights for the festive header ──────────────────────────────────── */

/** A looping scene: draws one frame, and is rebuilt when the canvas is resized. */
type LoopScene = (ctx: CanvasRenderingContext2D, w: number, h: number) => (tick: number, dt: number) => void;

/** Runs `scene` on the canvas while it is on screen; pauses when scrolled away or the app is hidden. */
const useLoopingCanvas = (ref: RefObject<HTMLCanvasElement | null>, scene: LoopScene) => {
    useEffect(() => {
        const canvas = ref.current;
        if (!canvas) return;
        let { ctx, w, h } = fitCanvas(canvas);
        let frame = scene(ctx, w, h);
        let tick = 0;
        let last = 0;
        let raf = 0;
        let visible = true;

        const draw = (now: number) => {
            const dt = frameDelta(now, last);
            last = now;
            tick += dt;
            ctx.clearRect(0, 0, w, h);
            frame(tick, dt);
            ctx.globalAlpha = 1;
            if (visible && !document.hidden) raf = requestAnimationFrame(draw);
        };

        // last = 0 so the first frame after a pause doesn't jump ahead
        const resume = () => { cancelAnimationFrame(raf); last = 0; if (visible && !document.hidden) raf = requestAnimationFrame(draw); };
        const io = new IntersectionObserver(([e]) => { visible = e.isIntersecting; resume(); });
        io.observe(canvas);
        const onResize = () => { ({ ctx, w, h } = fitCanvas(canvas)); frame = scene(ctx, w, h); };
        window.addEventListener('resize', onResize);
        document.addEventListener('visibilitychange', resume);
        resume();
        return () => {
            cancelAnimationFrame(raf);
            io.disconnect();
            window.removeEventListener('resize', onResize);
            document.removeEventListener('visibilitychange', resume);
        };
    }, [ref, scene]);
};

/** Diwali: warm fairy-light curtain, marigold toran and drifting golden specks. */
const diwaliLightsScene: LoopScene = (ctx, w, h) => {
    const n = Math.max(8, Math.round(w / 24));
    const strands = Array.from({ length: n }, (_, i) => ({
        x: 6 + (i * (w - 12)) / (n - 1),
        len: h * (0.35 + ((i * 37) % 5) * 0.07 + (i % 2 ? -0.06 : 0)),
        phase: Math.random() * 6,
    }));
    let speckTimer = 0;
    let parts: Particle[] = [];

    return (tick, dt) => {
        speckTimer += dt;

        // Warm fairy-light curtain
        strands.forEach((s, i) => {
            const sway = Math.sin(tick / 70 + s.phase) * 1.5;
            ctx.globalAlpha = 0.9;
            ctx.strokeStyle = 'rgba(60,40,10,0.9)';
            ctx.lineWidth = 0.8;
            ctx.beginPath();
            ctx.moveTo(s.x, 20);
            ctx.lineTo(s.x + sway, 20 + s.len);
            ctx.stroke();
            for (let y = 32; y < 20 + s.len; y += 13) {
                const f = (y - 20) / s.len, x = s.x + sway * f;
                const tw = 0.65 + 0.35 * Math.sin(tick / 18 + i * 1.7 + y * 0.3);
                glow(ctx, x, y, 11, '#ffbe5a', 0.35 * tw);
                dot(ctx, x, y, 2.2, '#fff3d6', 0.95 * tw + 0.05);
                dot(ctx, x, y, 1.1, '#ffffff', 1);
            }
        });

        // Marigold toran along the top, with hanging strings
        const beads = Math.round(w / 8);
        for (let i = 0; i <= beads; i++) {
            const x = (i / beads) * w, y = 8 + Math.sin((i / beads) * Math.PI * 3) * 4;
            dot(ctx, x, y, 5.2, i % 2 ? '#f59e0b' : '#fb923c', 1);
            dot(ctx, x - 1.5, y - 1.5, 2, '#fde68a', 0.7);
        }
        const hangs = Math.max(5, Math.round(w / 42));
        for (let k = 0; k < hangs; k++) {
            const x = ((k + 0.5) * w) / hangs;
            ctx.globalAlpha = 1;
            ctx.fillStyle = '#15803d';
            ctx.beginPath();
            ctx.ellipse(x, 20, 4, 9, 0, 0, Math.PI * 2);
            ctx.fill();
            for (let j = 0; j < 5; j++) dot(ctx, x, 32 + j * 8, 3.6, j % 2 ? '#f59e0b' : '#ea580c', 1);
        }

        // Drifting golden specks
        if (speckTimer >= 8) {
            speckTimer -= 8;
            parts.push({ x: Math.random() * w, y: 20, vx: (Math.random() - 0.5) * 0.2, vy: 0.5 + Math.random() * 0.5, life: 240, max: 240, color: '#ffe6a8', size: 1.2, twinkle: true });
        }
        parts = stepParticles(ctx, parts, h, tick, dt);
    };
};

/** Christmas: red / green / gold / blue bulbs in swags with a chasing twinkle, a gold star and white sparkles. */
const BULB_COLORS = ['#ef4444', '#22c55e', '#facc15', '#3b82f6'];
const BULBS_PER_SWAG = 5;

const twinkleLightsScene: LoopScene = (ctx, w, h) => {
    const swags = Math.max(3, Math.round(w / 95));
    const top = 4, sag = 24;
    const sw = w / swags;
    const point = (s: number, u: number) => ({ x: s * sw + u * sw, y: top + Math.sin(u * Math.PI) * sag });
    let sparkles: { x: number; y: number; life: number }[] = [];

    return (tick, dt) => {
        // Wire
        ctx.globalAlpha = 0.9;
        ctx.strokeStyle = '#14532d';
        ctx.lineWidth = 1.4;
        for (let s = 0; s < swags; s++) {
            ctx.beginPath();
            for (let u = 0; u <= 1.001; u += 0.05) {
                const p = point(s, u);
                if (u === 0) ctx.moveTo(p.x, p.y); else ctx.lineTo(p.x, p.y);
            }
            ctx.stroke();
        }

        // Bulbs: every 4th one lights up fully, and the pattern chases along the wire
        let n = 0;
        for (let s = 0; s < swags; s++) {
            for (let k = 1; k <= BULBS_PER_SWAG; k++, n++) {
                const p = point(s, k / (BULBS_PER_SWAG + 1));
                const color = BULB_COLORS[n % BULB_COLORS.length];
                const lit = (Math.floor(tick / 14) + n) % 4 === 0;
                const tw = lit ? 1 : 0.55 + 0.25 * Math.sin(tick / 9 + n * 2.1);
                ctx.globalAlpha = 1;
                ctx.fillStyle = '#1f2937';
                ctx.fillRect(p.x - 1.6, p.y, 3.2, 3); // socket
                glow(ctx, p.x, p.y + 8, lit ? 18 : 12, color, 0.55 * tw);
                ctx.globalAlpha = 1;
                ctx.fillStyle = color;
                ctx.beginPath();
                ctx.ellipse(p.x, p.y + 8, 3.4, 5.2, 0, 0, Math.PI * 2);
                ctx.fill();
                dot(ctx, p.x - 1, p.y + 6, 1.2, '#ffffff', 0.8 * tw);
            }
        }

        // Gold star in the middle
        const sx = w / 2, sy = top + sag + 22, pulse = 0.8 + 0.2 * Math.sin(tick / 10);
        glow(ctx, sx, sy, 34 * pulse, '#fde047', 0.5);
        ctx.globalAlpha = 1;
        ctx.fillStyle = '#facc15';
        ctx.beginPath();
        for (let i = 0; i < 10; i++) {
            const r = i % 2 ? 5 : 12, a = -Math.PI / 2 + (i * Math.PI) / 5;
            ctx.lineTo(sx + Math.cos(a) * r, sy + Math.sin(a) * r);
        }
        ctx.closePath();
        ctx.fill();

        // White cross sparkles around the lights
        if (Math.random() < 0.25 * dt) sparkles.push({ x: Math.random() * w, y: top + Math.random() * Math.min(90, h), life: 40 });
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 1;
        sparkles = sparkles.filter(p => {
            p.life -= dt;
            ctx.globalAlpha = Math.max(Math.sin((p.life / 40) * Math.PI), 0);
            ctx.beginPath();
            ctx.moveTo(p.x - 3, p.y); ctx.lineTo(p.x + 3, p.y);
            ctx.moveTo(p.x, p.y - 3); ctx.lineTo(p.x, p.y + 3);
            ctx.stroke();
            return p.life > 0;
        });
    };
};

export const FestiveLights = () => {
    const ref = useRef<HTMLCanvasElement>(null);
    useLoopingCanvas(ref, diwaliLightsScene);
    return <canvas ref={ref} aria-hidden="true" className="pointer-events-none absolute inset-0 h-full w-full" />;
};

export const FestiveTwinkleLights = () => {
    const ref = useRef<HTMLCanvasElement>(null);
    useLoopingCanvas(ref, twinkleLightsScene);
    return <canvas ref={ref} aria-hidden="true" className="pointer-events-none absolute inset-0 h-full w-full" />;
};
