// @vitest-environment node
import { readFileSync } from 'node:fs';
import { expect, it, vi } from 'vitest';
import { budgetJudgmentEvidence, generateBudgetJudgment } from '../server/balance-ai/budgetJudgment';
import { productionHistoryRange } from '../server/balance-ai/budgetDiagnosis';
import type { BudgetDiagnosis, BudgetSnapshot, BudgetScenarioContext } from '../src/modules/energy-efficiency/budgetAnalysis';

function snapshot(id: string) {
  return JSON.parse(readFileSync('outputs/budget-stage43-round1/' + id + '-input.json', 'utf8')) as
    { diagnosis: BudgetDiagnosis; context: BudgetScenarioContext; input: BudgetSnapshot };
}
it('同一预算执行状态下，只有区间可能改变达标判断才提交区间任务', async () => {
  const { diagnosis, context } = snapshot('S08');
  const model = { writeReport: vi.fn() };
  expect(await generateBudgetJudgment(diagnosis, context, [], model, new AbortController().signal)).toMatchObject({state:'no-increment'});
  expect(model.writeReport).not.toHaveBeenCalled();
  diagnosis.modelForecast!.annualInterval!.p90 = diagnosis.budget.target! + 1;
  expect(budgetJudgmentEvidence(diagnosis, context).tasks.uncertainty).toBeDefined();
});
it('基准预测不能解释排产缺口，修订仍错误时不能采用', async () => {
  const { diagnosis, context, input } = snapshot('S02');
  diagnosis.productionRange = productionHistoryRange(input.current);
  const {tasks,data} = budgetJudgmentEvidence(diagnosis,context);
  expect(tasks.remaining.limitation).toContain('100—110 t');
  expect(tasks.production.limitation).toContain('600 t');
  expect(data.facts.SCENARIO_COMPARE).toContain('低于年度预算 120 tce');
  const model = {writeReport:vi.fn().mockResolvedValueOnce('{"read":["remaining"]}').mockResolvedValue(JSON.stringify({remaining:{
    evidenceIds:['REMAINING_LIMIT','SCENARIO_COMPARE'],analysis:'该缺口由历史同比缩放得出，需要优先核对排产安排及设备运行条件。'}}))};
  const result = await generateBudgetJudgment(diagnosis,context,[],model,new AbortController().signal);
  expect(result.aiFailure).toContain('未通过校验');
  expect(result.items.every(item => item.origin === 'rule' && !item.supplement)).toBe(true);
  if(input.current.kind==='energy') input.current.production!.previous[0]=null;
  expect(productionHistoryRange(input.current)).toBeUndefined();
});
it('缺少必要预算及实绩时区分依据不足', async()=>{
  const {diagnosis,context}=snapshot('S08');
  diagnosis.budget.target=null;
  expect(await generateBudgetJudgment(diagnosis,context,[],{writeReport:vi.fn()},new AbortController().signal)).toMatchObject({state:'insufficient'});
});

it('目标与剩余额度条目重复核查预算编制时仅采用一条', async () => {
  const { diagnosis, context } = snapshot('S01');
  const candidates = {
    target: {
      analysis: '预算增幅高于用能增长，若按年度目标直接配置额度，可能高估实际生产需求，应先核对编制底稿中的扩产安排。',
      evidenceIds: ['TARGET_HISTORY', 'YOY'],
    },
    remaining: {
      analysis: '企业需要复查年初生产计划与预算编制依据，再判断当初设定的年度用能目标是否符合实际需求。',
      evidenceIds: ['REMAINING_LIMIT', 'METHOD'],
    },
  };
  const model = { writeReport: vi.fn()
    .mockResolvedValueOnce('{"read":["target","remaining"]}')
    .mockResolvedValue(JSON.stringify(candidates)) };
  const result = await generateBudgetJudgment(diagnosis, context, [], model, new AbortController().signal);
  expect(result.items.map(item => item.supplement).filter(Boolean)).toEqual([candidates.target.analysis]);
  expect(result.rejected).toBe(1);
});
