// Analysis only: drives the same modules the web page imports.
import { drive, openRun, receive } from '../src/receiver.mjs';
import { decode, encode } from '../src/trellis.mjs';
import { strips } from '../src/stock.mjs';

const P_SLOTS = [7, 8];
const Q_SLOTS = [10, 11];
const FILLABLE = [7, 8, 10, 11];
const TRUE_WORD = '01011011'; // sender reference, verified from the clean Scout run below

// 1. Clean Scout / Direct, no erasure, 16 physical ticks.
const clean = drive({ strip: 'scout', wire: 'direct', start: 0, length: 0 }, 16);
const cleanDecoded = decode(clean.slots);
console.log('CLEAN RUN');
console.log(' rows:', clean.rows.length, 'released:', clean.released, 'peak:', clean.peak);
console.log(' decode:', JSON.stringify(cleanDecoded));
console.log(' margin:', cleanDecoded.best.length === 1 ? cleanDecoded.nextCost - cleanDecoded.cost : 0);
console.log(' slots:', JSON.stringify(clean.slots));

// 2. Field run: Direct, physical ticks 6..11 (zero based, six consecutive) erased.
const field = drive({ strip: 'scout', wire: 'direct', start: 6, length: 6 }, 16);
const fieldDecoded = decode(field.slots);
console.log('\nFIELD RUN (main strip, no fills)');
console.log(' rows:', field.rows.length, 'released:', field.released, 'peak:', field.peak);
field.rows.forEach((r) => console.log(`  tick ${String(r.tick).padStart(2)} -> slot ${String(r.logical).padStart(2)} ${r.voltage === null ? 'ERASED' : (r.voltage > 0 ? '+' : '') + r.voltage + 'V'}`));
console.log(' slots:', JSON.stringify(field.slots));
console.log(' decode cost:', fieldDecoded.cost, 'nextCost:', fieldDecoded.nextCost, 'best count:', fieldDecoded.best.length);
console.log(' best:', fieldDecoded.best.map((p) => `${p.word}(${p.cost})`).join(', '));

// 3. Sender reference code slots and clean +/-5 fills.
const code = encode(TRUE_WORD);
const fills = Object.fromEntries(FILLABLE.map((s) => [s, code[s] ? 5 : -5]));
console.log('\nSENDER REFERENCE WORD:', TRUE_WORD);
console.log(' encoded hard slots:', code.join(''));
console.log(' clean fills:', JSON.stringify(fills));
for (const s of FILLABLE) {
  const main = field.slots[s];
  console.log(`  slot ${s} [${P_SLOTS.includes(s) ? 'P' : 'Q'}]: main=${main}, fill=${fills[s] > 0 ? '+' : ''}${fills[s]}V matches code bit ${code[s]}`);
}

// 4. Enumerate every legal plan (subset of fillable, size 1 or 2; each slot at most once).
function marginOf(slotsWithFills) {
  const result = decode(slotsWithFills);
  const winner = result.best[0];
  const unique = result.best.length === 1;
  return {
    unique,
    winner: winner.word,
    cost: result.cost,
    secondCost: result.nextCost,
    margin: unique ? result.nextCost - result.cost : 0,
  };
}
const plans = [];
for (const a of FILLABLE) {
  plans.push([a]);
  for (const b of FILLABLE) {
    if (b > a) plans.push([a, b]);
  }
}
console.log('\nPLAN SWEEP (main strip + clean fills)');
console.log('plan        group   noFault(winner/cost/2nd/margin)   P-out margin   Q-out margin   worst-outage');
for (const plan of plans) {
  const groups = plan.map((s) => (P_SLOTS.includes(s) ? 'P' : 'Q')).join('');
  const apply = (dropGroup = null) => {
    const slots = [...field.slots];
    for (const s of plan) {
      const g = P_SLOTS.includes(s) ? 'P' : 'Q';
      if (g !== dropGroup) slots[s] = fills[s];
    }
    return slots;
  };
  const noFault = marginOf(apply(null));
  const pOut = marginOf(apply('P'));
  const qOut = marginOf(apply('Q'));
  const worst = Math.min(pOut.margin, qOut.margin);
  plans.meta ||= [];
  console.log(
    `[${plan.join(',')}]`.padEnd(12),
    groups.padEnd(7),
    `${noFault.winner} c=${noFault.cost} 2nd=${noFault.secondCost} m=${noFault.margin}`.padEnd(34),
    String(pOut.margin).padEnd(14),
    String(qOut.margin).padEnd(14),
    worst,
  );
}

// Sanity: fills never overwrite a real main-strip reading.
const overwrite = FILLABLE.filter((s) => field.slots[s] !== null);
console.log('\nfill slots that were not erased on main strip:', overwrite.length ? overwrite : 'none');
console.log('scout stock hard pattern:', strips.scout.readings.map((v) => Number(v > 0)).join(''));
