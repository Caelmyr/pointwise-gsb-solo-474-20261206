// End-to-end execution: real module-driven runs, real sends, real desk intake.
import { writeFileSync, readFileSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { drive } from '../src/receiver.mjs';
import { decode } from '../src/trellis.mjs';
import { loadRun, saveRun } from '../src/archive.mjs';
import {
  legalPlans, openWorkOrder, sendNext, signOrder, saveOrder, loadOrder,
  exportPackage, currentReadback,
} from '../src/workorder.mjs';
import { ingest, observe, packageFingerprint } from '../src/desk.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const at = (path) => resolve(root, path);
const out = (path, value) => {
  const full = at(path);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, typeof value === 'string' ? value : `${JSON.stringify(value, null, 2)}\n`);
};

const WORD = '01011011';
const FIELD = { strip: 'scout', wire: 'direct', start: 6, length: 6 };

// --- 1. Clean Scout / Direct, no erasure: sender reference -------------------
const clean = drive({ strip: 'scout', wire: 'direct', start: 0, length: 0 }, 16);
const cleanSave = saveRun(clean);
out('runs/clean-scout/trellis-run.json', cleanSave);
const cleanReopened = loadRun(cleanSave);
const cleanDecoded = decode(cleanReopened.slots);
console.log('1) CLEAN SCOUT (sender reference)');
console.log('   page-save roundtrip identical:', JSON.stringify(cleanReopened) === JSON.stringify(clean));
console.log('   unique word:', cleanDecoded.best[0].word, 'cost', cleanDecoded.cost,
  'next', cleanDecoded.nextCost, 'margin', cleanDecoded.nextCost - cleanDecoded.cost);

// --- 2. Field strip: Direct, physical ticks 6-11 erased ----------------------
const field = drive(FIELD, 16);
out('runs/field/trellis-run.json', saveRun(field));
const fieldDecoded = decode(loadRun(readFileSync(at('runs/field/trellis-run.json'), 'utf8')).slots);
console.log('\n2) FIELD STRIP (ticks 6-11 erased, no supplement yet)');
console.log('   erased logical slots:', field.rows.filter((r) => r.voltage === null).map((r) => r.logical));
console.log('   main-strip slots:', JSON.stringify(field.slots));
console.log('   tied words:', fieldDecoded.best.map((p) => p.word).join(' , '),
  'cost', fieldDecoded.cost, 'margin 0 (uncertainty retained)');

// --- 3. One execution request; bench selects and locks the work order --------
const selection = legalPlans(field, WORD).map((c) => ({
  plan: c.plan,
  sends: c.sends,
  ports: c.plan.map((s) => (s === 7 || s === 8 ? 'P' : 'Q')).join(''),
  noFault: { unique: c.noFault.unique, winner: c.noFault.winner, cost: c.noFault.cost, margin: c.noFault.margin },
  outageMarginP: c.outages.P.margin,
  outageMarginQ: c.outages.Q.margin,
  worstOutage: c.worstOutage,
  qualified: c.qualified,
}));
out('runs/workorder/selection-sweep.json', selection);

let order = openWorkOrder(FIELD, WORD);
out('runs/workorder/order-planned.json', saveOrder(order));
console.log('\n3) EXECUTION REQUEST -> bench-selected order:', order.plan.join(','),
  '(ports', order.plan.map((s) => (s === 7 || s === 8 ? 'P' : 'Q')).join('+') + ')',
  'state:', order.state);
console.log('   non-dominated frontier:', order.selection.frontier.map((p) => `[${p}]`).join(' '),
  '; deterministic tie-break chose [7,10]');

// First real send: this locks the order.
order = sendNext(order);
out('runs/workorder/order-after-first-send.json', saveOrder(order));
console.log('\n4) FIRST REAL SEND (locks order)');
console.log('  ', JSON.stringify(order.sends[0]));
console.log('   readback after first send:', JSON.stringify(currentReadback(order)));

// Save / close / reopen, then the second send.
const reopened = loadOrder(readFileSync(at('runs/workorder/order-after-first-send.json'), 'utf8'));
console.log('   save->reopen identical:', JSON.stringify(reopened) === JSON.stringify(order));
order = sendNext(reopened);
out('runs/workorder/order-completed.json', saveOrder(order));
console.log('\n5) SECOND REAL SEND after reopen');
console.log('  ', JSON.stringify(order.sends[1]));
console.log('   state:', order.state);

// Signing only after completion.
order = signOrder(order);
out('runs/workorder/order-signed.json', saveOrder(order));
console.log('\n6) SIGN-OFF (forbidden before this point)');
console.log('  ', JSON.stringify(order.signOff, null, 2).split('\n').map((l, i) => (i ? '   ' : '') + l).join('\n'));

// --- 4. Sealed package to the independent desk -------------------------------
const pkg = exportPackage(order);
out('runs/workorder/supplement-package.json', pkg);
console.log('\n7) SEALED PACKAGE -> independent desk');
console.log('   fingerprint:', packageFingerprint(pkg));
console.log('   receiverGrouping field (must be null):', pkg.receiverGrouping);
const intake = ingest(pkg);
console.log('   desk intake fills:', JSON.stringify(intake.fillsSeen));
console.log('   independent readback:', intake.independentReadback.winner,
  'margin', intake.independentReadback.margin, 'matches sender:', intake.readbackMatchesSender);

// --- 5. Two physically measured groupings ------------------------------------
const split = observe(pkg, 'split-supply', { P: [7], Q: [10] });
const common = observe(pkg, 'common-branch', { X: [7, 10] });
out('desk/observation-split-supply.json', split);
out('desk/observation-common-branch.json', common);
console.log('\n8) DESK OBSERVATIONS (receiver-measured groupings only)');
for (const obs of [split, common]) {
  console.log(`   ${obs.mode}: measured ${JSON.stringify(obs.measuredGrouping)}`);
  for (const outage of obs.groupOutages) {
    console.log(`     drop ${outage.group} ${JSON.stringify(outage.slotsDropped)} -> winner ${outage.winner ?? 'TIE ' + outage.tiedWords.join('/')}, margin ${outage.margin}`);
  }
  console.log(`     worst margin ${obs.worstMargin}, passes >=5 spec: ${obs.passesMarginSpec}`);
}
console.log('   same package fingerprint on both observations:',
  split.packageFingerprint === common.packageFingerprint && split.packageFingerprint === packageFingerprint(pkg));
