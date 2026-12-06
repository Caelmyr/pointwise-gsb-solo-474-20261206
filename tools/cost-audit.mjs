// Transparent cost audit for the two tied field words under each fill stage.
import { drive } from '../src/receiver.mjs';
import { decode, encode } from '../src/trellis.mjs';

const W = '01011011';
const R = '01001011';
const field = drive({ strip: 'scout', wire: 'direct', start: 6, length: 6 }, 16).slots;
const cw = encode(W);
const cr = encode(R);
console.log('slots 6..11 main strip: E E E E E E  (E = erased, contributes no cost)');
console.log('winner', W, 'code slots 6..11:', cw.slice(6, 12).join(' '));
console.log('rival ', R, 'code slots 6..11:', cr.slice(6, 12).join(' '));

const costOn = (word, slots) => {
  const code = encode(word);
  let cost = 0;
  for (let i = 0; i < 16; i += 1) {
    const v = slots[i];
    if (v === null || v === undefined) continue;
    if (code[i] !== Number(v > 0)) cost += Math.abs(v);
  }
  return cost;
};
const stages = [
  ['bare main strip', {}],
  ['+ fill slot 7 (P, -5V)', { 7: -5 }],
  ['+ fill slot 10 (Q, -5V)', { 10: -5 }],
  ['+ both fills (sent work order)', { 7: -5, 10: -5 }],
  ['P-branch outage (drop slot 7)', { 10: -5 }],
  ['Q-branch outage (drop slot 10)', { 7: -5 }],
];
for (const [label, extra] of stages) {
  const slots = [...field];
  for (const [s, v] of Object.entries(extra)) slots[Number(s)] = v;
  const winnerCost = costOn(W, slots);
  const rivalCost = costOn(R, slots);
  const d = decode(slots);
  const margin = d.best.length === 1 ? d.nextCost - d.cost : 0;
  const tie = d.best.length > 1 ? ` TIE ${d.best.map((p) => p.word).join('/')}` : '';
  console.log(label.padEnd(34), `winner=${winnerCost} rival=${rivalCost} gap=${rivalCost - winnerCost} decodeMargin=${margin}${tie}`);
}
