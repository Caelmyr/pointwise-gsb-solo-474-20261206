import { drive } from './receiver.mjs';

export function saveRun(run) {
  return `${JSON.stringify({ schema: 'trellis-strip/1', config: run.config, ticks: run.rows.length }, null, 2)}\n`;
}

export function loadRun(text) {
  let input;
  try {
    input = JSON.parse(text);
  } catch {
    throw new Error('The save could not be read as JSON.');
  }
  if (input?.schema !== 'trellis-strip/1') throw new Error('Choose a Trellis Strip save.');
  return drive(input.config, input.ticks);
}
