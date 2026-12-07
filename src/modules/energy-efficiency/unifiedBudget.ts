import { sourceSummary } from './carbonSourceForecast';
import type { BudgetDiagnosis, BudgetInput } from './budgetAnalysis';
import { budgetPageFindings } from './budgetReview';

export function budgetQuestionKinds(text: string): ('energy' | 'carbon')[] {
  const sides = explicitBudgetQuestionKinds(text);
  if (sides.length) return sides;
  return ['energy', 'carbon'];
}

export function explicitBudgetQuestionKinds(text: string): ('energy' | 'carbon')[] {
  const carbon = /碳|排放|超排|减排|因子|核算|覆盖估算|tCO[₂2]e/i.test(text);
  const energy = /用能|能耗|能源预算|能源消费|节能|折标|超耗|tce\b/i.test(text);
  if (/能碳|两侧|两项预算|两种预算|两个预算|两边|二者/.test(text) || energy && carbon) return ['energy', 'carbon'];
  if (carbon && !energy) return ['carbon'];
  if (energy || /能源/.test(text)) return ['energy'];
  return [];
}

export function carbonCoverage(d: BudgetDiagnosis) {
  const sources = d.budget.sources ?? [];
  const reference = sources.some(r => r.status === '参考估算');
  const physical = d.physical?.rows ?? [];
  const missing = sources.some(r => r.status === '数据不足、未覆盖') || physical.some(r => r.carbonRate == null || !r.forecast);
  const ids = [...physical.map(r => r.id), ...sources.filter(r => r.status !== '经确认不涉及').map(r => r.id)];
  const targets = d.physical?.targetSources;
  const matched = !!targets?.length && ids.length === targets.length && ids.every(id => targets.includes(id));
  const history = d.physical?.coverageHistory;
  const covered = new Set([...physical.filter(r => r.carbonRate != null && r.forecast).map(r => r.id),
    ...sources.filter(r => r.value != null).map(r => r.id)]);
  const absent = ids.filter(id => !covered.has(id));
  const validHistory = history && history.comparable && history.complete && history.year < d.year && Number.isFinite(history.total) && history.total > 0
    && history.sources.length > 0 && new Set(history.sources.map(r => r.id)).size === history.sources.length
    && history.sources.every(r => ids.includes(r.id) || sources.some(s => s.id === r.id && s.status === '经确认不涉及'))
    && history.sources.every(r => Number.isFinite(r.amount) && r.amount >= 0)
    && Math.abs(history.sources.reduce((sum,r)=>sum+r.amount,0)-history.total)<0.005;
  const percent = validHistory ? history.sources.reduce((sum,r)=>sum+(covered.has(r.id)?r.amount:0),0)/history.total*100 : null;
  const minorOnly = !!validHistory && absent.length > 0 && absent.every(id => history.sources.find(r=>r.id===id)?.importance === 'minor')
    && (absent.length === 1 || absent.every(id => history.minorImpactSources?.includes(id)));
  return {reference, missing, matched, percent, minorOnly, historyYear:history?.year,
    referenceAnalysis: matched && ((reference && !missing) || minorOnly),
    label:missing ? '部分覆盖预测' : reference ? '含参考估算' : '正常预测'};
}

export function combinedBudgetFindings(sides: { diagnosis?: BudgetDiagnosis; snapshot: { units: BudgetInput[] } }[]) {
  type Finding = ReturnType<typeof budgetPageFindings>['risks'][number];
  const risks: (Finding & { refs: { kind: BudgetDiagnosis['kind']; id: string; detail: string; prompt?: string }[] })[] = [];
  const actions: { title: string; detail: string; refs: string[] }[] = [];
  for (const side of sides) {
    const d = side.diagnosis;
    if (!d) continue;
    const found = budgetPageFindings(d, side.snapshot.units);
    for (const r of found.risks) {
      const ref = { kind: d.kind, id: r.id ?? JSON.stringify([d.kind, d.year, d.scope, r.title]), detail: r.detail, prompt: r.prompt };
      if (d.kind === 'carbon' && d.physical && !carbonCoverage(d).matched
        && ['排放估算覆盖范围有限','覆盖估算高于年度预算'].includes(r.title)) {
        const title = '碳预算执行情况待核对';
        const existing = risks.find(item => item.title === title);
        if (existing) existing.refs.push(ref);
        else risks.push({...r,title,type:'分析限制',detail:'核对年度目标与预测覆盖的排放来源。',refs:[ref]});
        continue;
      }
      // Only the same missing-monthly-target condition has an established cross-business meaning.
      const same = r.title === '月度预算尚未配置' ? risks.find(item => item.title.endsWith(r.title) && item.detail === r.detail) : undefined;
      if (same) { same.title = '能碳月度预算尚未配置'; same.refs.push(ref); }
      else risks.push({ ...r, title: (d.kind === 'energy' ? '用能' : r.title.startsWith('排放') ? '碳' : '碳排放') + r.title, refs: [ref] });
    }
    for (const a of found.actions) {
      const existing = actions.find(item => item.title === a.title && item.detail === a.detail);
      const id = JSON.stringify([d.kind, d.year, d.scope, a.title]);
      if (existing) existing.refs.push(id);
      else actions.push({ ...a, refs: [id] });
    }
  }
  const priority = (risk: Finding) => risk.type === '重点研判' ? 0 : risk.type === '分析限制' ? 1 : 2;
  return { risks: risks.sort((a, b) => priority(a) - priority(b)), actions };
}

export function budgetCollaborationLimit(diagnoses: BudgetDiagnosis[], includeSourceDetails = true) {
  const energy = diagnoses.find(d => d.kind === 'energy');
  const carbon = diagnoses.find(d => d.kind === 'carbon');
  if (!energy || !carbon) return '一侧分析暂不可用，保留另一侧有效结果；暂不形成能碳综合结论。';
  if (energy.year !== carbon.year || energy.scope !== carbon.scope) return '两侧分析期间或组织范围不一致，不能合并判断。';
  if (energy.physical && carbon.physical) return (includeSourceDetails && carbon.budget.sources?.length ? sourceSummary(carbon.budget.sources) + '。' : '') + '用能与能源相关排放共用逐月分品种实物量。节约哪种能源决定其折标量和减排影响。'
    + (carbon.budget.carbonScope === 'complete' ? '两侧分别按各自同范围目标评价。' : carbon.budget.carbonScope === 'partial' ? '碳侧仅分析已覆盖的预算来源。' : !carbonCoverage(carbon).matched ? '年度碳预算覆盖范围待确认，当前仅分析覆盖来源的变化。' : carbonCoverage(carbon).referenceAnalysis ? '碳预算按同范围目标作参考分析。' : carbon.budget.gap === null ? '碳侧仅分析已覆盖来源。' : '两侧分别按各自同范围目标评价。');
  return '两侧按同一年度和组织分别核对。现有快照未提供共同生产计划与排放活动的完整映射，不能据此认定能碳变化的因果关系。'
    + (!carbon.annual ? '碳排放覆盖估算与预算边界尚未确认，不判断整体预算是否充足，也不认定正式碳预算超额。' : '综合措施收益仍需核实共同活动数据及适用因子。');
}

export const carbonScenarioLimitation = (kind: 'production' | 'savings') => kind === 'production'
  ? '缺少与本次生产计划同口径且已确认的能源排放强度，暂不能计算碳侧情景；不能用用能变化比例代替排放预测。'
  : '当前措施仅提供综合节能量，尚未关联能源品种、活动量及适用排放因子，暂不能核算减排影响；不按综合能耗比例推算全部排放。';
