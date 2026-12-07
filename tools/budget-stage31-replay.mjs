/* global console */
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { BalanceAiService } from '../server/balance-ai/service.ts';
import { generateBudgetReportNarrative } from '../server/balance-ai/budgetReport.ts';
import { adoptBudgetCheck, buildBudgetProfessionalContext, parseBudgetSelections, renderBudgetCheck } from '../server/balance-ai/budgetProfessional.ts';

const directory = 'outputs/budget-stage3';
const output = 'outputs/budget-stage31';
mkdirSync(output, { recursive: true });

const requests = {};
const archives = {};
for (const batch of ['live', 'retest', 'targeted', 'page', 'page-final']) {
  for (const file of readdirSync(directory + '/' + batch).filter(name => name.endsWith('.json'))) {
    const path = batch + '/' + file;
    const round = JSON.parse(readFileSync(directory + '/' + path, 'utf8'));
    archives[path] = round;
    for (const call of round.calls) {
      const totals = requests[call.step] ??= { calls: 0, status: {}, toolChoices: {}, repairs: 0, messageChars: [] };
      totals.calls++;
      const status = call.status ?? call.error ?? '未记录';
      totals.status[status] = (totals.status[status] ?? 0) + 1;
      totals.messageChars.push(JSON.stringify(call.request.messages).length);
      for (const choice of call.choices ?? []) {
        for (const tool of choice.message?.tool_calls ?? []) {
          const name = tool.function.name;
          totals.toolChoices[name] = (totals.toolChoices[name] ?? 0) + 1;
        }
      }
      if (call.request.messages.at(-1)?.content?.startsWith('校验问题')) totals.repairs++;
    }
  }
}
for (const item of Object.values(requests)) {
  const sizes = item.messageChars.sort((a, b) => a - b);
  item.messageChars = { min: sizes[0], median: sizes[Math.floor(sizes.length / 2)], max: sizes.at(-1) };
}

// Each entry relates an identifiable archived phrase to a structured task.
// Reviewed proposals test rendering and validation. They are not fresh model responses.
const cases = [
  { path: 'live/B02-1.json', step: 'opening', phrase: '是否已由生产部门确认', chapter: 'forecast', supported: 'plan-confirm' },
  { path: 'live/B02-1.json', step: 'report', phrase: '基准预测年末用能', chapter: 'forecast', supported: 'plan-confirm' },
  { path: 'targeted/B02-1.json', step: 'report', phrase: '优先核查正向超偏月份', chapter: 'execution', invalid: 'period-months' },
  { path: 'live/B03-1.json', step: 'followup', phrase: '应优先查二月', chapter: 'execution', supported: 'period-months' },
  { path: 'live/B03-1.json', step: 'followup', phrase: '同期产量变化不足以解释', chapter: 'strategy', supported: 'yoy-basis' },
  { path: 'live/B05-2.json', step: 'followup', phrase: '应补齐该月记录后重新累计', chapter: 'execution', supported: 'missing-source' },
  { path: 'live/B05-2.json', step: 'followup', phrase: '无法给出剩余可用预算', chapter: 'control', invalid: 'demand-check', supported: 'missing-limit' },
  { path: 'targeted/B06-1.json', step: 'report', phrase: '正向超偏月份', chapter: 'execution', invalid: 'period-month-1', supported: 'period-months' },
  { path: 'targeted/B07-1.json', step: 'followup', phrase: '不一致', chapter: 'forecast', supported: 'carbon-split' },
  { path: 'targeted/B07-1.json', step: 'report', phrase: '剩余月份允许使用', chapter: 'control', invalid: 'demand-check', supported: 'carbon-gate' },
  { path: 'page-final/page-energy-1.json', step: 'report', phrase: '优先核查正向超偏月份', chapter: 'control', invalid: 'period-months', supported: 'verify-energy-boundary' },
  { path: 'page-final/page-carbon-1.json', step: 'followup', phrase: '已记录排放合计', chapter: 'execution', supported: 'carbon-sources' },
];

const service = new BalanceAiService();
const records = [];
try {
  for (const entry of cases) {
    const archive = archives[entry.path];
    const raw = archive.calls.flatMap((call, index) => call.step === entry.step
      ? (call.choices ?? []).map(choice => ({ call: index + 1, content: choice.message?.content })) : [])
      .find(item => item.content?.includes(entry.phrase));
    if (!raw) throw new Error('找不到历史证据 ' + entry.path + ' ' + entry.phrase);
    const { analysisId } = service.diagnoseBudget(archive.snapshot);
    for (const scenario of archive.final.diagnosis.scenarios) {
      service.simulateBudget(analysisId, scenario.kind, scenario.months.map(month => month.input), scenario.source);
    }
    const diagnosis = service.readBudgetVersion(analysisId).diagnosis;
    const data = buildBudgetProfessionalContext(diagnosis, archive.context);
    const candidates = data.candidates[entry.chapter];
    const accepted = entry.supported ? adoptBudgetCheck(entry.supported, candidates) : null;
    let rejected;
    if (entry.invalid) {
      try { adoptBudgetCheck(entry.invalid, candidates); }
      catch (error) { rejected = error.message; }
      if (!rejected) throw new Error('历史错误仍可映射到可用检查项 ' + entry.path);
    }
    records.push({ ...entry, raw, priorAdopted: archive[entry.step], facts: data.facts, candidates,
      adopted: accepted && renderBudgetCheck(accepted), rejected });
  }

  const carbon = archives['page-final/page-carbon-1.json'];
  const diagnosis = service.diagnoseBudget(carbon.snapshot).diagnosis;
  const events = [];
  const responses = [
    { execution: 'carbon-sources', forecast: 'carbon-split', control: 'demand-check', strategy: null },
    { execution: 'carbon-factors', control: 'carbon-gate' },
  ];
  const requested = [];
  const narrative = await generateBudgetReportNarrative(diagnosis, carbon.context, {
    async writeReport(_instructions, body) {
      requested.push(Object.keys(body.tasks));
      return JSON.stringify(responses.shift());
    },
  }, event => events.push(event));
  if (requested[1]?.join() !== 'control' || !narrative.control || narrative.strategy
    || !narrative.execution?.[0].includes('逐项对照目标范围')) throw new Error('章节隔离校验失败');

  let incompatible = false;
  const raw = archives['live/B03-1.json'].calls.find(call => call.step === 'followup' && call.choices[0].message.content).choices[0].message.content;
  try {
    const parsed = parseBudgetSelections(raw);
    adoptBudgetCheck(parsed.check, []);
  } catch { incompatible = true; }
  if (!incompatible) throw new Error('旧格式原文不应直接通过新协议');
  const missingArchive = readdirSync(directory + '/final-replay').reduce((sum, name) => sum
    + JSON.parse(readFileSync(directory + '/final-replay/' + name, 'utf8')).calls.filter(call => call.error).length, 0);
  writeFileSync(output + '/offline.json', JSON.stringify({ requests, records, missingArchive, chapterIsolation: { requested, events, narrative } }, null, 2));
  console.log('历史请求', Object.values(requests).reduce((sum, item) => sum + item.calls, 0), '定向回放', records.length, 'API', 0);
} finally { service.close(); }
