import type { CostDiagnosis, CostProduction, CostReading } from './costAiContract.ts';

export type CostRow = CostDiagnosis['rows'][number];
export interface CostOpportunity {
  energy: string;
  title: string;
  priority: '优先评估' | '条件性机会';
  direction: string;
  evidence: string;
  measure: string;
  requirements: string;
  verification: string;
  constraint: string;
  action: string;
  change: number | null;
  benefit: null;
  status: '潜在优化方向' | '待验证方向';
}

export const costAmount = (value: number | null, signed = false) => value === null ? '—' : value.toLocaleString('zh-CN', {
  minimumFractionDigits: 2, maximumFractionDigits: 2, signDisplay: signed ? 'exceptZero' : 'auto',
});
const money = (value: number, signed = false) => `${costAmount(value, signed)} 万元`;
const material = (value: number) => Math.abs(value) >= 0.005;

export function costProductionLink(production: CostProduction | undefined, current: CostReading, previous: CostReading | null, previousAverage: number | null) {
  if (!production || current.quantity === null || previous?.quantity == null || previousAverage === null
    || production.current <= 0 || production.previous <= 0) return null;
  const previousIntensity = previous.quantity / production.previous;
  const currentIntensity = current.quantity / production.current;
  return {
    previousIntensity, currentIntensity,
    scale: (production.current - production.previous) * previousIntensity * previousAverage / 10_000,
    intensity: production.current * (currentIntensity - previousIntensity) * previousAverage / 10_000,
  };
}

export function costPeriodState(diagnosis: CostDiagnosis) {
  const context = diagnosis.analysisContext;
  const future = context?.currentStatus === 'future' || diagnosis.dataState.includes('本期尚未开始');
  const open = context?.currentStatus === 'open' || /本期尚未结束|本期尚未结算/.test(diagnosis.dataState);
  const baselineIncomplete = context?.baselineStatus === 'future' || context?.baselineStatus === 'open'
    || /基期尚未开始|基期尚未结束|基期尚未结算/.test(diagnosis.dataState);
  return { future, open, baselineIncomplete, provisional: future || open || baselineIncomplete };
}

export function costBusinessState(diagnosis: CostDiagnosis) {
  const state = costPeriodState(diagnosis);
  return ['数据审核状态待核实', state.future ? '本期尚未开始' : state.open ? '本期尚未结算' : '',
    state.baselineIncomplete ? '基期尚未完整结算' : ''].filter(Boolean).join(' · ');
}

// 解释已有分解结果，不重算用量、平均综合成本或生产因素。
export function costRowJudgement(row: CostRow, diagnosis: CostDiagnosis) {
  const state = costPeriodState(diagnosis);
  const prefix = state.provisional ? '以下为已录入记录的参照分析，不代表完整周期实绩。' : '';
  if (row.current.cost === null) return `${row.name}缺少本期费用，暂不能判断变化或优化空间。`;
  if (row.change === null) return `${row.name}已录入费用 ${money(row.current.cost)}，缺少可比基期，暂不能归因。`;
  const fact = `${row.name}费用${material(row.change) ? (row.change > 0 ? '增加 ' : '减少 ') + money(Math.abs(row.change)) : '基本持平'}。`;
  if (row.volumeEffect === null || row.averageEffect === null) {
    return prefix + fact + `用量或平均综合成本依据不完整，${money(row.unexplained ?? row.change, true)} 尚未解释，补齐两期同口径用量和账单后再判断。`;
  }
  const effect = row.productionEffect;
  let reason: string;
  if (effect && effect.scale > 0.005 && effect.intensity <= 0.005 && row.volumeEffect > 0.005) {
    reason = '用量增加与生产规模扩大相符，单位产量用量未上升，暂不能据此认定能源浪费。';
  } else if (effect && effect.intensity > 0.005) {
    reason = '单位产量用量上升，值得核实产品结构、工况与利用效率，尚不能认定存在可实现的节省。';
  } else if (effect && effect.intensity < -0.005) {
    reason = '单位产量用量下降，对费用形成抵减；持续性仍需相近工况验证。';
  } else if (effect) {
    reason = '生产因素的参照影响较小，继续核实运行条件与计费构成。';
  } else {
    reason = '缺少同口径生产参照，尚不能判断用量变化是否与生产经营变化相匹配。';
  }
  const driver = Math.abs(row.volumeEffect) >= Math.abs(row.averageEffect) ? '用量变化' : '平均综合成本变化';
  const averageNote = material(row.averageEffect) ? '平均综合成本变化需按账单核实，不能直接归为合同价格变化。' : '';
  const control = row.name === '电力' && effect
    ? '可结合分时电量、需量及生产安排评估计费优化条件。'
    : effect && effect.intensity > 0.005 ? '先验证可调整因素，再评估优化措施。' : '';
  return prefix + fact + `主要参照影响来自${driver}。` + reason + averageNote + control;
}

export function costOpportunities(diagnosis: CostDiagnosis): CostOpportunity[] {
  if (!diagnosis.baseline) return [];
  const { future, provisional } = costPeriodState(diagnosis);
  const status = future ? '待验证方向' : '潜在优化方向';
  const periodConstraint = future ? '本期尚未开始。期间结束后，需用完整实绩复核该方向。'
    : provisional ? '期间尚未完整结算，当前仅作阶段性分析。' : '';
  const opportunities: CostOpportunity[] = [];
  for (const row of diagnosis.rows) {
    const effect = row.productionEffect;
    if (row.current.cost === null || row.current.cost <= 0 || row.averageEffect === null) continue;
    const constraint = '按企业范围评估；需确认生产、供能及安全约束，不能直接归属到设备或用能单元。'
      + (diagnosis.allocationImpact.some((item) => item.includes(row.name)) ? '该能源的部分单元归集关系待核实，单元分摊及收益测算暂缓。' : '')
      + periodConstraint;
    if (effect && effect.intensity > 0.005 && ['原煤', '天然气', '电力'].includes(row.name)) {
      const fuel = row.name === '原煤';
      const electricity = row.name === '电力';
      opportunities.push({
        energy: row.name, title: fuel ? '原煤利用效率优化' : electricity ? '单位产量用电优化' : '天然气利用效率优化',
        priority: '优先评估', direction: fuel ? '燃料效率' : electricity ? '用电效率' : '用气效率',
        evidence: `${future ? '按已录入记录比较，' : ''}单位产量${fuel ? '用煤量' : electricity ? '用电量' : '用气量'}上升，按基期平均综合成本折算影响 ${money(effect.intensity, true)}；需核实产品结构和工况，确认可控因素。`,
        measure: fuel ? '核查煤质、热值及水分变化，结合供热负荷评估燃烧效率与运行参数优化条件。'
          : electricity ? '定位可比工况下单位产量电耗偏高的时段，评估待机控制、设备负载与可调整负荷。'
            : '先确认实际用气环节；用于供汽时，结合产汽量和压力评估锅炉负荷组合，其他工艺按对应产出和运行约束评估。',
        requirements: fuel ? '煤质、热值及供热运行数据' : electricity ? '分时电量、设备负载及生产班次' : '用气环节、分表、对应产出及运行负荷',
        verification: fuel ? '以相近供热负荷下的有效供能、燃料消耗和费用验证，不将热值差异当成效率损失。'
          : electricity ? '对比相近产量和工况的电耗，明确可调整负荷与持续时间，再按适用电价测算。'
            : '比较同一用气环节、相近产出与负荷的单位产出气耗，确认可调整工况后再测算费用。',
        constraint, action: fuel ? '评估燃料优化机会' : electricity ? '评估用电优化空间' : '评估用气优化空间',
        change: row.change, benefit: null, status,
      });
    }
    if (row.name === '电力') {
      opportunities.push({
        energy: row.name, title: '电力计费策略优化', priority: '条件性机会', direction: '计费优化',
        evidence: (future ? '按已录入记录比较，' : '') + (effect && effect.scale > 0.005 && effect.intensity <= 0.005 && (row.volumeEffect ?? 0) > 0.005
          ? '电力用量增长与生产规模扩大相符，暂未发现单位产量电耗上升的证据，可从计费机制探索降本机会。'
          : '费用与用量可比较，可进一步核实分时结构和需量管理是否具备调整条件，尚未确认计费优化空间。'),
        measure: '结合生产班次、分时电价及最大需量，评估可转移负荷的峰谷调度与需量管理策略。',
        requirements: '分时电量、需量、电费账单及适用计价规则',
        verification: '核实可调整负荷、适用计费规则和生产约束；只有可比基线与调整参数齐备后才测算收益。',
        constraint, action: '评估电费优化策略', change: row.change, benefit: null, status,
      });
    }
  }
  // 优先级来自单位产量用量的可核查线索，条件性机会随后；不按增支额排序。
  return opportunities.sort((left, right) => Number(left.priority === '条件性机会') - Number(right.priority === '条件性机会'));
}

export function costCauseCheck(diagnosis: CostDiagnosis) {
  if (costPeriodState(diagnosis).provisional) return '先核对期间与费用结算状态。';
  const row = diagnosis.rows.find(item => item.change !== null && item.change !== 0);
  if (!row || row.volumeEffect === null || row.averageEffect === null || Math.abs(row.unexplained ?? 0) > 0.005)
    return '先核对同一范围的两期费用、用量及结算记录。';
  return Math.abs(row.volumeEffect) >= Math.abs(row.averageEffect)
    ? '先核实' + row.name + '用量变化是否与生产需求、运行时长相符。'
    : '先核对' + row.name + '两期账单分项和费用归集口径，查明平均综合成本变化的来源。';
}

export function costContribution(diagnosis: CostDiagnosis) {
  const increases = diagnosis.rows.flatMap((row) => row.change !== null && row.change > 0 ? [{ name: row.name, value: row.change }] : []);
  const decreases = diagnosis.rows.flatMap((row) => row.change !== null && row.change < 0 ? [{ name: row.name, value: -row.change }] : []);
  const increase = increases.reduce((sum, row) => sum + row.value, 0);
  const decrease = decreases.reduce((sum, row) => sum + row.value, 0);
  return { increases, decreases, increase, decrease, net: increase - decrease };
}

export function costOverallJudgement(diagnosis: CostDiagnosis, opportunities = costOpportunities(diagnosis)) {
  const state = costPeriodState(diagnosis);
  const { attribution, change } = diagnosis;
  const complete = diagnosis.rows.length > 0 && attribution.comparable === diagnosis.rows.length;
  let title: string;
  if (state.future) title = '本期尚未开始，已录入费用仅供核对';
  else if (diagnosis.currentTotal === null) title = '先补齐费用记录，再判断成本变化';
  else if (!diagnosis.baseline) title = '年度费用已汇总，变动原因需补齐可比期间';
  else if (!complete) title = '费用仅部分可比，暂不判断整体驱动因素';
  else if (!attribution.decomposed) title = '费用变化可见，驱动因素仍需补齐用量依据';
  else if (Math.abs(attribution.residual) > Math.max(Math.abs(attribution.volume), Math.abs(attribution.average))) title = '部分费用变化尚未解释，需补齐费用与用量依据';
  else if (change !== null && !material(change)) title = '本期费用基本持平，仍需分别关注增支与减支';
  else {
    const linked = diagnosis.rows.filter((row) => row.averageEffect !== null);
    const scale = linked.reduce((sum, row) => sum + (row.productionEffect?.scale ?? 0), 0);
    const intensity = linked.reduce((sum, row) => sum + (row.productionEffect?.intensity ?? 0), 0);
    const productionDriven = linked.every((row) => row.productionEffect) && scale > 0.005 && Math.abs(scale) >= Math.abs(intensity);
    const driver = Math.abs(attribution.volume) >= Math.abs(attribution.average)
      ? productionDriven && attribution.volume > 0 ? '生产及用量变化' : '用量变化' : '平均综合成本变化';
    title = `${attribution.decomposed < diagnosis.rows.length ? '可分解费用' : `${state.provisional ? '已录入' : '本期'}成本`}${change !== null && change < 0 ? '下降' : change !== null && change > 0 ? '增长' : '变化'}主要受${driver}影响`;
    const first = opportunities.find((item) => item.priority === '优先评估');
    if (first) title += `，优先关注${first.title.replace(/优化$/, '')}`;
  }
  const summary = attribution.decomposed > 0
    ? `${attribution.decomposed < diagnosis.rows.length ? '可分解品种中，' : ''}用量变化影响 ${money(attribution.volume, true)}，平均综合成本变化影响 ${money(attribution.average, true)}。`
    : '';
  const warning = [state.future ? '本期尚未开始，已录入记录不能作为本期实绩。' : state.provisional ? '期间尚未完整结算，以上不是完整周期实绩。' : '',
    !complete && diagnosis.baseline ? '费用覆盖不完整，不能据此判断整体成本驱动。' : '',
    material(attribution.residual) ? `尚未解释金额 ${money(attribution.residual, true)}，受影响部分暂不作完整归因。` : ''].filter(Boolean).join('');
  return { title, summary, warning };
}

export function costStrategyQuestion(opportunity: CostOpportunity, diagnosis: CostDiagnosis, period: string, scope: string) {
  const comparison = diagnosis.baseline ? `与${diagnosis.baseline}比较` : '暂无可比基期';
  return `基于${scope}（企业费用）${period}${opportunity.energy}的记录（${comparison}），请针对「${opportunity.title}」说明先查什么、满足哪些条件后可以试行，以及如何验证节费效果？`;
}
