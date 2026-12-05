import { loadRun, saveRun } from './archive.mjs';
import { paintHard, toCsv } from './evidence.mjs';
import { openRun, receive, releasedReadings } from './receiver.mjs';
import { defaultConfig, SLOTS, strips, wires } from './stock.mjs';
import { decode, encode } from './trellis.mjs';

export function frameState(run) {
  const result = decode(releasedReadings(run));
  const complete = run.rows.length === SLOTS;
  return { result, complete, unique: complete && result.best.length === 1 };
}

export function judgeWord(run, word) {
  encode(word);
  const { result, complete, unique } = frameState(run);
  if (!complete) return 'incomplete';
  if (!unique) return 'ambiguous';
  return result.best[0].word === word ? 'matched' : 'mismatch';
}

function attach(document) {
  const get = (id) => document.getElementById(id);
  const setup = get('setup');
  const hard = get('hard');
  const file = get('open');
  const number = (id) => get(id).valueAsNumber;
  const write = (id, value) => { get(id).textContent = value; };
  const setMessage = (id, message, error = false) => {
    const element = get(id);
    element.hidden = !message;
    element.textContent = message;
    element.dataset.error = error;
  };
  let run = openRun(defaultConfig);
  for (const [id, choices] of [['strip', strips], ['wire', wires]]) {
    for (const [value, choice] of Object.entries(choices)) {
      const option = document.createElement('option');
      option.value = value;
      option.textContent = choice.label;
      get(id).append(option);
    }
  }

  function setControls() {
    get('strip').value = run.config.strip;
    get('wire').value = run.config.wire;
    get('loss-start').value = run.config.start;
    get('loss-length').value = run.config.length;
  }

  function render() {
    const { result, complete, unique } = frameState(run);
    write('loaded', `${strips[run.config.strip].label} / ${wires[run.config.wire].label}`);
    write('ticker', `${run.rows.length} / ${SLOTS} ticks`);
    get('step').disabled = complete;
    get('check').disabled = !complete;
    get('progress').replaceChildren(...Array.from({ length: SLOTS }, (_, index) => {
      const marker = document.createElement('i');
      const row = run.rows[index];
      if (row) marker.className = row.voltage === null ? 'loss' : 'hit';
      return marker;
    }));
    paintHard(hard, run.slots);
    write('frame-state', complete ? unique ? 'UNIQUE' : 'AMBIGUOUS' : 'RECEIVING');
    const [first, second] = result.best;
    write('words', !run.released ? 'Awaiting ordered slots' : result.best.length > 2 ? `${result.best.length} equal paths` : second ? `${first.word} / ${second.word}` : first.word);
    write('cost', run.released ? result.cost : '–');
    write('next-cost', run.released ? result.nextCost ?? '–' : '–');
    write('memory', run.released && !second ? first.memory : '–');
    write('released', `${run.released} / ${SLOTS}`);
    write('waiting', run.waiting);
    write('peak', run.peak);
    const buffer = run.slots.flatMap((voltage, logical) => logical >= run.released && voltage !== undefined ? [voltage === null ? `${logical} ×` : logical] : []);
    const list = get('waiting-list');
    list.replaceChildren(...(buffer.length ? buffer : ['Empty']).map((slot) => {
      const item = document.createElement('li');
      item.textContent = slot;
      return item;
    }));
    const table = get('voltages');
    table.replaceChildren();
    for (const row of [...run.rows].reverse()) {
      const reading = row.voltage === null ? 'Erased' : `${row.voltage > 0 ? '+' : ''}${row.voltage} V`;
      const tr = table.insertRow();
      for (const value of [row.tick, row.logical, reading, row.released, row.waiting]) tr.insertCell().textContent = value;
    }
  }

  function download(blob, name) {
    const anchor = document.createElement('a');
    const url = URL.createObjectURL(blob);
    anchor.href = url;
    anchor.download = name;
    anchor.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  setup.addEventListener('submit', (event) => {
    event.preventDefault();
    try {
      run = openRun({ strip: get('strip').value, wire: get('wire').value, start: number('loss-start'), length: number('loss-length') });
      setMessage('verdict', '');
      setMessage('message', '');
      render();
    } catch (error) {
      setMessage('message', error.message, true);
    }
  });
  get('step').addEventListener('click', () => {
    run = receive(run);
    render();
  });
  get('download-png').addEventListener('click', () => hard.toBlob((blob) => download(blob, 'hard-strip.png'), 'image/png'));
  get('download-csv').addEventListener('click', () => download(new Blob([toCsv(run)], { type: 'text/csv' }), 'voltages.csv'));
  get('save').addEventListener('click', () => download(new Blob([saveRun(run)], { type: 'application/json' }), 'trellis-run.json'));
  file.addEventListener('change', async () => {
    if (!file.files[0]) return;
    try {
      run = loadRun(await file.files[0].text());
      setControls();
      setMessage('verdict', '');
      setMessage('message', `Resumed after ${run.rows.length} ticks.`);
      render();
    } catch (error) {
      setMessage('message', error.message, true);
    } finally {
      file.value = '';
    }
  });
  get('verify').addEventListener('submit', (event) => {
    event.preventDefault();
    const states = {
      matched: 'Word matches the unique closed path.',
      mismatch: 'Word differs from the received closed path.',
      ambiguous: 'The received frame still has equal paths.',
      incomplete: 'Complete all physical ticks before checking.',
    };
    const status = judgeWord(run, get('word').value);
    setMessage('verdict', states[status], status !== 'matched');
  });
  setControls();
  render();
}

if (typeof document !== 'undefined') attach(document);
