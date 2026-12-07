// @vitest-environment node
import { readFileSync } from 'node:fs';
import { expect, it, vi } from 'vitest';
import { budgetJudgmentEvidence, generateBudgetJudgment } from '../server/balance-ai/budgetJudgment';
import { validateBudgetInsight } from '../server/balance-ai/budgetInsights';
import { productionHistoryRange } from '../server/balance-ai/budgetDiagnosis';
import type { BudgetDiagnosis, BudgetScenarioContext, BudgetSnapshot } from '../src/modules/energy-efficiency/budgetAnalysis';

function snapshot(id: string) {
  const row = JSON.parse(readFileSync('outputs/budget-stage43-round1/' + id + '-input.json', 'utf8')) as
    { diagnosis: BudgetDiagnosis; context: BudgetScenarioContext; input?: BudgetSnapshot };
  if (row.input) row.diagnosis.productionRange = productionHistoryRange(row.input.current);
  return row;
}

it('引用值随快照改变，允许合理舍入和方法名称，拒绝错单位及互换金额', () => {
  const {diagnosis, context} = snapshot('S01');
  const {data, tasks} = budgetJudgmentEvidence(diagnosis, context);
  data.facts.REMAINING_LIMIT = '9月剩余可用预算 860 tce，剩余月份预计用能 200 tce，剩余预算为预计需求的 4.30 倍。';
  const check = (analysis: string) => validateBudgetInsight({analysis, evidenceIds:['REMAINING_LIMIT','METHOD']},
    {...tasks.remaining, checks:[]}, data, diagnosis, context, [], true);
  expect(check('按9月P50预测，剩余可用预算约为860 tce，是预计需求的4.3倍，应结合排产变化复核需求。')).toBeTruthy();
  for (const claim of ['10月','P90','4.8倍','860 t','剩余可用预算200 tce']) {
    expect(() => check(claim + '，如需核实这一判断，应结合最新排产变化复算剩余需求。')).toThrow();
  }
});

it('模型不可用时，所选情景的确定性关系与适用性限制保留', async () => {
  const {diagnosis, context} = snapshot('S02');
  const result = await generateBudgetJudgment(diagnosis, context, [], undefined, new AbortController().signal);
  const body = result.items.map(item => item.analysis).join(' ');
  for (const text of ['120 tce','+360 tce','900 tce','660 tce','240 tce','26.7%','600 t','100—110 t','490.91 tce','参考额度 360 tce','130.91 tce','54.5%','不是已批准的月度预算']) expect(body).toContain(text);
  expect(result.items.every(item => item.origin === 'rule' && !item.supplement)).toBe(true);
  expect(result.aiFailure).toBeTruthy();
});

it('重点月份按差额并列展示，净缺口为零或折标不可比时省略', async () => {
  const {diagnosis, context} = snapshot('S02');
  const scenario = diagnosis.scenarios[0];
  const values = [100, 100, 100, 100, 250, 250];
  scenario.months.forEach((month, index) => { month.forecast = values[index]; });
  const run = () => generateBudgetJudgment(diagnosis, context, [], undefined, new AbortController().signal);
  const note = (await run()).items.find(item => item.sources.some(source => source.id === 'PRESSURE'));
  expect(note?.analysis).toContain('11月、12月并列');
  diagnosis.budget.conditional = true;
  expect((await run()).items.some(item => item.sources.some(source => source.id === 'PRESSURE'))).toBe(false);
  diagnosis.budget.conditional = false;
  diagnosis.budget.target = scenario.yearEnd;
  expect((await run()).items.some(item => item.sources.some(source => source.id === 'PRESSURE'))).toBe(false);
});

it.each([
  ['S02', 'months', ['PERIOD','YOY'], '同比用能减少说明已实现节能，应核实企业是否需要继续采取措施。', false],
  ['S02', 'months', ['PERIOD','YOY'], '同比用能下降不能证明节能，仍需核实预算版本与计划产量才能解释同期差额。', true],
  ['S04', 'remaining', ['REMAINING_LIMIT','METHOD'], '若措施削减量不能核实，达标条件不成立，企业应核对措施投入月份。', false],
  ['S05', 'target', ['TARGET_HISTORY','BASELINE'], '预算增幅明显高于全年预测量，企业应先核对当前生产计划后再判断。', false],
  ['S05', 'remaining', ['REMAINING_LIMIT','METHOD'], '当前余量不构成用能约束，企业只需核对未来月份的生产计划。', false],
  ['S07', 'boundary', ['CARBON_LIMIT','CARBON_SOURCES'], '覆盖估算已经构成正式预算超额，应优先核实企业主要排放源活动数据。', false],
] as const)('专业边界 %s %s %s %s', async (id, task, evidenceIds, analysis, accepted) => {
  const {diagnosis, context} = snapshot(id);
  const model = {writeReport: vi.fn(async (_, request) => JSON.stringify(request.catalog
    ? {read:[task]} : {[task]:{analysis,evidenceIds}}))};
  const result = await generateBudgetJudgment(diagnosis, context, [], model, new AbortController().signal);
  expect(result.items.some(item => item.origin === 'ai' || item.supplement)).toBe(accepted);
});

it('模型回复不完整时用一个任务重试，仍按原证据校验', async () => {
  const {diagnosis, context} = snapshot('S02');
  const analysis = '同比用能下降不能证明节能，仍需核实预算版本与计划产量才能解释同期差额。';
  const model = {writeReport:vi.fn().mockResolvedValueOnce('{"read":["months"]}')
    .mockRejectedValueOnce(new Error('模型未返回完整报告。'))
    .mockResolvedValueOnce(JSON.stringify({months:{analysis,evidenceIds:['PERIOD','YOY']}}))};
  const result = await generateBudgetJudgment(diagnosis, context, [], model, new AbortController().signal);
  expect(model.writeReport).toHaveBeenCalledTimes(3);
  expect(result.items.some(item => item.origin === 'ai' || item.supplement)).toBe(true);
  expect(result.aiFailure).toBeUndefined();
});

