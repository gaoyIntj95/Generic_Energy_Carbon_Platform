import type { BalanceOperatingLog } from '../../src/modules/energy-efficiency/balanceAiContract.ts';
import type { CostAttachmentPreview } from '../../src/modules/energy-efficiency/costAttachment.ts';

const header = /^A1 用能单元 \| B1 日期 \| C1 设备 \| D1 运行时长[（(]h[）)] \| E1 停机通电时长[（(]h[）)]$/;
const rowPattern = /^A(\d+) ([^|]{1,100}) \| B\1 (\d{4}-\d{2}-\d{2}) \| C\1 ([^|]{1,100}) \| D\1 (\d+(?:\.\d+)?) \| E\1 (\d+(?:\.\d+)?)$/;

/** Only the pilot schema can be associated as an operating log. Other previews remain unread for evidence purposes. */
export function readOperatingLog(preview: CostAttachmentPreview): BalanceOperatingLog | undefined {
  const [first, ...rows] = preview.excerpts;
  if (preview.status !== 'parsed' || !first || !header.test(first.text) || !rows.length) return;
  const sheet = first.location.split(' · 第 ')[0] + ' · 第 ';
  let object = '';
  let period = '';
  const powered: typeof rows = [];
  for (const row of rows) {
    const fields = row.text.match(rowPattern);
    if (!fields || !row.location.startsWith(sheet)) return;
    const [, , name, date, , running, poweredOffShift] = fields;
    const timestamp = Date.parse(date + 'T00:00:00Z');
    const month = date.slice(0, 7);
    if (!Number.isFinite(timestamp) || new Date(timestamp).toISOString().slice(0, 10) !== date
      || (object && object !== name) || (period && period !== month)
      || ![running, poweredOffShift].every(value => Number(value) <= 24)) return;
    object = name;
    period = month;
    if (Number(poweredOffShift) > 0) powered.push(row);
  }
  return { object, period, rowCount: rows.length, stoppedPoweredRows: powered.length,
    excerpts: (powered.length ? powered : rows).slice(0, 3) };
}
