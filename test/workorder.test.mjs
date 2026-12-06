import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { drive } from '../src/receiver.mjs';
import { decode, encode } from '../src/trellis.mjs';
import {
  FILL_SLOTS,
  MAX_SENDS,
  ORDER_SCHEMA,
  addedSoftCost,
  currentReadback,
  exportPackage,
  legalPlans,
  loadOrder,
  openWorkOrder,
  saveOrder,
  selectPlan,
  sendNext,
  signOrder,
} from '../src/workorder.mjs';
import { ingest, observe, packageFingerprint } from '../src/desk.mjs';

const FIELD = { strip: 'scout', wire: 'direct', start: 6, length: 6 };
const WORD = '01011011';
const fieldRun = drive(FIELD, 16);

describe('work-order planning', () => {
  test('planning | the field run erased exactly physical ticks 6-11, direct mapping to logical slots 6-11', () => {
    assert.deepEqual(fieldRun.rows.slice(6, 12).map((row) => [row.tick, row.logical, row.voltage]),
      [6, 7, 8, 9, 10, 11].map((tick) => [tick, tick, null]));
    assert.deepEqual(FILL_SLOTS.filter((slot) => fieldRun.slots[slot] === null), FILL_SLOTS);
  });

  test('planning | main strip alone keeps the closed-word uncertainty with a zero margin', () => {
    const result = decode(fieldRun.slots);
    assert.equal(result.cost, 0);
    assert.equal(result.nextCost, 18);
    assert.deepEqual(result.best.map((path) => path.word).sort(), ['01001011', '01011011']);
  });

  test('planning | enumerates every one-slot and two-slot legal plan once', () => {
    const plans = legalPlans(fieldRun, WORD);
    assert.equal(plans.length, 10);
    assert.deepEqual(plans.map((candidate) => candidate.plan),
      [[7], [7, 8], [7, 10], [7, 11], [8], [8, 10], [8, 11], [10], [10, 11], [11]]);
    assert.ok(plans.every((candidate) => candidate.sends >= 1 && candidate.sends <= MAX_SENDS));
  });

  test('planning | every fill is a clean +/-5 matching the unique clean-Scout code and touches no real reading', () => {
    const code = encode(WORD);
    for (const candidate of legalPlans(fieldRun, WORD)) {
      for (const [slot, fill] of candidate.fills) {
        assert.equal(Math.abs(fill.voltage), 5);
        assert.equal(fill.voltage > 0, code[slot] === 1);
        assert.equal(fieldRun.slots[slot], null);
        assert.equal(addedSoftCost(WORD, slot, fill.voltage), 0);
      }
    }
  });

  test('planning | single-branch plans fail the tightened margin, mixed P+Q plans pass at worst margin 5', () => {
    const byPlan = Object.fromEntries(legalPlans(fieldRun, WORD).map((candidate) => [candidate.plan.join(','), candidate]));
    for (const plan of ['7', '8', '10', '11', '7,8', '10,11']) {
      assert.equal(byPlan[plan].qualified, false);
      assert.equal(byPlan[plan].worstOutage, 0);
    }
    for (const plan of ['7,10', '7,11', '8,10', '8,11']) {
      const candidate = byPlan[plan];
      assert.equal(candidate.qualified, true);
      assert.equal(candidate.noFault.unique, true);
      assert.equal(candidate.noFault.winner, WORD);
      assert.equal(candidate.noFault.margin, 10);
      assert.deepEqual(candidate.outages.P.margin, 5);
      assert.deepEqual(candidate.outages.Q.margin, 5);
      assert.equal(candidate.worstOutage, 5);
    }
  });

  test('planning | the four passing plans are mutually non-dominated and selection is deterministic', () => {
    const selection = selectPlan(fieldRun, WORD);
    assert.equal(selection.qualified, true);
    assert.deepEqual(selection.frontier.map((candidate) => candidate.plan), [[7, 10], [7, 11], [8, 10], [8, 11]]);
    assert.deepEqual(selection.plan, [7, 10]);
  });

  test('planning | refuses to open an order when no fill slot is erased, so no legal plan exists', () => {
    const clean = { strip: 'scout', wire: 'direct', start: 0, length: 0 };
    const cleanRun = drive(clean, 16);
    assert.deepEqual(legalPlans(cleanRun, WORD), []);
    assert.equal(selectPlan(cleanRun, WORD).qualified, false);
    assert.throws(() => openWorkOrder(clean, WORD), /No qualified/);
  });

  test('planning | legal plans never target a slot whose main-strip reading is real', () => {
    const partial = drive({ strip: 'scout', wire: 'direct', start: 7, length: 2 }, 16);
    const erasedFillSlots = FILL_SLOTS.filter((slot) => partial.slots[slot] === null);
    assert.deepEqual(erasedFillSlots, [7, 8]);
    for (const candidate of legalPlans(partial, WORD)) {
      assert.ok(candidate.plan.every((slot) => partial.slots[slot] === null));
    }
  });
});

describe('work-order execution', () => {
  test('execution | opens as planned, the first real send locks slot 7 on P', () => {
    const order = openWorkOrder(FIELD, WORD);
    assert.equal(order.state, 'planned');
    assert.deepEqual(order.plan, [7, 10]);
    const locked = sendNext(order);
    assert.equal(locked.state, 'locked');
    assert.deepEqual(locked.sends.map((send) => [send.slot, send.port, send.voltage]), [[7, 'P', -5]]);
  });

  test('execution | can be saved after the first send and resumed from the replay to send the next slot', () => {
    let order = sendNext(openWorkOrder(FIELD, WORD));
    const reopened = loadOrder(saveOrder(order));
    assert.deepEqual(reopened, order);
    assert.equal(reopened.state, 'locked');
    order = sendNext(reopened);
    assert.equal(order.state, 'completed');
    assert.deepEqual(order.sends.map((send) => [send.slot, send.port, send.voltage]), [[7, 'P', -5], [10, 'Q', -5]]);
  });

  test('execution | rejects a third send and any signing before completion', () => {
    const once = sendNext(openWorkOrder(FIELD, WORD));
    assert.throws(() => signOrder(once), /forbidden/);
    const twice = sendNext(loadOrder(saveOrder(once)));
    assert.throws(() => sendNext(twice), /already been sent|No unsent/);
  });

  test('execution | intermediate readback is already a unique word, and completion signs with margin 5 outages', () => {
    let order = sendNext(openWorkOrder(FIELD, WORD));
    const afterFirst = currentReadback(order);
    assert.equal(afterFirst.unique, true);
    assert.equal(afterFirst.winner, WORD);
    assert.equal(afterFirst.margin, 5);
    order = signOrder(sendNext(order));
    assert.equal(order.state, 'signed');
    assert.deepEqual(order.signOff, {
      word: WORD,
      cost: 0,
      nextCost: 10,
      margin: 10,
      outageMargin: { P: 5, Q: 5 },
      worstOutageMargin: 5,
      totalSent: 2,
      totalAddedSoftCost: 0,
    });
  });

  test('execution | replay rejects foreign schema, foreign plan and unsigned state drift', () => {
    assert.throws(() => loadOrder('{"schema":"other"}'), /work-order save/);
    const order = openWorkOrder(FIELD, WORD);
    const saved = JSON.parse(saveOrder(order));
    saved.schema = ORDER_SCHEMA;
    saved.plan = [7, 11];
    assert.throws(() => loadOrder(JSON.stringify(saved)), /no longer matches/);
    const signedSave = JSON.parse(saveOrder(signOrder(sendNext(sendNext(order)))));
    signedSave.sentSlots = [7];
    assert.throws(() => loadOrder(JSON.stringify(signedSave)), /signed order/);
  });
});

describe('transfer package', () => {
  const order = signOrder(sendNext(sendNext(openWorkOrder(FIELD, WORD))));
  const pkg = exportPackage(order);

  test('package | carries one P and one Q fill, the unchanged main strip, and no receiver grouping', () => {
    assert.equal(pkg.schema, 'trellis-supplement-package/1');
    assert.deepEqual(pkg.plan, [7, 10]);
    assert.deepEqual(pkg.fills.map((fill) => [fill.slot, fill.port, fill.voltage]), [[7, 'P', -5], [10, 'Q', -5]]);
    assert.deepEqual(pkg.mainStrip, fieldRun.slots);
    assert.equal(pkg.receiverGrouping, null);
    assert.ok(/^[0-9a-f]{64}$/.test(packageFingerprint(pkg)));
  });

  test('package | cannot be exported before sign-off', () => {
    assert.throws(() => exportPackage(sendNext(openWorkOrder(FIELD, WORD))), /signed, completed/);
  });
});

describe('independent desk', () => {
  const order = signOrder(sendNext(sendNext(openWorkOrder(FIELD, WORD))));
  const pkg = exportPackage(order);

  test('desk | independently reads back the unique source word from main reads plus fills alone', () => {
    const intake = ingest(pkg);
    assert.equal(intake.readbackMatchesSender, true);
    assert.equal(intake.independentReadback.winner, WORD);
    assert.equal(intake.independentReadback.margin, 10);
    assert.deepEqual(intake.fillsSeen.map((fill) => [fill.slot, fill.portLabel, fill.realReading]),
      [[7, 'P', -5], [10, 'Q', -5]]);
  });

  test('desk | refuses a package that replaces a real main-strip reading or carries a dirty voltage', () => {
    const dirty = structuredClone(pkg);
    dirty.mainStrip[7] = 1;
    assert.throws(() => ingest(dirty), /replacement/);
    const weak = structuredClone(pkg);
    weak.fills[0].voltage = -1;
    assert.throws(() => ingest(weak), /non-clean/);
  });

  test('desk | measured split P/Q supply: one group at a time leaves a worst margin of exactly 5', () => {
    const observation = observe(pkg, 'split-supply', { P: [7], Q: [10] });
    assert.equal(observation.readbackMatchesSender, true);
    assert.deepEqual(observation.groupOutages.map((outage) => [outage.group, outage.margin, outage.winner]),
      [['P', 5, WORD], ['Q', 5, WORD]]);
    assert.equal(observation.worstMargin, 5);
    assert.equal(observation.passesMarginSpec, true);
  });

  test('desk | measured common-branch supply: the single group drops every fill and fails margin 5', () => {
    const observation = observe(pkg, 'common-branch', { X: [7, 10] });
    assert.equal(observation.groupOutages.length, 1);
    assert.deepEqual(observation.groupOutages[0].tiedWords.sort(), ['01001011', '01011011']);
    assert.equal(observation.worstMargin, 0);
    assert.equal(observation.passesMarginSpec, false);
    // The desk still holds the same physical package under both measurements.
    const split = observe(pkg, 'split-supply', { P: [7], Q: [10] });
    assert.equal(observation.packageFingerprint, split.packageFingerprint);
  });

  test('desk | a measured grouping that omits or invents a fill slot is rejected, sender labels cannot fix it', () => {
    assert.throws(() => observe(pkg, 'bad', { P: [7], Q: [] }), /cover exactly/);
    assert.throws(() => observe(pkg, 'bad', { P: [7, 10, 11], Q: [] }), /more than one|cover exactly/);
  });
});
