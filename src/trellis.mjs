import { SOURCE_LENGTH, SLOTS } from './stock.mjs';

function emit(bit, previous, older) {
  return [bit ^ previous ^ older, bit ^ older];
}

export function encode(word) {
  if (typeof word !== 'string' || !/^[01]{8}$/.test(word)) throw new Error('Enter exactly eight source bits.');
  const bits = [...word].map(Number);
  return bits.flatMap((bit, index) => emit(bit, bits[(index + SOURCE_LENGTH - 1) % SOURCE_LENGTH], bits[(index + SOURCE_LENGTH - 2) % SOURCE_LENGTH]));
}

function disagreement(bit, voltage) {
  return voltage == null || bit === Number(voltage > 0) ? 0 : Math.abs(voltage);
}

function keepCosts(candidates) {
  candidates.sort((left, right) => left.cost - right.cost);
  const tiers = [];
  for (const path of candidates) {
    if (tiers.at(-1) !== path.cost) {
      if (tiers.length === 2) break;
      tiers.push(path.cost);
    }
  }
  return candidates.filter((path) => path.cost <= tiers.at(-1));
}

export function decode(readings) {
  if (!Array.isArray(readings) || readings.length !== SLOTS || readings.some((value) => value != null && !Number.isFinite(value))) {
    throw new Error('Provide sixteen finite readings or empty slots.');
  }
  const closed = [];
  for (let start = 0; start < 4; start += 1) {
    let states = Array.from({ length: 4 }, (_, index) => index === start ? [{ word: '', cost: 0 }] : []);
    for (let position = 0; position < SOURCE_LENGTH; position += 1) {
      const next = Array.from({ length: 4 }, () => []);
      states.forEach((paths, state) => {
        const previous = state >> 1;
        const older = state & 1;
        for (const bit of [0, 1]) {
          const outputs = emit(bit, previous, older);
          const addedCost = disagreement(outputs[0], readings[2 * position]) + disagreement(outputs[1], readings[2 * position + 1]);
          for (const path of paths) {
            next[2 * bit + previous].push({ word: path.word + bit, cost: path.cost + addedCost });
          }
        }
      });
      states = next.map(keepCosts);
    }
    closed.push(...states[start].map((path) => ({ ...path, memory: start.toString(2).padStart(2, '0') })));
  }
  const ranked = keepCosts(closed);
  const cost = ranked[0].cost;
  const best = ranked.filter((path) => path.cost === cost).sort((left, right) => left.word.localeCompare(right.word));
  return { cost, nextCost: ranked.find((path) => path.cost > cost)?.cost ?? null, best };
}
