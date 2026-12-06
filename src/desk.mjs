// Independent receiving desk.
// The desk trusts its own physical power-group measurements only. The sender's
// P/Q port labels travel with the package as physical labels, but they are
// never substituted for the receiver-side grouping fact.
import { createHash } from 'node:crypto';
import { decode } from './trellis.mjs';
import { SLOTS } from './stock.mjs';

export const DESK_SCHEMA = 'trellis-desk-observation/1';
export const MARGIN_SPEC = 5;

function stableStringify(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${stableStringify(value[key])}`).join(',')}}`;
}

export function packageFingerprint(pkg) {
  return createHash('sha256').update(stableStringify(pkg)).digest('hex');
}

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

// Physical intake: verify the package against what the desk itself receives.
// Supplement ports may only occupy slots the main strip never read (null),
// and each real reading must be a clean +/-5.
export function ingest(pkg) {
  if (pkg?.schema !== 'trellis-supplement-package/1') throw new Error('Choose a Trellis supplement package.');
  if (!Array.isArray(pkg.mainStrip) || pkg.mainStrip.length !== SLOTS) throw new Error('The package main strip is malformed.');
  const receivedSlots = [...pkg.mainStrip];
  const fillsSeen = [];
  for (const fill of pkg.fills) {
    if (!Number.isInteger(fill.slot) || fill.slot < 0 || fill.slot >= SLOTS) throw new Error('A fill targets an invalid slot.');
    if (pkg.mainStrip[fill.slot] !== null) throw new Error(`Slot ${fill.slot} already holds a main-strip reading; replacement is refused.`);
    if (Math.abs(fill.voltage) !== 5) throw new Error(`Slot ${fill.slot} arrived with a non-clean reading ${fill.voltage}.`);
    receivedSlots[fill.slot] = fill.voltage;
    fillsSeen.push({ slot: fill.slot, portLabel: fill.port, realReading: fill.voltage });
  }
  const independentReadback = rank(receivedSlots);
  return {
    receivedSlots,
    fillsSeen,
    independentReadback,
    readbackMatchesSender: independentReadback.unique && independentReadback.winner === pkg.senderWord,
  };
}

// measuredGrouping is the desk's own measurement: { groupName: [slot, ...] }.
// Every received fill must appear in exactly one measured group.
function normalizeGrouping(measuredGrouping, fillSlots) {
  const groups = Object.entries(measuredGrouping).map(([group, slots]) => [group, [...slots].sort((a, b) => a - b)]);
  const assigned = groups.flatMap(([, slots]) => slots).sort((a, b) => a - b);
  const expected = [...fillSlots].sort((a, b) => a - b);
  if (assigned.length !== new Set(assigned).size) throw new Error('A measured fill slot belongs to more than one power group.');
  if (assigned.join(',') !== expected.join(',')) {
    throw new Error('The measured grouping must cover exactly the fills physically received.');
  }
  return groups;
}

// One desk observation under one physically measured power grouping, including
// the worst-case check that drops one measured group at a time.
export function observe(pkg, mode, measuredGrouping) {
  const fingerprint = packageFingerprint(pkg);
  const intake = ingest(pkg);
  const groups = normalizeGrouping(measuredGrouping, intake.fillsSeen.map((fill) => fill.slot));
  const groupOutages = groups.map(([group, slots]) => {
    const dropped = new Set(slots);
    const remaining = intake.receivedSlots.map((voltage, slot) => (dropped.has(slot) ? null : voltage));
    const result = rank(remaining);
    return {
      group,
      slotsDropped: slots,
      unique: result.unique,
      winner: result.winner,
      tiedWords: result.tiedWords,
      cost: result.cost,
      nextCost: result.nextCost,
      margin: result.margin,
    };
  });
  const worstMargin = Math.min(...groupOutages.map((outage) => outage.margin));
  return {
    schema: DESK_SCHEMA,
    packageFingerprint: fingerprint,
    mode,
    measuredGrouping: Object.fromEntries(groups),
    fillsSeen: intake.fillsSeen,
    independentReadback: intake.independentReadback,
    senderWord: pkg.senderWord,
    readbackMatchesSender: intake.readbackMatchesSender,
    groupOutages,
    worstMargin,
    passesMarginSpec: worstMargin >= MARGIN_SPEC,
  };
}
