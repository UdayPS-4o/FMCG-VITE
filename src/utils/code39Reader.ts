/**
 * Gap-tolerant Code39 reader.
 *
 * Our printed invoices encode the bill as "*A-  9114*", but the billing software
 * prints the space characters as blank paper instead of bars. Standard decoders
 * (ZXing / BarcodeDetector) then see two separate fragments and fail or return "A".
 * This reader decodes Code39 characters one by one from a scan line and simply
 * skips over a blank gap between characters, so it returns "A-9114".
 */

const ALPHABET = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ-. $/+%*';
// 9-element patterns (bar,space,bar,...,bar), MSB first, 1 = wide
const ENCODINGS = [
  0x034, 0x121, 0x061, 0x160, 0x031, 0x130, 0x070, 0x025, 0x124, 0x064, // 0-9
  0x109, 0x049, 0x148, 0x019, 0x118, 0x058, 0x00d, 0x10c, 0x04c, 0x01c, // A-J
  0x103, 0x043, 0x142, 0x013, 0x112, 0x052, 0x007, 0x106, 0x046, 0x016, // K-T
  0x181, 0x0c1, 0x1c0, 0x091, 0x190, 0x0d0, // U-Z
  0x085, 0x184, 0x0c4, 0x0a8, 0x0a2, 0x08a, 0x02a, // - . space $ / + %
  0x094, // *
];
const PATTERN_TO_CHAR = new Map<number, string>();
ENCODINGS.forEach((p, i) => PATTERN_TO_CHAR.set(p, ALPHABET[i]));

interface Run {
  dark: boolean;
  len: number;
}

/**
 * Convert a scan line into alternating bar/space runs with sub-pixel widths.
 * Edges are found at the steepest brightness change (gradient peaks), which keeps
 * bar widths accurate when the camera image is blurred.
 */
function toRuns(values: ArrayLike<number>): Run[] {
  const n = values.length;
  if (n < 40) return [];
  // No horizontal smoothing (it would merge 2px bars); callers average adjacent lines instead.
  const v = Float32Array.from(values as ArrayLike<number>);
  let gmin = 255;
  let gmax = 0;
  for (let i = 0; i < n; i++) {
    if (v[i] < gmin) gmin = v[i];
    if (v[i] > gmax) gmax = v[i];
  }
  const range = gmax - gmin;
  if (range < 35) return [];

  const g = new Float32Array(n);
  // g[i] = change between pixel i and i+1 (edge sits at i + 0.5)
  for (let i = 0; i < n - 1; i++) g[i] = v[i + 1] - v[i];
  const minEdge = Math.max(6, range * 0.1);

  // Gradient peaks: negative = light->dark (bar starts), positive = dark->light (bar ends)
  const edges: { pos: number; sign: number; mag: number }[] = [];
  for (let i = 2; i < n - 2; i++) {
    const m = Math.abs(g[i]);
    if (m < minEdge) continue;
    const sign = g[i] < 0 ? -1 : 1;
    // same-direction neighbours only (an opposite-sign neighbour is a different edge)
    const a = Math.sign(g[i - 1]) === sign ? Math.abs(g[i - 1]) : 0;
    const c = Math.sign(g[i + 1]) === sign ? Math.abs(g[i + 1]) : 0;
    if (m < a || m <= c) continue;
    // parabolic sub-pixel refinement
    const den = a - 2 * m + c;
    const off = 0.5 + (den !== 0 ? (0.5 * (a - c)) / den : 0);
    const last = edges[edges.length - 1];
    if (last && last.sign === sign) {
      // same direction twice in a row: keep the stronger edge
      if (m > last.mag) edges[edges.length - 1] = { pos: i + off, sign, mag: m };
      continue;
    }
    edges.push({ pos: i + off, sign, mag: m });
  }
  if (edges.length < 4) return [];

  const runs: Run[] = [];
  runs.push({ dark: edges[0].sign > 0, len: edges[0].pos });
  for (let k = 1; k < edges.length; k++) {
    // between edge k-1 and k: dark if the previous edge was light->dark
    runs.push({ dark: edges[k - 1].sign < 0, len: edges[k].pos - edges[k - 1].pos });
  }
  runs.push({ dark: edges[edges.length - 1].sign < 0, len: n - edges[edges.length - 1].pos });
  return runs;
}

/** Decode one character from 9 runs starting at a bar. Returns char + total width. */
function decodeChar(runs: Run[], i: number): { ch: string; width: number; narrow: number } | null {
  if (i + 9 > runs.length || !runs[i].dark) return null;
  const w: number[] = [];
  for (let k = 0; k < 9; k++) w.push(runs[i + k].len);
  const width = w.reduce((a, b) => a + b, 0);

  // Bars and spaces are classified separately (ink spread / blur make bars fatter than
  // spaces). Every Code39 char is either 2 wide bars + 1 wide space, or 0 wide bars +
  // 3 wide spaces ($ / + %). Try both and keep the one with the clearest wide/narrow split.
  const barIdx = [0, 2, 4, 6, 8].sort((a, b) => w[b] - w[a]);
  const spIdx = [1, 3, 5, 7].sort((a, b) => w[b] - w[a]);
  const MIN_RATIO = 1.3;
  let best: { ch: string; score: number } | null = null;
  const consider = (wideIdx: number[], score: number) => {
    if (score < MIN_RATIO) return;
    let pattern = 0;
    for (let k = 0; k < 9; k++) pattern = (pattern << 1) | (wideIdx.includes(k) ? 1 : 0);
    const c = PATTERN_TO_CHAR.get(pattern);
    if (c && (!best || score > best.score)) best = { ch: c, score };
  };
  // Hypothesis A: 2 wide bars, 1 wide space
  consider(
    [barIdx[0], barIdx[1], spIdx[0]],
    Math.min(w[barIdx[1]] / w[barIdx[2]], w[spIdx[0]] / w[spIdx[1]])
  );
  // Hypothesis B: 0 wide bars, 3 wide spaces (bars must all be similar)
  if (w[barIdx[0]] / w[barIdx[4]] < MIN_RATIO) {
    consider([spIdx[0], spIdx[1], spIdx[2]], w[spIdx[2]] / w[spIdx[3]]);
  }
  const ch = (best as { ch: string; score: number } | null)?.ch;
  if (!ch) return null;
  const narrow = width / 15; // ~ narrow-module size (ratio ~2.5 => 6 + 3*2.5 = 13.5..15)
  return { ch, width, narrow };
}

function decodeRuns(runs: Run[]): string | null {
  for (let i = 0; i < runs.length - 9; i++) {
    if (!runs[i].dark) continue;
    const start = decodeChar(runs, i);
    if (!start || start.ch !== '*') continue;
    // quiet zone before start
    if (i > 0 && runs[i - 1].len < start.narrow * 3) continue;

    const ref = start.width;
    let pos = i + 9;
    let out = '';
    let ok = false;
    for (let guard = 0; guard < 40; guard++) {
      const gap = runs[pos];
      if (!gap || gap.dark) break;
      // A normal inter-character gap is ~1 narrow module. Anything wider than
      // ~half a character is the blank "space" printed as paper – skip it.
      if (gap.len > ref * 8) break;
      pos += 1;
      const c = decodeChar(runs, pos);
      if (!c) break;
      if (c.width < ref * 0.72 || c.width > ref * 1.38) break;
      if (c.ch === '*') {
        ok = true;
        break;
      }
      if (c.ch !== ' ') out += c.ch;
      pos += 9;
    }
    if (ok && out.length > 0) return out;
  }
  return null;
}

/** Decode a single scan line of luminance values (0-255). Tries both directions. */
export function decodeCode39Line(values: ArrayLike<number>): string | null {
  const runs = toRuns(values);
  if (runs.length < 30) return null;
  return decodeRuns(runs) ?? decodeRuns([...runs].reverse());
}

/**
 * Scan an RGBA image (e.g. a video frame drawn on a canvas) along many horizontal
 * and vertical lines. Returns a result only when at least two lines agree.
 */
export function decodeCode39Image(data: Uint8ClampedArray, width: number, height: number): string | null {
  const counts = new Map<string, number>();
  const lum = (x: number, y: number) => {
    const o = (y * width + x) * 4;
    return data[o] * 0.299 + data[o + 1] * 0.587 + data[o + 2] * 0.114;
  };
  const add = (r: string | null) => {
    if (!r) return null;
    const c = (counts.get(r) || 0) + 1;
    counts.set(r, c);
    return c >= 2 ? r : null;
  };

  const LINES = 28;
  // horizontal lines across the middle band
  const row = new Float32Array(width);
  for (let k = 0; k < LINES; k++) {
    const y = Math.round(height * (0.15 + (0.7 * k) / (LINES - 1)));
    const y0 = Math.max(0, y - 1);
    const y1 = Math.min(height - 1, y + 1);
    for (let x = 0; x < width; x++) row[x] = (lum(x, y0) + lum(x, y) + lum(x, y1)) / 3;
    const hit = add(decodeCode39Line(row));
    if (hit) return hit;
  }
  // vertical lines (phone held sideways relative to the bill)
  const col = new Float32Array(height);
  for (let k = 0; k < LINES; k++) {
    const x = Math.round(width * (0.15 + (0.7 * k) / (LINES - 1)));
    const x0 = Math.max(0, x - 1);
    const x1 = Math.min(width - 1, x + 1);
    for (let y = 0; y < height; y++) col[y] = (lum(x0, y) + lum(x, y) + lum(x1, y)) / 3;
    const hit = add(decodeCode39Line(col));
    if (hit) return hit;
  }
  return null;
}
