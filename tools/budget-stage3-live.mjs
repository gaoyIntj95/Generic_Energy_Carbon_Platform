/* global console, fetch, process, Response, structuredClone */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { BalanceAiService } from '../server/balance-ai/service.ts';
import { readDeepSeekConfig } from '../server/balance-ai/deepseek.ts';
import { budgetQuestionPrefix } from '../src/modules/energy-efficiency/budgetReview.ts';

const stage31Replay = process.argv.includes('--stage31-replay');
const stage31 = process.argv.includes('--stage31') || stage31Replay;
const directory = process.env.BUDGET_REVIEW_DIR ?? (stage31Replay ? 'outputs/budget-stage31/final-replay'
  : stage31 ? 'outputs/budget-stage31/live' : 'outputs/budget-stage3/live');
const replayFrom = stage31Replay ? 'outputs/budget-stage31/live' : process.env.BUDGET_REPLAY_FROM;
const config = replayFrom ? { apiKey: 'offline', model: 'archive' } : readDeepSeekConfig();
if (!config) throw new Error('缺少模型配置');
mkdirSync(directory, { recursive: true });

const months = (amount, closed = false) => Array.from({ length: 12 }, (_, i) => closed && i >= 6 ? null : amount);
function energy({ target = 1200, actual = months(90, true), allocation = months(target / 12), production = true } = {}) {
  return {
    kind: 'energy', year: 2026, scope: '全企业', closedMonths: 6, target: { value: target, version: 1 },
    actual, previous: months(100), monthlyTargetValues: allocation, comparable: true, excluded: [],
    energySeries: [{ id: 'power', name: '电力', months: actual }],
    previousEnergySeries: [{ id: 'power', name: '电力', months: months(100) }],
    production: production ? { unit: 't', products: 1, basis: '同一产品同期产量', actual: months(110, true), previous: months(100) } : undefined,
  };
}

const carbon = {
  kind: 'carbon', year: 2026, scope: '全企业', closedMonths: 6, target: { value: 1200, version: 1 },
  annual: null, unavailable: '年度核算待确认。', monthlyTargetValues: months(100),
  monthly: { actual: months(110, true), previous: months(100), source: '企业电力活动量按同一适用因子估算。',
    historySource: '上年电力活动量按本轮因子重算。', omissions: ['未覆盖废水与运输排放。'], coverage: 'energy-related',
    annualSupplement: [{ name: '工艺及逸散', value: 120, reference: '截至6月分析前已登记的合成年度估计' }] },
};
const uneven = [...months(80).slice(0, 6), ...months(120).slice(0, 6)];
const missing = [90, 0, 90, null, 100, 110, ...Array(6).fill(null)];
const unit = (scopeId, scope, actual) => ({ ...energy({ actual, allocation: uneven }), scopeId, scope });
const scenes = [
  ['B01', 1, energy(), '年度目标能否达成？预算执行低于计划时，管理人员应如何判断是否有节能成效？'],
  ['B02', 2, energy(), '年度目标能否达成？为什么历史基准与当前生产计划情景不同，管理人员应优先核实什么？'],
  ['B03', 2, energy({ actual: [60, 130, 90, 90, 90, 90, ...Array(6).fill(null)],
    allocation: [200, 0, 50, 50, 50, 130, ...Array(6).fill(120)] }),
  '同期预算偏差集中在哪些月份？如果目的是管住超预算风险，优先查哪个月，能否用同期产量变化解释预算偏差？'],
  ['B04', 1, energy({ target: 1000 }), '如何倒推剩余月份的管控要求？先检查什么，并跟踪哪些指标？'],
  ['B05', 2, energy({ actual: missing }), '当前还缺哪些预算判断依据？缺月后已记录的月份怎样处理，能否判断剩余预算可用？'],
  ['B06', 1, energy({ allocation: uneven }), '同期预算偏差集中在哪些月份？为什么同期超偏和全年预测仍低于目标能同时成立？'],
  ['B07', 2, carbon, '当前还缺哪些预算判断依据？覆盖来源估算高于碳预算时，如何判断与能源预算结果不同的原因？'],
  ['B08', 1, energy({ target: 1000, production: false }), '如何倒推剩余月份的管控要求？目前有哪些约束缺失，可以承诺节能量吗？'],
];

async function run([scene, repeat, current, question, pageUnits]) {
  const file = join(directory, scene + '-' + repeat + '.json');
  if (!stage31Replay && existsSync(file) && JSON.parse(readFileSync(file, 'utf8')).report !== undefined) return;
  const archive = replayFrom && JSON.parse(readFileSync(join(replayFrom, scene + '-' + repeat + '.json'), 'utf8'));
  const units = pageUnits ?? (scene === 'B03' ? [unit('grinding', '动力车间', months(91, true)), unit('heating', '动力车间', months(100, true))] : []);
  const snapshot = archive ? archive.snapshot : { current: !stage31 && scene === 'B05' && repeat === 2
    ? { ...current, target: { value: 350, version: 1 }, monthlyTargetValues: undefined } : current, units };
  const calls = [];
  let step;
  let pending = [];
  const service = new BalanceAiService(config, async (url, init) => {
    const record = { step, request: JSON.parse(init.body), startedAt: new Date().toISOString() };
    calls.push(record);
    try {
      const saved = pending.shift();
      if (archive && !saved?.choices) throw new Error('该步骤没有后续历史响应');
      const response = archive ? Response.json(saved) : await fetch(url, init);
      record.status = response.status;
      const body = await response.clone().json().catch(() => ({}));
      Object.assign(record, { model: body.model, choices: body.choices, usage: body.usage,
        serviceError: typeof body.error?.code === 'string' ? body.error.code : undefined });
      return response;
    } catch (error) {
      record.error = error.cause?.code ?? error.name;
      throw error;
    }
  });
  const version = service.diagnoseBudget(structuredClone(snapshot));
  const id = version.analysisId;
  const context = { kind: scene === 'B02' ? 'production' : 'baseline', pending: false };
  const completed = scene === 'B02' ? ['production'] : [];
  if (completed.length) service.simulateBudget(id, 'production', [100, 100, 100, 100, 100, 600], '12月集中排产草案，待生产部门确认');
  const result = { scene, repeat, snapshot, version, context, question, calls, reportReview: [], final: service.readBudgetVersion(id),
    ...(stage31 ? { mode: stage31Replay ? 'archive-replay' : 'live' } : {}) };
  if (scene === 'B07' && !stage31) result.energyReference = service.diagnoseBudget({ current: energy(), units: [] }).diagnosis.budget;
  try {
    for (const [name, invoke] of [
      ['opening', () => service.opening(id, undefined, context)],
      ['followup', () => service.answerIntelligently(id, budgetQuestionPrefix(result.final.diagnosis) + question, [], [], context)],
      ['report', () => service.budgetReport(id, context.kind, completed, (event) => result.reportReview.push(event))],
    ]) {
      step = name;
      pending = archive ? archive.calls.filter((call) => call.step === name) : [];
      try { result[name] = await invoke(); }
      catch (error) {
        result[name] = { error: error.message, validationReason: error.cause?.message,
          fallback: name === 'report' ? undefined : service.answer(id, question, [], [], context).answer };
      }
      writeFileSync(file, JSON.stringify(result, null, 2));
    }
    console.log(scene, repeat, calls.length, result.opening?.mode, result.followup?.mode, Object.keys(result.report ?? {}).join(','));
  } finally { service.close(); }
}

const jobs = scenes.flatMap(([scene, rounds, current, question]) => Array.from({ length: rounds },
  (_, index) => [scene, index + 1, current, question]))
  .filter(([scene, repeat]) => process.argv.length === 2 || process.argv.slice(2).some((arg) => scene === arg || scene + '-' + repeat === arg));
if (stage31) {
  if ((!stage31Replay && replayFrom) || process.argv.length !== 3) throw new Error('阶段3.1只运行预先确定的四个场景，请单独指定运行或回放。');
  const samples = [
    ['B02', 'live/B02-1.json', '年度目标能否达成？'],
    ['B03', 'live/B03-1.json', '同期预算偏差集中在哪些月份？'],
    ['B05', 'live/B05-2.json', '当前还缺哪些预算判断依据？'],
    ['B07', 'page-final/page-carbon-1.json', '当前还缺哪些预算判断依据？'],
  ];
  for (const [scene, path, question] of samples) {
    const { snapshot } = JSON.parse(readFileSync(join('outputs/budget-stage3', path), 'utf8'));
    jobs.push([scene, 1, snapshot.current, question, snapshot.units]);
  }
} else if (process.argv.includes('--page') || process.argv.includes('--page-carbon')) {
  const { createServer } = await import('vite');
  const vite = await createServer({ configFile: false, server: { middlewareMode: true, watch: null, hmr: false } });
  try {
    const { buildBudgetInput } = await vite.ssrLoadModule('/src/pages/newPrototype/budgetAiSnapshot.ts');
    const { listEnergyUnits } = await vite.ssrLoadModule('/src/mocks/energyUnitMockStore.ts');
    const cutoff = new Date('2026-11-25T12:00:00+08:00');
    const pageUnits = listEnergyUnits(2026).filter((row) => row.parentEnergyUnitId === null)
      .map((row) => buildBudgetInput('energy', 2026, row.energyUnitName, row.energyUnitId, cutoff));
    if (process.argv.includes('--page')) {
      jobs.push(['page-energy', 1, buildBudgetInput('energy', 2026, '全企业', null, cutoff), '年度目标能否达成？', pageUnits]);
    }
    jobs.push(['page-carbon', 1, buildBudgetInput('carbon', 2026, '全企业', null, cutoff, true), '当前还缺哪些预算判断依据？', []]);
  } finally { await vite.close(); }
}
await Promise.all(Array.from({ length: Math.min(4, jobs.length) }, async () => {
  while (jobs.length) await run(jobs.shift());
}));
