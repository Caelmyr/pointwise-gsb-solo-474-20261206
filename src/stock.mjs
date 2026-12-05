export const SOURCE_LENGTH = 8;
export const SLOTS = SOURCE_LENGTH * 2;

export const strips = Object.freeze({
  scout: Object.freeze({ label: 'Scout', readings: Object.freeze([-9, 9, -9, -9, 9, -9, -9, 1, -9, -1, 1, 9, -9, -9, -9, 9]) }),
  flint: Object.freeze({ label: 'Flint', readings: Object.freeze([-9, 9, -9, -9, 1, -1, -9, 9, -9, -9, 9, 1, -9, -9, -9, 9]) }),
});

const logical = Array.from({ length: SLOTS }, (_, index) => index);
const groupParity = (slots) => [...slots.filter((index) => index % 2 === 0), ...slots.filter((index) => index % 2 === 1)];
const stride = (step) => logical.map((index) => (index * step) % SLOTS);

export const wires = Object.freeze(Object.fromEntries([
  ['direct', 'Direct', logical],
  ['halves', 'Parity within halves', [...groupParity(logical.slice(0, 8)), ...groupParity(logical.slice(8))]],
  ['stripe', 'Parity across strip', groupParity(logical)],
  ['stride3', 'Stride 3', stride(3)],
  ['stride7', 'Stride 7', stride(7)],
].map(([key, label, order]) => [key, Object.freeze({ label, order: Object.freeze(order) })])));

export const defaultConfig = Object.freeze({ strip: 'scout', wire: 'direct', start: 0, length: 0 });

export function checkConfig(input) {
  if (!input || !Object.hasOwn(strips, input.strip) || !Object.hasOwn(wires, input.wire)) {
    throw new Error('Choose a strip and a wiring route.');
  }
  const { strip, wire, start, length } = input;
  if (!Number.isInteger(start) || start < 0 || start >= SLOTS || !Number.isInteger(length) || length < 0 || start + length > SLOTS) {
    throw new Error('The loss window must stay within physical ticks 0–15.');
  }
  return { strip, wire, start, length };
}
