import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { frameState, judgeWord } from '../src/app.mjs';
import { loadRun, saveRun } from '../src/archive.mjs';
import { hardLevel, paintHard, toCsv } from '../src/evidence.mjs';
import { drive, openRun, receive, releasedReadings } from '../src/receiver.mjs';
import { checkConfig, defaultConfig, strips, wires } from '../src/stock.mjs';
import { decode, encode } from '../src/trellis.mjs';

const setup = (overrides) => ({ ...defaultConfig, ...overrides });
const hard = (volts) => volts.map((voltage) => Number(voltage > 0)).join('');
const blank = () => Array(16).fill(null);

describe('stock', () => {
  test('stock | preserves the same hard signs with independently placed weak readings', () => {
    assert.equal(hard(strips.scout.readings), '0100100100110001');
    assert.equal(hard(strips.scout.readings), hard(strips.flint.readings));
    assert.notDeepEqual(strips.scout.readings, strips.flint.readings);
  });
  test('stock | hits every logical slot exactly once in each physical route', () => {
    for (const { order } of Object.values(wires)) assert.deepEqual([...order].sort((a, b) => a - b), wires.direct.order);
  });
  test('stock | groups parity within separate halves', () => assert.deepEqual(wires.halves.order, [0, 2, 4, 6, 1, 3, 5, 7, 8, 10, 12, 14, 9, 11, 13, 15]));
  test('stock | advances by the real stride and wraps at sixteen', () => {
    assert.deepEqual(wires.stride7.order.slice(0, 6), [0, 7, 14, 5, 12, 3]);
    assert.deepEqual(wires.stride3.order.slice(0, 7), [0, 3, 6, 9, 12, 15, 2]);
  });
  test('stock | allows a loss ending at the last tick and rejects a wrapped loss', () => {
    assert.equal(checkConfig(setup({ start: 15, length: 1 })).length, 1);
    assert.throws(() => checkConfig(setup({ start: 15, length: 2 })), /within/);
    assert.throws(() => checkConfig(setup({ wire: 'constructor' })), /wiring/);
  });
});

describe('closed trellis', () => {
  test('trellis | uses the actual tail of the source at the first output pair', () => {
    assert.deepEqual(encode('01011011').slice(0, 4), [0, 1, 0, 0]);
    assert.deepEqual(encode('00000000'), Array(16).fill(0));
    assert.throws(() => encode('111'), /eight/);
  });
  test('trellis | separates identical hard captures with live signed magnitudes', () => {
    const scout = decode([...strips.scout.readings]);
    const flint = decode([...strips.flint.readings]);
    assert.deepEqual(scout, { cost: 3, nextCost: 27, best: [{ word: '01011011', cost: 3, memory: '11' }] });
    assert.deepEqual(flint, { cost: 3, nextCost: 27, best: [{ word: '01101011', cost: 3, memory: '11' }] });
  });
  test('trellis | preserves both equal paths after throwing away amplitude', () => {
    const result = decode(strips.scout.readings.map(Math.sign));
    assert.equal(result.cost, 3);
    assert.deepEqual(result.best.map((path) => path.word), ['01011011', '01101011']);
  });
  test('trellis | scores neither explicit erasure nor measured zero as a bit vote', () => {
    const erased = blank();
    const zero = [...erased];
    zero[3] = 0;
    assert.deepEqual(decode(erased), decode(zero));
    assert.equal(decode(erased).best.length, 256);
    assert.equal(decode(erased).nextCost, null);
  });
  test('trellis | matches independent exhaustive scoring for mixed signs, zeros and erasures', () => {
    let seed = 11;
    const words = Array.from({ length: 256 }, (_, index) => index.toString(2).padStart(8, '0'));
    const expectedBits = (word, index) => {
      const bit = Number(word[index >> 1]);
      const older = Number(word[((index >> 1) + 6) % 8]);
      const previous = index % 2 ? 0 : Number(word[((index >> 1) + 7) % 8]);
      return (bit + older + previous) % 2;
    };
    for (let example = 0; example < 32; example += 1) {
      const volts = Array.from({ length: 16 }, () => { seed = (seed * 53 + 49) % 101; return seed % 4 ? seed % 15 - 7 : null; });
      const ranked = words.map((word) => [word, volts.reduce((sum, voltage, index) => sum + (voltage && expectedBits(word, index) !== Number(voltage > 0) ? Math.abs(voltage) : 0), 0)]);
      const minimum = Math.min(...ranked.map(([, cost]) => cost));
      const second = Math.min(...ranked.filter(([, cost]) => cost > minimum).map(([, cost]) => cost));
      const result = decode(volts);
      assert.equal(result.cost, minimum);
      assert.equal(result.nextCost, second === Infinity ? null : second);
      assert.deepEqual(result.best.map((path) => path.word), ranked.filter(([, cost]) => cost === minimum).map(([word]) => word));
    }
  });
});

describe('receiver', () => {
  test('receiver | makes each click a real physical receive event', () => {
    const run = drive(setup({ wire: 'halves' }), 3);
    assert.deepEqual(run.rows.map(({ logical }) => logical), [0, 2, 4]);
    assert.equal(run.waiting, 2);
    assert.equal(run.released, 1);
  });
  test('receiver | does not release past a logical slot which has yet to arrive', () => {
    const run = drive(setup({ wire: 'halves' }), 2);
    assert.equal(run.slots[2], -9);
    assert.equal(releasedReadings(run)[2], undefined);
    assert.equal(releasedReadings(run)[1], undefined);
  });
  test('receiver | advances past a physically encountered loss while retaining it as null', () => {
    const run = drive(setup({ wire: 'halves', start: 4, length: 2 }), 5);
    assert.equal(run.slots[1], null);
    assert.equal(run.slots[3], undefined);
    assert.equal(run.released, 3);
    assert.equal(run.rows[4].voltage, null);
    assert.equal(run.waiting, 2);
  });
  test('receiver | records actual peak waiting before releasing the completed strip', () => {
    const peaks = Object.keys(wires).map((wire) => drive(setup({ wire }), 16).peak);
    assert.deepEqual(peaks, [0, 3, 7, 10, 12]);
  });
  test('receiver | uses an immutable next event and stops after sixteen ticks', () => {
    const initial = openRun(defaultConfig);
    assert.equal(receive(initial).rows.length, 1);
    assert.equal(initial.rows.length, 0);
    const full = drive(defaultConfig, 16);
    assert.equal(receive(full), full);
    assert.equal(full.waiting, 0);
  });
});

describe('original evidence', () => {
  test('evidence | maps signs to hard image levels regardless of magnitude', () => {
    assert.equal(hardLevel(-1), hardLevel(-9));
    assert.equal(hardLevel(1), hardLevel(9));
    assert.notEqual(hardLevel(1), hardLevel(-1));
  });
  test('evidence | distinguishes future, explicit erasure and a measured zero', () => {
    assert.deepEqual([undefined, null, 0].map(hardLevel), ['future', 'erased', 'neutral']);
  });
  test('evidence | uses identical paint commands on completed direct hard images', () => {
    function commands(strip) {
      const result = [];
      const context = { fillRect(...args) { result.push(['fill', this.fillStyle, ...args]); }, strokeRect(...args) { result.push(['stroke', this.strokeStyle, ...args]); }, fillText(...args) { result.push(['text', this.fillStyle, ...args]); } };
      const canvas = { getContext: () => context };
      paintHard(canvas, drive(setup({ strip }), 16).slots);
      assert.deepEqual([canvas.width, canvas.height], [640, 240]);
      return result;
    }
    assert.deepEqual(commands('scout'), commands('flint'));
  });
  test('evidence | exports only physically consumed events in arrival order', () => {
    const run = drive(setup({ wire: 'stride7', start: 1, length: 1 }), 3);
    assert.deepEqual(toCsv(run).trim().split('\n').slice(1), ['0,0,G0,-9,9,0,received,1,0', '1,7,G1,,,,erased,1,1', '2,14,G0,-9,9,0,received,1,2']);
  });
  test('evidence | keeps measured zero in a received CSV row', () => {
    const run = { rows: [{ tick: 0, logical: 0, voltage: 0, released: 1, waiting: 0 }] };
    assert.match(toCsv(run), /0,0,G0,0,0,,received,1,0/);
  });
});

describe('run archive', () => {
  test('archive | reopens the exact physical prefix and waiting slots', () => {
    const halfway = drive(setup({ strip: 'flint', wire: 'halves', start: 2, length: 3 }), 6);
    assert.deepEqual(loadRun(saveRun(halfway)), halfway);
    assert.equal(receive(loadRun(saveRun(halfway))).rows.at(-1).tick, 6);
  });
  test('archive | restores the complete run with its peak and all received voltages', () => {
    const full = drive(setup({ wire: 'stride7' }), 16);
    assert.deepEqual(loadRun(saveRun(full)), full);
    assert.equal(loadRun(saveRun(full)).peak, 12);
  });
  test('archive | rejects corrupt JSON and foreign save versions', () => {
    assert.throws(() => loadRun('!'), /read as JSON/);
    assert.throws(() => loadRun('{"schema":"trellis-strip/2"}'), /save/);
  });
  test('archive | rejects an invalid tick count before replay', () => {
    const input = JSON.parse(saveRun(openRun(defaultConfig)));
    input.ticks = 16.5;
    assert.throws(() => loadRun(JSON.stringify(input)), /tick count/);
  });
  test('archive | replays trusted actions even if derived slot values are injected into the save', () => {
    const real = drive(defaultConfig, 3);
    const input = JSON.parse(saveRun(real));
    input.slots = Array(16).fill(1);
    input.peak = 16;
    assert.deepEqual(loadRun(JSON.stringify(input)), real);
  });
});

describe('bench entry', () => {
  test('app | checks a matching complete Scout frame', () => assert.equal(judgeWord(drive(defaultConfig, 16), '01011011'), 'matched'));
  test('app | rejects a different otherwise valid source word on the same received frame', () => assert.equal(judgeWord(drive(defaultConfig, 16), '01101011'), 'mismatch'));
  test('app | does not check a physical prefix even if its released evidence has one path', () => {
    assert.equal(frameState(drive(defaultConfig, 15)).complete, false);
    assert.equal(judgeWord(drive(defaultConfig, 15), '01011011'), 'incomplete');
  });
  test('app | keeps the ambiguity after a whole-frame loss', () => {
    const full = drive(setup({ length: 16 }), 16);
    assert.equal(judgeWord(full, '01011011'), 'ambiguous');
    assert.equal(frameState(full).result.best.length, 256);
  });
  test('app | checks a complete bare frame on a different physical route', () => {
    const full = drive(setup({ strip: 'flint', wire: 'stride7' }), 16);
    assert.equal(judgeWord(full, '01101011'), 'matched');
  });
});
