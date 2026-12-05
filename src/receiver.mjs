import { checkConfig, SLOTS, strips, wires } from './stock.mjs';

export function openRun(input) {
  const config = checkConfig(input);
  return { config, rows: [], slots: Array(SLOTS).fill(undefined), released: 0, waiting: 0, peak: 0 };
}

export function receive(run) {
  const tick = run.rows.length;
  if (tick === SLOTS) return run;
  const { config } = run;
  const logical = wires[config.wire].order[tick];
  const erased = tick >= config.start && tick < config.start + config.length;
  const voltage = erased ? null : strips[config.strip].readings[logical];
  const slots = [...run.slots];
  slots[logical] = voltage;
  let released = run.released;
  while (released < SLOTS && slots[released] !== undefined) released += 1;
  const waiting = tick + 1 - released;
  const row = { tick, logical, voltage, released, waiting };
  return { ...run, rows: [...run.rows, row], slots, released, waiting, peak: Math.max(run.peak, waiting) };
}

export function drive(input, ticks) {
  if (!Number.isInteger(ticks) || ticks < 0 || ticks > SLOTS) throw new Error('The completed tick count must be 0–16.');
  let run = openRun(input);
  for (let tick = 0; tick < ticks; tick += 1) run = receive(run);
  return run;
}

export function releasedReadings(run) {
  return run.slots.map((voltage, logical) => logical < run.released ? voltage : undefined);
}
