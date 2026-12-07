import type { BudgetDiagnosis, BudgetScenarioContext } from '../../src/modules/energy-efficiency/budgetAnalysis.ts';
import { budgetScenarioLabel } from '../../src/modules/energy-efficiency/budgetAnalysis.ts';
import { budgetReportChapters, type BudgetReportNarrative } from '../../src/modules/energy-efficiency/budgetReportAnalysis.ts';
import type { DeepSeekAgent } from './deepseek.ts';
import { adoptBudgetCheck, budgetProfessionalInstructions, budgetProfessionalRequest,
  buildBudgetProfessionalContext, parseBudgetSelections, renderBudgetCheck } from './budgetProfessional.ts';

export function validateBudgetInterpretation(answer: string, diagnosis: BudgetDiagnosis, context?: BudgetScenarioContext) {
  const { budget } = diagnosis;
  const affirmative = answer.split(/[。；！？\n]/).filter(line =>
    !/^(?:尚无|缺少|缺乏|无法|不能|需要取得|请另行核对)/.test(line.trim())).join('。');
  if (diagnosis.kind === 'energy' && /(?:没有|无需|不必|未发现)[^。]{0,18}排放来源|(?:碳预算|碳排放预算|排放源)[^。]{0,12}(?:达标|未超|超额|超支)|tCO[₂2]e/i.test(affirmative)) {
    throw new Error('用能诊断没有配对的碳预算依据，不能采纳排放或碳预算结论。');
  }
  if (diagnosis.kind === 'carbon' && /(?:用能|能耗|能源)预算.{0,12}(?:充足|达标|超额|超支|未超)|(?:超额|达标).{0,8}(?:用能|能源)预算/.test(answer)) {
    throw new Error('碳诊断不能确认用能预算执行结论。');
  }
  if (diagnosis.kind === 'carbon' && budget.cumulativeBudget == null
    && /(?:缺口|超额|偏差)[^。，；]{0,12}(?:全部|主要|集中|落在)[^。，；]{0,12}月/.test(answer)) {
    throw new Error('当前没有可比的分月预算，无法把年度缺口归到某个月。');
  }
  if (budget.lowerBoundVerified && /下限.{0,5}(?:尚不确定|不能确定|无法确认|待核实)/.test(answer)) throw new Error('当前已确认超额下限，完整差额仍需补齐来源。');
  const referenceCarbon = diagnosis.kind === 'carbon' && (budget.carbonBasis ?? budget.carbonScope) !== 'complete';
  const amounts: Record<string, number | null> = {
    '年度预算消耗比例': budget.usedRate, '同期预算执行率': budget.periodExecutionRate,
    '累计预算偏差': budget.periodVariance, '累计预算': budget.cumulativeBudget,
    '累计实际': budget.used, '年度预算': budget.target, '剩余年度预算': budget.balance,
  };
  for (const match of answer.matchAll(/(年度预算消耗比例|同期预算执行率|累计预算偏差|累计预算|累计实际|剩余年度预算|年度预算)(?:量|值)?(?:约为|为|是|约|等于)?\s*([+-]?[\d,]+(?:\.\d+)?)/g)) {
    if (match[1] === '年度预算' && /(?:高于|低于|超出)$/.test(answer.slice(0, match.index))) continue;
    const expected = amounts[match[1]];
    const number = match[2].replaceAll(',', '');
    const precision = number.split('.')[1]?.length ?? 0;
    if (expected === null || Math.abs(Number(number) - expected) > 0.5 * 10 ** -precision + 1e-8) {
      throw new Error('指标与本轮程序计算不一致，请核对所引用的字段。');
    }
  }
  const claims = answer.split(/[。！？；\n]/);
  for (const line of claims) {
    const asserted = line.replace(/(?:不能|不得|无法|尚未|不等于|不代表|不作为|不认定|暂不认定)[^，,。；;]*/g, '');
    if ((referenceCarbon && /(?:预算|碳排放).{0,8}(?:红色预警|高风险|中风险|低风险|风险等级)|(?:必须|需下达).{0,10}(?:压减|减排)(?:额度|指标|要求)/.test(asserted))
      || /已实现.{0,10}(节能|减排)|(?:缺口|超预算量).{0,10}(?:就是|等于|可直接).{0,6}(节能|减排)|(?:偏差|超预算).{0,8}(证明|说明|就是).{0,6}浪费/.test(asserted)
      || /(?:低于计划|低于预算|预算偏差|同期超偏).{0,18}(?:主要来自|主要由|归因于|直接证明|受).{0,6}(?:单位能耗|单耗|产量|节能)/.test(asserted)
      || /(?:总量上升|用能增加).{0,12}(?:由产量带来|由增产造成)/.test(asserted) && diagnosis.production !== null
        && diagnosis.production.scaleEffect + diagnosis.production.intensityEffect <= 0
      || (/零折标品种/.test(asserted) && !budget.conditional)
      || (/RDF/i.test(asserted) && !budget.conditional && !diagnosis.carbonMonthly?.activities?.some(row => /RDF/i.test(row.name)))
      || (diagnosis.kind === 'carbon' && !diagnosis.annual
        && /已确认全口径|正式核算已完成|全口径.{0,12}(?:已超|预计超)|与能耗同比例下降|年度碳排放预计超标|(?:已记录|月度)实绩(?:为|是|合计|有)?\s*[\d,]/.test(asserted))
      || (diagnosis.carbonMonthly && /(?:预算实绩|累计实绩|(?:允许使用|可用额度|可用余额|剩余可用预算)(?:为|有|约)?\s*[\d,]+\s*tCO₂e)/.test(asserted))
      || (diagnosis.carbonMonthly && /(?:预算执行率|正式执行率).{0,12}[\d０-９]+|(?:认定|构成|属于|确认为|已经|已|预计).{0,6}(?:正式超额|正式预算超额|预算超额|超预算)|(?:估算差额|估算值).{0,12}(?:即为|就是|等于).{0,8}(?:超额|执行率)/.test(asserted))
      || (diagnosis.carbonMonthly && /已记录排放.{0,35}已(?:超过|高于)年度目标/.test(asserted)
        && !/估算|已覆盖来源/.test(asserted.split(/[；;]/)[0]))
      || (budget.firstMissingMonth !== null && /(?:剩余可用预算|可用额度|实际可用余额).{0,7}(?:为|有|约)\s*[\d,]+/.test(asserted))
      || (budget.actualOver === null && /(?:年度预算已超出|已经超出年度预算|已超年度预算|年度预算已经超支)/.test(line))
      || /(?:新增|删除|重排)(?:一项|本轮)?(?:诊断)?发现/.test(asserted)
      || /(?:高于|低于|下降|减少|增加).{0,9}\s-\d/.test(asserted)
      || (diagnosis.kind === 'energy' && /(?:单月|当月|月).{0,6}(?:计划投入|计划产量|排产量).{0,5}[\d,]+\s*tce\b/i.test(asserted))) {
      throw new Error('该判断超出本轮预算事实，请按已核实的执行范围和预测条件解释。');
    }
  }
  const scenario = context?.pending ? undefined : diagnosis.scenarios.find(item => item.kind === context?.kind);
  if (scenario?.kind === 'production' && /(?:平均|单位).{0,6}(?:用能|能耗|排放)强度.{0,15}[\d,]+\s*(?:tce|tCO₂e)(?![\w/])/i.test(answer)) {
    throw new Error('用能或排放强度须用单位产量口径，不能写成总需求。');
  }
  for (const match of answer.matchAll(/(基准预测|基准情景|生产计划情景|节能措施情景|降碳措施情景)(?:下[，,：:]?)?\s*(?:预计|预测|试算)?(?:全[年期]|年末|年底)?(?:预计|预测|试算)?(?:用能(?:量)?|排放(?:量)?)?(?:约为|为|约|是)?\s*([\d,]+(?:\.\d+)?)\s*(?:tce|tCO₂e)/gi)) {
    const expected = match[1].startsWith('基准') ? budget.forecast
      : diagnosis.scenarios.find(item => budgetScenarioLabel(item.kind, diagnosis.kind) === match[1])?.yearEnd ?? null;
    const value = match[2].replaceAll(',', '');
    if (expected === null || Math.abs(Number(value) - expected) > 0.5 * 10 ** -(value.split('.')[1]?.length ?? 0) + 1e-8) {
      throw new Error('预测数值与其标注的情景不一致，请分别引用基准预测及对应情景的出数。');
    }
  }
}

export interface BudgetReportReviewEvent {
  attempt: number;
  chapter?: keyof BudgetReportNarrative;
  outcome: 'accepted' | 'rejected' | 'skipped';
  reason?: string;
  evidenceIds?: string[];
}

export async function generateBudgetReportNarrative(diagnosis: BudgetDiagnosis, context: BudgetScenarioContext, model: DeepSeekAgent,
  onReview?: (event: BudgetReportReviewEvent) => void) {
  const data = buildBudgetProfessionalContext(diagnosis, context);
  const narrative: Partial<BudgetReportNarrative> = {};
  const signal = AbortSignal.timeout(28_000);
  let pending = budgetReportChapters.filter(chapter => data.candidates[chapter].length);
  for (let attempt = 1; attempt <= 2 && pending.length && !signal.aborted; attempt++) {
    let selections: Record<string, unknown>;
    const tasks = Object.fromEntries(pending.map(chapter => [chapter, data.candidates[chapter]]));
    try {
      const instructions = budgetProfessionalInstructions
        + '\n仅生成这些章节：' + pending.join('、') + '。'
        + (attempt === 2 ? '上次这些章节使用了无效编号或缺少选择，只填写本次候选中的编号或 null。' : '');
      selections = parseBudgetSelections(await model.writeReport(instructions, budgetProfessionalRequest(data, tasks), signal));
    } catch (error) {
      onReview?.({ attempt, outcome: 'rejected', reason: error instanceof Error ? error.message : '报告请求失败' });
      continue;
    }
    pending = pending.filter(chapter => {
      try {
        const check = adoptBudgetCheck(selections[chapter], data.candidates[chapter]);
        if (check) narrative[chapter] = [renderBudgetCheck(check)];
        onReview?.({ attempt, chapter, outcome: check ? 'accepted' : 'skipped' });
        return false;
      } catch (error) {
        onReview?.({ attempt, chapter, outcome: 'rejected', reason: error instanceof Error ? error.message : '检查项校验失败' });
        return true;
      }
    });
  }
  return narrative;
}
