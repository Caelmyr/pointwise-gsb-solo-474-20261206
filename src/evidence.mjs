import { SOURCE_LENGTH } from './stock.mjs';

export const HARD_IMAGE = Object.freeze({ width: 640, height: 240, cellWidth: 67, cellHeight: 65, x: 35, y: 43, dx: 73, dy: 89 });

export function hardLevel(voltage) {
  if (voltage === undefined) return 'future';
  if (voltage === null) return 'erased';
  if (voltage === 0) return 'neutral';
  return voltage > 0 ? 'one' : 'zero';
}

const fills = { one: '#eeca70', zero: '#244e4c', future: '#132324', erased: '#863f34', neutral: '#596866' };

export function paintHard(canvas, slots) {
  const { width, height, cellWidth, cellHeight, x, y, dx, dy } = HARD_IMAGE;
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext('2d');
  context.fillStyle = '#102021';
  context.fillRect(0, 0, width, height);
  slots.forEach((voltage, logical) => {
    const left = x + Math.floor(logical / 2) * dx;
    const top = y + (logical % 2) * dy;
    const level = hardLevel(voltage);
    context.fillStyle = fills[level];
    context.fillRect(left, top, cellWidth, cellHeight);
    if (level === 'future' || level === 'erased') {
      context.strokeStyle = level === 'future' ? '#365351' : '#eec098';
      context.strokeRect(left + 0.5, top + 0.5, cellWidth - 1, cellHeight - 1);
    }
  });
  context.fillStyle = '#a6c2b9';
  context.font = '12px monospace';
  for (let index = 0; index < SOURCE_LENGTH; index += 1) context.fillText(String(index), x + index * dx + 29, 24);
  context.fillText('G0', 10, y + 37);
  context.fillText('G1', 10, y + dy + 37);
  context.fillText('LEGACY HARD STRIP', x, 224);
}

export function toCsv(run) {
  const rows = ['tick,logical,generator,voltage,absolute,hard,state,released,waiting'];
  for (const { tick, logical, voltage, released, waiting } of run.rows) {
    const hard = hardLevel(voltage);
    const absolute = voltage === null ? '' : Math.abs(voltage);
    rows.push([tick, logical, `G${logical % 2}`, voltage ?? '', absolute, hard === 'one' ? '1' : hard === 'zero' ? '0' : '', voltage === null ? 'erased' : 'received', released, waiting].join(','));
  }
  return `${rows.join('\n')}\n`;
}
