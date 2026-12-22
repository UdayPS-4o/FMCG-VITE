'use strict';
/**
 * CLI for WhatsApp carousel promotions. The admin UI (Notification Suite → WA Promotions)
 * does the same thing; both use services/waCarousel.js and db/wa-promotions/config.json.
 *
 *   node scripts/sendCarousel.js --company top10 --dry-run          # show the cards, send nothing
 *   node scripts/sendCarousel.js --company top10 --to 9179174888     # test to one number
 *   node scripts/sendCarousel.js --company top10 --recipients list.csv   # phone,name per line
 *   node scripts/sendCarousel.js --today --recipients list.csv       # template from config "schedule"
 *   --skus A,B,C   pin these first (auto-fill the rest)   --exclude A,B   never use
 *   --list         every sendable product code for that template's brands
 *   --force        resend even if this template already went to that phone today
 */
const fs = require('fs');
const path = require('path');
const wa = require('../services/waCarousel');

function parseArgs(argv) {
  const a = {};
  for (let i = 2; i < argv.length; i++) {
    if (!argv[i].startsWith('--')) continue;
    const key = argv[i].slice(2), next = argv[i + 1];
    if (next && !next.startsWith('--')) { a[key] = next; i++; } else a[key] = true;
  }
  return a;
}

function loadRecipients(args) {
  if (args.to) return String(args.to).split(',').map((ph) => ({ phone: ph.replace(/\D/g, '').slice(-10), name: args.name || '' }));
  if (!args.recipients) return [];
  const out = [];
  for (const line of fs.readFileSync(path.resolve(args.recipients), 'utf8').split(/\r?\n/)) {
    const [phone, ...rest] = line.split(',');
    const ph = String(phone || '').replace(/\D/g, '').slice(-10);
    if (/^\d{10}$/.test(ph)) out.push({ phone: ph, name: rest.join(',').trim() });
  }
  return [...new Map(out.map((r) => [r.phone, r])).values()];
}

(async () => {
  const args = parseArgs(process.argv);
  const cfg = wa.loadConfig();
  let keys;
  if (args.company) keys = String(args.company).split(',');
  else if (args.today) {
    const dow = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'][new Date().getDay()];
    keys = (cfg.schedule && cfg.schedule[dow]) || [];
    console.log(`Today is ${dow}: ${keys.join(', ') || '(nothing scheduled)'}`);
  } else {
    console.log('Pass --company <key> or --today. Templates:', Object.keys(cfg.companies).join(', '));
    process.exit(1);
  }
  const { skip } = wa.loadSkips(); // earlier delivery failures (WA Promotions → "Not sent to")
  const recipients = loadRecipients(args).filter((r) => !skip[r.phone]);
  if (!args['dry-run'] && !args.list && !recipients.length) { console.error('No recipients. Use --to or --recipients.'); process.exit(1); }
  const products = await wa.loadProducts();
  console.log(`Loaded ${products.length} products.`);

  for (const key of keys) {
    const co = cfg.companies[key];
    if (!co) { console.log(`Unknown template "${key}"`); continue; }
    if (args.list) {
      products.filter((p) => wa.inCompany(p, co) && wa.sendable(p)).sort((a, b) => String(a.CODE).localeCompare(String(b.CODE)))
        .forEach((p) => console.log(`  ${String(p.CODE).padEnd(8)} ${wa.clip(p.PRODUCT, 40).padEnd(40)} MRP ${wa.money(p.MRP1).padStart(7)}  Rate ${wa.money(p.RATE1).padStart(7)}  ${wa.offerText(p)}`));
      continue;
    }
    const pins = wa.codeList(args.skus || co.skus);
    const { picked, warnings } = wa.pickSkus(products, co, co.cards + 3, pins, [...wa.codeList(co.exclude), ...wa.codeList(args.exclude)], cfg);
    warnings.forEach((w) => console.log(`  ! ${w}`));
    const { ok, failed } = await wa.prepareImages(picked, cfg);
    failed.forEach((w) => console.log(`  ! ${w}`));
    const skus = wa.withOverrides(ok.slice(0, co.cards), co.overrides || {});
    console.log(`\n=== ${co.label} → "${co.template}" (${co.cards} cards) ===`);
    skus.forEach((p, i) => console.log(`  ${i + 1}. [${p.CODE}] ${(v => `${v.name} | MRP ${v.mrp} | Rate ${v.rate} | ${v.offer}`)(wa.cardValues(p))}`));
    if (skus.length < co.cards) { console.log(`  ✗ Only ${skus.length} eligible SKUs (need ${co.cards}). Skipped.`); continue; }
    if (args['dry-run']) { console.log(`  (dry run) would send to ${recipients.length} recipient(s).`); continue; }
    const t = await wa.sendCampaign({
      key, skus, recipients, force: !!args.force, source: 'cli',
      onProgress: (r) => console.log(`  ${r.status === 'sent' ? '✓' : r.status === 'skipped' ? '-' : '✗'} ${r.phone}${r.reason ? ': ' + r.reason : ''}`),
    });
    console.log(`  Done: ${t.sent} sent, ${t.failed} failed, ${t.skipped} skipped.`);
  }
})().catch((e) => { console.error('FATAL:', e.message); process.exit(1); });
