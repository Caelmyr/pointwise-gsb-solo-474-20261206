// Independent re-verification: recomputes every claim from saved evidence
// files only (no in-memory handoff), using the bench's published primitives.
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import { loadRun } from '../src/archive.mjs';
import { decode, encode } from '../src/trellis.mjs';
import { loadOrder } from '../src/workorder.mjs';
import { ingest, observe, packageFingerprint } from '../src/desk.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const read = (path) => readFileSync(resolve(root, path), 'utf8');
const readJson = (path) => JSON.parse(read(path));
const checks = [];
const check = (name, condition, detail = '') => {
  assert.ok(condition, `FAILED: ${name}`);
  checks.push(`${name}${detail ? ` -- ${detail}` : ''}`);
};

// 1. Clean reference from its own page-format save.
const clean = loadRun(read('runs/clean-scout/trellis-run.json'));
const cleanResult = decode(clean.slots);
check('clean run replays all 16 direct ticks', clean.rows.length === 16 && clean.config.wire === 'direct');
check('clean run has no erasure', clean.slots.every((v) => v !== null));
check('clean soft read is unique', cleanResult.best.length === 1);
const WORD = cleanResult.best[0].word;
check('clean unique word is 01011011', WORD === '01011011', `margin ${cleanResult.nextCost - cleanResult.cost}`);
check('clean margin >= 5', cleanResult.nextCost - cleanResult.cost >= 5);

// 2. Field strip from its own save; uncertainty must remain without fills.
const field = loadRun(read('runs/field/trellis-run.json'));
const erased = field.rows.filter((r) => r.voltage === null).map((r) => r.tick);
check('field erases exactly physical ticks 6..11', erased.join(',') === '6,7,8,9,10,11');
check('direct wire maps erased ticks 1:1 to logical slots 6..11',
  field.rows.filter((r) => r.voltage === null).every((r) => r.tick === r.logical));
const bare = decode(field.slots);
check('bare main strip stays ambiguous (word uncertainty retained)', bare.best.length === 2,
  bare.best.map((p) => p.word).join('/'));
check('erased slots contribute no cost (bare cost 0)', bare.cost === 0);

// 3. Replay the work order through every saved stage.
const planned = loadOrder(read('runs/workorder/order-planned.json'));
const afterFirst = loadOrder(read('runs/workorder/order-after-first-send.json'));
const completed = loadOrder(read('runs/workorder/order-completed.json'));
const signed = loadOrder(read('runs/workorder/order-signed.json'));
check('planned order sends nothing yet', planned.sends.length === 0);
check('first real send locks slot 7 on port P',
  afterFirst.sends.length === 1 && afterFirst.sends[0].slot === 7 && afterFirst.sends[0].port === 'P');
check('first fill is a clean -5 matching code bit 0',
  afterFirst.sends[0].voltage === -5 && encode(WORD)[7] === 0);
check('second send is slot 10 on port Q after reopen',
  completed.sends.length === 2 && completed.sends[1].slot === 10 && completed.sends[1].port === 'Q'
  && completed.sends[1].voltage === -5 && encode(WORD)[10] === 0);
check('at most two sends', signed.sends.length <= 2);
check('sign-off exists only after completion', signed.state === 'signed' && completed.state === 'completed');
check('signed margin 10 no-fault and 5 under either branch outage',
  signed.signOff.margin === 10 && signed.signOff.worstOutageMargin === 5
  && signed.signOff.outageMargin.P === 5 && signed.signOff.outageMargin.Q === 5);
check('signed winner independently reads back the reference word', signed.signOff.word === WORD);
check('fills add zero signed soft cost to the winner', signed.signOff.totalAddedSoftCost === 0);

// 4. The fills never replace a real main-strip reading.
const pkg = readJson('runs/workorder/supplement-package.json');
for (const fill of pkg.fills) check(`main strip had no reading at fill slot ${fill.slot}`, field.slots[fill.slot] === null);
check('package contains one P and one Q fill',
  pkg.fills.some((f) => f.port === 'P') && pkg.fills.some((f) => f.port === 'Q'));
check('package carries no receiver-side grouping', pkg.receiverGrouping === null);
check('sealed main strip equals the replayed field save',
  JSON.stringify(pkg.mainStrip) === JSON.stringify(field.slots));

// 5. Desk: independent readback plus the two measured groupings from saved evidence.
const intake = ingest(pkg);
check('desk independently reads back the unique word',
  intake.readbackMatchesSender && intake.independentReadback.margin === 10);
const split = readJson('desk/observation-split-supply.json');
const common = readJson('desk/observation-common-branch.json');
check('split-supply observation passes margin 5 on each single-group drop',
  split.passesMarginSpec && split.worstMargin === 5
  && split.groupOutages.every((o) => o.margin >= 5 && o.winner === WORD));
check('common-branch observation honestly fails (single group drops all fills, margin 0)',
  !common.passesMarginSpec && common.worstMargin === 0);
check('both observations are the same physical send package',
  split.packageFingerprint === common.packageFingerprint
  && split.packageFingerprint === packageFingerprint(pkg));
check('split and common are two distinct measured groupings',
  JSON.stringify(split.measuredGrouping) !== JSON.stringify(common.measuredGrouping));

// 6. Recompute split-supply live from the package (not the saved observation).
const liveSplit = observe(pkg, 'split-supply', { P: [7], Q: [10] });
check('live desk recomputation matches the saved split observation',
  liveSplit.worstMargin === split.worstMargin && liveSplit.packageFingerprint === split.packageFingerprint);

console.log(`ALL ${checks.length} INDEPENDENT CHECKS PASSED`);
for (const line of checks) console.log(' -', line);
