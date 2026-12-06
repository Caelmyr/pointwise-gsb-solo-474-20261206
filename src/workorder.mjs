// Supplement work-order machine for the Trellis Strip bench.
// Pure, deterministic logic: every state is replayed from trusted actions,
// mirroring archive.mjs (injected slot values are never trusted).
import { drive } from './receiver.mjs';
import { decode, encode } from './trellis.mjs';
import { checkConfig, SLOTS } from './stock.mjs';

export const FILL_SLOTS = Object.freeze([7, 8, 10, 11]);
export const PORT_BRANCH = Object.freeze({ 7: 'P', 8: 'P', 10: 'Q', 11: 'Q' });
export const BRANCHES = Object.freeze(['P', 'Q']);
export const MAX_SENDS = 2;
export const FILL_VOLTAGE = 5;
export const MARGIN_SPEC = 5;
export const ORDER_SCHEMA = 'trellis-workorder/1';

function rank(slots) {
  const result = decode(slots);
  const unique = result.best.length === 1;
  return {
    unique,
    winner: unique ? result.best[0].word : null,
    tiedWords: result.best.map((path) => path.word),
    cost: result.cost,
    nextCost: result.nextCost,
    margin: unique ? result.nextCost - result.cost : 0,
  };
}

// Combine the untouched main strip with supplement fills. A branch outage
// removes every fill on that branch; erased main readings stay null.
function combine(fieldSlots, fills, dropBranch = null) {
  const slots = [...fieldSlots];
  for (const [slotText, fill] of fills) {
    const slot = Number(slotText);
    if (dropBranch !== null && PORT_BRANCH[slot] === dropBranch) continue;
    slots[slot] = fill.voltage;
  }
  return slots;
}

export function fillVoltageFor(word, slot) {
  return encode(word)[slot] ? FILL_VOLTAGE : -FILL_VOLTAGE;
}

// Incremental signed soft cost one clean fill adds on the reference word's
// closed path: |voltage| when the sign disagrees, zero when it agrees.
export function addedSoftCost(word, slot, voltage) {
  const expectedBit = encode(word)[slot];
  return expectedBit === Number(voltage > 0) ? 0 : Math.abs(voltage);
}

function subsets(slots) {
  const plans = [];
  for (let i = 0; i < slots.length; i += 1) {
    plans.push([slots[i]]);
    for (let j = i + 1; j < slots.length; j += 1) plans.push([slots[i], slots[j]]);
  }
  return plans;
}

// Every legal candidate: one or two sends, only on erased original-logic
// slots 7/8/10/11, each slot at most once, clean +/-5 from the same closed
// code source, never replacing a real main-strip reading.
export function legalPlans(fieldRun, word) {
  encode(word);
  const erased = FILL_SLOTS.filter((slot) => fieldRun.slots[slot] === null);
  return subsets(erased).map((plan) => {
    const fills = new Map(plan.map((slot) => [
      slot,
      { slot, port: PORT_BRANCH[slot], voltage: fillVoltageFor(word, slot), codeBit: encode(word)[slot] },
    ]));
    const noFault = rank(combine(fieldRun.slots, fills));
    const outages = Object.fromEntries(BRANCHES.map((branch) => [
      branch,
      rank(combine(fieldRun.slots, fills, branch)),
    ]));
    const worstOutage = Math.min(...BRANCHES.map((branch) => outages[branch].margin));
    const sends = plan.length;
    const qualified = noFault.unique
      && noFault.winner === word
      && noFault.margin >= MARGIN_SPEC
      && worstOutage >= MARGIN_SPEC;
    return { plan, fills, sends, noFault, outages, worstOutage, qualified };
  });
}

function dominates(a, b) {
  const noWorse = a.sends <= b.sends && a.worstOutage >= b.worstOutage;
  const strictlyBetter = a.sends < b.sends || a.worstOutage > b.worstOutage;
  return noWorse && strictlyBetter;
}

// Bench-side selection. Pareto filter on (fewer sends, larger outage margin);
// a dominated legal plan is never adopted. Deterministic lexicographic
// tie-break when the qualified plans are equal on both objectives.
export function selectPlan(fieldRun, word) {
  const candidates = legalPlans(fieldRun, word);
  const qualified = candidates.filter((candidate) => candidate.qualified);
  if (!qualified.length) return { qualified: false, plan: null, candidates, frontier: [] };
  const frontier = qualified.filter((candidate) => !qualified.some((other) => dominates(other, candidate)));
  frontier.sort((a, b) => (a.sends - b.sends) || (b.worstOutage - a.worstOutage)
    || a.plan.join(',').localeCompare(b.plan.join(',')));
  return { qualified: true, plan: frontier[0].plan, candidates, frontier };
}

function assertField(config, word) {
  const checked = checkConfig(config);
  const fieldRun = drive(checked, SLOTS);
  if (fieldRun.rows.length !== SLOTS) throw new Error('The field strip must complete all sixteen physical ticks.');
  encode(word);
  return { config: checked, fieldRun };
}

// One execution request: the bench itself chooses the work order. Nothing is
// sent yet; the first real send locks the chosen plan.
export function openWorkOrder(config, word) {
  const { config: checked, fieldRun } = assertField(config, word);
  const selection = selectPlan(fieldRun, word);
  if (!selection.qualified) {
    throw new Error('No qualified supplement plan meets the margin-5 spec; keep the original strip untouched.');
  }
  return {
    schema: ORDER_SCHEMA,
    config: checked,
    word,
    plan: selection.frontier[0].plan,
    selection: {
      qualified: selection.candidates.map((candidate) => ({
        plan: candidate.plan,
        sends: candidate.sends,
        noFaultMargin: candidate.noFault.margin,
        outageMargins: Object.fromEntries(BRANCHES.map((branch) => [branch, candidate.outages[branch].margin])),
        worstOutage: candidate.worstOutage,
        qualified: candidate.qualified,
      })),
      frontier: selection.frontier.map((candidate) => candidate.plan),
    },
    state: 'planned',
    sends: [],
  };
}

// Performs one real supplement send. The first call locks the plan.
export function sendNext(order) {
  if (order.state === 'signed') throw new Error('The work order is already signed.');
  if (order.state === 'completed') throw new Error('Every planned slot has already been sent.');
  const sentSlots = new Set(order.sends.map((send) => send.slot));
  const slot = order.plan.find((candidate) => !sentSlots.has(candidate));
  if (slot === undefined) throw new Error('No unsent slot remains on this work order.');
  if (sentSlots.size >= MAX_SENDS) throw new Error('At most two supplement sends are allowed.');
  const voltage = fillVoltageFor(order.word, slot);
  const send = {
    seq: order.sends.length + 1,
    slot,
    port: PORT_BRANCH[slot],
    voltage,
    codeBit: encode(order.word)[slot],
    winnerAddedCost: addedSoftCost(order.word, slot, voltage),
  };
  return {
    ...order,
    state: sentSlots.size + 1 === order.plan.length ? 'completed' : 'locked',
    sends: [...order.sends, send],
  };
}

export function fillsOf(order) {
  return new Map(order.sends.map((send) => [send.slot, {
    slot: send.slot, port: send.port, voltage: send.voltage, codeBit: send.codeBit,
  }]));
}

// Current readback from main reads plus the fills actually received so far.
export function currentReadback(order) {
  const fieldRun = drive(order.config, SLOTS);
  return rank(combine(fieldRun.slots, fillsOf(order)));
}

// Sign-off is only legal after the whole plan has been sent. Costs use the
// original tail-bite encoding and signed soft magnitudes; erasures that were
// never read contribute nothing.
export function signOrder(order) {
  if (order.state !== 'completed') {
    throw new Error('Signing is forbidden before the supplement is complete.');
  }
  const fieldRun = drive(order.config, SLOTS);
  const fills = fillsOf(order);
  const noFault = rank(combine(fieldRun.slots, fills));
  if (!noFault.unique || noFault.winner !== order.word) {
    throw new Error('The completed frame does not independently read back the unique source word.');
  }
  const outages = Object.fromEntries(BRANCHES.map((branch) => [
    branch,
    rank(combine(fieldRun.slots, fills, branch)),
  ]));
  const outageMargin = Object.fromEntries(BRANCHES.map((branch) => [branch, outages[branch].margin]));
  const signOff = {
    word: order.word,
    cost: noFault.cost,
    nextCost: noFault.nextCost,
    margin: noFault.margin,
    outageMargin,
    worstOutageMargin: Math.min(...Object.values(outageMargin)),
    totalSent: order.sends.length,
    totalAddedSoftCost: order.sends.reduce((sum, send) => sum + send.winnerAddedCost, 0),
  };
  return { ...order, state: 'signed', signOff };
}

export function saveOrder(order) {
  return `${JSON.stringify({
    schema: ORDER_SCHEMA,
    config: order.config,
    word: order.word,
    plan: order.plan,
    sentSlots: order.sends.map((send) => send.slot),
    state: order.state,
  }, null, 2)}\n`;
}

// Rebuild by replaying trusted actions; derived readings are never imported.
export function loadOrder(text) {
  let input;
  try {
    input = JSON.parse(text);
  } catch {
    throw new Error('The work-order save could not be read as JSON.');
  }
  if (input?.schema !== ORDER_SCHEMA) throw new Error('Choose a Trellis Strip work-order save.');
  let order = openWorkOrder(input.config, input.word);
  if (input.plan.join(',') !== order.plan.join(',')) {
    throw new Error('The saved plan no longer matches the bench-selected work order.');
  }
  for (const slot of input.sentSlots) {
    if (!order.plan.includes(slot)) throw new Error('A saved send targets a slot outside the locked plan.');
    order = sendNext(order);
    if (order.sends.at(-1).slot !== slot) throw new Error('Work-order replay order diverged from the save.');
  }
  if (input.state === 'signed') {
    if (order.state !== 'completed') throw new Error('A signed order must contain every planned send.');
    order = signOrder(order);
  }
  if (order.state !== input.state) throw new Error('Work-order replay state diverged from the save.');
  return order;
}

// Sealed package handed to an independent receiving desk. It carries physical
// port labels and the sender reference word, but no receiver-side power
// grouping: the desk must measure that itself.
export function exportPackage(order) {
  if (order.state !== 'signed') throw new Error('Only a signed, completed order can be transferred.');
  const fieldRun = drive(order.config, SLOTS);
  return {
    schema: 'trellis-supplement-package/1',
    config: order.config,
    senderWord: order.word,
    plan: order.plan,
    fills: order.sends.map((send) => ({
      slot: send.slot,
      port: send.port,
      voltage: send.voltage,
    })),
    mainStrip: fieldRun.slots,
    signOff: order.signOff,
    receiverGrouping: null,
  };
}
