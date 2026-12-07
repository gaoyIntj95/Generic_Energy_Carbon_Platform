import type { CostDiagnosis, CostMeasure } from './costAiContract.ts';
import { costAmount, costCauseCheck, costContribution, costPeriodState, costProductionLink, type CostRow } from './costOptimization.ts';

export const costReportChapters = ['business', 'drivers', 'potential', 'strategy'] as const;
export const costReportIntensityThreshold = 1;
export type CostReportNarrative = Record<typeof costReportChapters[number], string[]>;
export const costNumber = (value: number | null, digits = 4) => value === null ? '—'
  : value.toLocaleString('zh-CN', { maximumFractionDigits: digits });
export const costMoney = (value: number, signed = false) => costAmount(value, signed) + ' 万元';
const rate = (current: number, previous: number) => previous > 0 ? (current / previous - 1) * 100 : null;
const ratioText = (value: number) => costNumber(value, 2) + '%';
const material = (value: number | null) => value !== null && Math.abs(value) >= 0.005;

function productionAnalysis(diagnosis: CostDiagnosis) {
  const basis = diagnosis.reportEvidence?.production;
  const production = basis?.output ?? diagnosis.production;
  const comparable = !!production && !!basis?.comparable && !costPeriodState(diagnosis).provisional && !!diagnosis.baseline;
  const { previousTotal, currentTotal, change } = diagnosis;
  const volume = comparable && production && previousTotal !== null && currentTotal !== null && change !== null ? {
    previous: previousTotal * 10_000 / production.previous,
    current: currentTotal * 10_000 / production.current,
    scale: (production.current - production.previous) * previousTotal / production.previous,
    intensity: currentTotal - production.current * previousTotal / production.previous,
  } : null;
  return { production, comparable, volume,
    rate: comparable && production ? rate(production.current, production.previous) : null,
    unitRate: volume ? rate(volume.current, volume.previous) : null,
    basis: basis?.basis ?? '旧分析记录缺少企业产量统计范围和产品结构的可比性依据。' };
}

function energyFindings(diagnosis: CostDiagnosis, production: ReturnType<typeof productionAnalysis>) {
  return diagnosis.rows.map((row) => {
    const effect = production.comparable && row.volumeEffect !== null
      ? costProductionLink(production.production, row.current, row.previous, row.previousAverage) : null;
    const intensityRate = effect ? rate(effect.currentIntensity, effect.previousIntensity) : null;
    const intensityUp = intensityRate !== null && intensityRate >= costReportIntensityThreshold;
    const quantityRate = row.previous?.quantity != null && row.current.quantity !== null ? rate(row.current.quantity, row.previous.quantity) : null;
    const averageRate = row.previousAverage !== null && row.currentAverage !== null ? rate(row.currentAverage, row.previousAverage) : null;
    return { row, effect, intensityRate, intensityUp, quantityRate, averageRate };
  }).sort((a, b) => Math.max(Math.abs(b.row.change ?? 0), Math.abs(b.row.volumeEffect ?? 0), Math.abs(b.row.averageEffect ?? 0))
    - Math.max(Math.abs(a.row.change ?? 0), Math.abs(a.row.volumeEffect ?? 0), Math.abs(a.row.averageEffect ?? 0)));
}

type EnergyFinding = ReturnType<typeof energyFindings>[number];
type Strategy = { energy: string; title: string; priority: '优先核查' | '条件评估'; reason: string;
  mechanism: string; constraint: string; role: string; outcome: string };
type Sensitivity = { energy: string; kind: 'intensity' | 'electricity'; basis: string; unit: string; unitCost: number | null;
  cases: { label: string; quantity: number | null; amount: number | null; target?: number }[] };

function sensitivities(diagnosis: CostDiagnosis, findings: EnergyFinding[], production: ReturnType<typeof productionAnalysis>): Sensitivity[] {
  if (costPeriodState(diagnosis).provisional) return [];
  return findings.flatMap(({ row, effect, intensityUp }): Sensitivity[] => {
    const { name: energy, unit } = row;
    const terms = diagnosis.reportEvidence?.energyCosts?.[energy];
    const result: Sensitivity[] = [];
    if (intensityUp && effect && production.production && row.current.quantity !== null) {
      const unitCost = terms?.avoidableUnitCost ?? row.currentAverage;
      const output = production.production.current;
      const levels = [1, 3, 5].map((percent) => ({ label: '单耗下降 ' + percent + '%', target: effect.currentIntensity * (1 - percent / 100) }));
      levels.push({ label: '恢复基期可比单耗', target: effect.previousIntensity });
      result.push({ energy, unit, kind: 'intensity', unitCost,
        basis: terms?.avoidableUnitCost !== undefined ? '按台账所附可避免单位成本估算。'
          : unitCost === null ? '当前只有实物量测算依据。' : '以本期平均综合成本折算参考金额，固定费和最低采购承诺可能限制现金节省。',
        cases: levels.map(({ label, target }) => {
          const quantity = output * (effect.currentIntensity - target);
          return { label, target, quantity, amount: unitCost === null ? null : quantity * unitCost / 10_000 };
        }) });
    }
    if (energy === '电力' && row.current.quantity !== null && row.current.quantity > 0) {
      const quantity = row.current.quantity;
      const unitCost = terms?.variableElectricityUnitCost ?? row.currentAverage;
      const cases: Sensitivity['cases'] = unitCost !== null && unitCost > 0
        ? [1, 3, 5].map((percent) => ({ label: (terms?.variableElectricityUnitCost === undefined ? '平均综合用电成本' : '单位可变电费')
          + '下降 ' + percent + '%', amount: quantity * unitCost * percent / 100 / 10_000, quantity: null, target: unitCost * (1 - percent / 100) }))
        : [];
      const shift = terms?.peakShift;
      const demand = terms?.demand;
      const capacity = terms?.capacity;
      const shiftFits = shift && shift.quantity <= quantity && shift.fromRate > shift.toRate;
      if (shiftFits) cases.push({ label: '分时转移 ' + costNumber(shift.quantity) + ' ' + unit + '，适用价差 '
        + costNumber(shift.fromRate - shift.toRate) + ' 元/' + unit, quantity: null, amount: shift.quantity * (shift.fromRate - shift.toRate) / 10_000 });
      if (demand) cases.push({ label: '计费需量减少 ' + costNumber(demand.reduction) + ' ' + demand.unit + '，费率 '
        + costNumber(demand.rate) + ' 元/' + demand.unit, quantity: null, amount: demand.reduction * demand.rate / 10_000 });
      if (capacity) cases.push({ label: '计费容量减少 ' + costNumber(capacity.reduction) + ' kVA，费率 '
        + costNumber(capacity.rate) + ' 元/kVA', quantity: null, amount: capacity.reduction * capacity.rate / 10_000 });
      if (cases.length) result.push({ energy, unit, kind: 'electricity', unitCost,
        basis: (terms?.variableElectricityUnitCost === undefined ? '按本期电量和平均综合用电成本作敏感性试算。'
          : '保持本期电量，按适用可变电费作敏感性试算。')
          + (shiftFits || demand || capacity ? '分时、需量及容量按已提供的适用参数逐项试算，各情景独立，避免叠加同一计费影响。'
            : '分时、需量和容量收益需要相应负荷数据、合同与计费规则才能确认。'), cases });
    }
    return result;
  });
}

function selectStrategies(diagnosis: CostDiagnosis, findings: EnergyFinding[]): Strategy[] {
  if (costPeriodState(diagnosis).provisional) return [];
  return findings.flatMap(({ row, effect, intensityUp }): Strategy[] => {
    const energy = row.name;
    const fuel = energy === '原煤';
    if (intensityUp) return [{ energy, title: fuel ? '核查煤质与燃料利用' : '核查单位产量' + energy + '用量',
      priority: '优先核查', reason: '单位产量用量上升。' + (row.averageEffect !== null && row.averageEffect < 0
        ? '平均综合成本下降并抵减部分费用压力，先查明单耗变化再评估计费专项。' : '优先验证剔除生产规模后仍出现的用量压力。'),
      mechanism: fuel ? '按有效供能量核对煤耗及煤质，验证燃料品质、配煤和运行条件对用量的影响。'
        : '按相近产品结构、负荷及工况建立单耗基线，定位可调整的运行时段或用能环节。',
      constraint: fuel ? '需要低位发热量、煤质化验和供热或发电产出。试验需满足供能、工艺和环保约束。'
        : '需要分表、生产和运行记录。试行需满足产量、质量及供能约束。',
      role: '能源管理与生产', outcome: '确认可调整用量和试验范围' }];
    if (energy === '电力' && (material(row.change) || material(row.averageEffect)) && row.currentAverage !== null) {
      return [{ energy, title: '核查电费结构与计费条件', priority: '条件评估',
        reason: effect && effect.currentIntensity < effect.previousIntensity
          ? '单位产量用电量下降，优先核对电费构成及生产扩张影响，节电目标待可比工况验证。'
          : '已有费用变化和电量依据，可将账单拆项后核对可变电费和固定费用。',
        mechanism: '按分时电量、基本电费和需量拆账，确认是否有可转移负荷或可调整的计费参数。',
        constraint: '核对负荷曲线、合同和实际计费方式。调整方案需满足排产、电力保障和供电合同。',
        role: '能源管理与财务', outcome: '形成电费拆项和适用计费试算' }];
    }
    if (row.averageEffect !== null && row.averageEffect >= 0.005 && Math.abs(row.averageEffect) >= Math.abs(row.volumeEffect ?? 0)) {
      return [{ energy, title: '核查' + energy + '采购与结算', priority: '优先核查',
        reason: '增支主要落在平均综合成本，按账单拆项能先查清价格、品质、结算和费用归集的影响。',
        mechanism: '匹配采购批次、结算价、品质和交付条件，核对可协商费用与长期承诺。',
        constraint: '确认合同、账单口径和适用价格。采购调整需保留供货连续性与品质要求。',
        role: '采购与财务', outcome: '确认费用变化的结算来源与可调整条款' }];
    }
    if (row.volumeEffect !== null && row.volumeEffect >= 0.005 && !effect && Math.abs(row.volumeEffect) >= Math.abs(row.averageEffect ?? 0)) {
      return [{ energy, title: '核查' + energy + '用量与生产匹配', priority: '优先核查',
        reason: '用量变化形成增支，现有生产口径无法区分规模变化和单位产量用量变化。',
        mechanism: '按产品、工序和供能边界核对同周期产量及用量，验证运行与生产需求能否更好匹配。',
        constraint: '先核对产品结构和能源分摊。确认可比运行基线后再安排调整。',
        role: '生产与能源管理', outcome: '建立按产品或工序可核对的用量基线' }];
    }
    return [];
  }).sort((a, b) => Number(a.priority === '条件评估') - Number(b.priority === '条件评估')).slice(0, 4);
}

function measuresFor(diagnosis: CostDiagnosis) {
  const measures = new Map<string, CostMeasure>();
  const priority = { technical: 0, estimated: 1, realized: 2 };
  for (const measure of diagnosis.reportEvidence?.measures ?? []) {
    if (measure.period !== diagnosis.analysisContext?.period || !diagnosis.rows.some(({ name }) => name === measure.energy)) continue;
    if (measure.stage === 'realized' && costPeriodState(diagnosis).provisional) continue;
    const previous = measures.get(measure.id);
    if (!previous || priority[measure.stage] > priority[previous.stage]) measures.set(measure.id, measure);
  }
  return [...measures.values()].map((measure) => ({ ...measure,
    net: measure.stage !== 'technical' && measure.gross !== undefined && measure.implementationCost !== undefined
      ? measure.gross - measure.implementationCost : null,
    payback: measure.stage !== 'technical' && measure.investment !== undefined && measure.annualNet !== undefined && measure.annualNet > 0
      ? measure.investment / measure.annualNet : null }));
}

function energyAnalysis({ row, effect, intensityRate, averageRate }: EnergyFinding) {
  const base = row.change === null ? row.name + '缺少可比费用，费用方向暂无法判断。'
    : row.name + '费用变化 ' + costMoney(row.change, true) + '。';
  if (row.volumeEffect === null || row.averageEffect === null) return base + '两期用量或计费依据不足，需将账单和消费记录匹配到同一期间后再定位驱动因素。';
  const volumeDominant = Math.abs(row.volumeEffect) >= Math.abs(row.averageEffect);
  const leading = volumeDominant ? '用量变化' : '平均综合成本变化';
  const other = volumeDominant ? '平均综合成本变化' : '用量变化';
  const primary = volumeDominant ? row.volumeEffect : row.averageEffect;
  const secondary = volumeDominant ? row.averageEffect : row.volumeEffect;
  const relationship = material(primary) ? leading + '是较大的影响项（' + costMoney(primary, true) + '）'
    + (primary * secondary < 0 ? '，' + other + (secondary > 0 ? '增加费用 ' : '减少费用 ') + costMoney(Math.abs(secondary)) + (primary < 0 ? '，部分抵消减支。' : '，部分抵消增支。') : '。') : '两项分解的金额均较小。';
  const production = effect && intensityRate !== null ? '按生产规模测算的费用影响为 ' + costMoney(effect.scale, true)
    + '，单位产量用量' + (intensityRate < 0 ? '下降 ' : '变化 ') + ratioText(Math.abs(intensityRate)) + '。'
    : '企业产量口径暂不足以识别规模因素和单位产量用量各自的影响。';
  const average = averageRate === null ? '' : '平均综合成本' + (averageRate < 0 ? '下降 ' : '变化 ') + ratioText(Math.abs(averageRate)) + '。';
  const verify = row.name === '原煤'
    ? '结合煤质、低位发热量、有效供能产出和自备发电或供热归集，才能定位消耗变化；采购影响需按到厂成本和结算项核对。'
    : row.name === '电力' ? effect && effect.currentIntensity < effect.previousIntensity
      ? '单位产量用电量下降时，应优先核对规模扩张与电费构成，节电目标需结合可比工况和可调负荷另行验证。'
      : '分时电量、负荷曲线、最大需量和基本电费决定计费能否调整。'
      : '实物量要结合产品结构、工况和能源品质核对，费用因素按账单分项追查。';
  return base + relationship + production + average + verify;
}

const focusThreshold = (row: CostRow) => material(row.change) || material(row.volumeEffect) || material(row.averageEffect);

export function buildCostReportAnalysis(diagnosis: CostDiagnosis) {
  const state = costPeriodState(diagnosis);
  const production = productionAnalysis(diagnosis);
  const findings = energyFindings(diagnosis, production);
  const focus = findings.filter(({ row, intensityUp }) => intensityUp || focusThreshold(row)).slice(0, 3);
  const energy = focus.map((finding) => ({ ...finding, narrative: energyAnalysis(finding) }));
  const contribution = costContribution(diagnosis);
  const scenarios = sensitivities(diagnosis, findings, production);
  const strategies = selectStrategies(diagnosis, findings);
  const measures = measuresFor(diagnosis);
  const { change } = diagnosis;
  const { volume, unitRate } = production;
  const stable = volume && (unitRate === null ? volume.current === 0 : Math.abs(unitRate) < costReportIntensityThreshold);
  let title = '当前费用范围不足以判断整体经营变化';
  if (state.future) title = '本期尚未开始，已录入记录仅供核对';
  else if (state.provisional) title = '两期尚未完整结算，先核对已录入费用';
  else if (!diagnosis.baseline) title = '当前为年度费用汇总';
  else if (change !== null && volume) {
    title = volume.intensity > 0 && !stable ? '单位产量用能成本上升，优先核查成本压力'
      : change >= 0.005 && volume.scale > 0 && stable ? '费用上升主要与生产规模扩大有关'
        : volume.intensity < 0 && !stable ? '单位产量用能成本下降，抵减部分费用压力' : '单位产量用能成本基本稳定';
  } else if (change !== null) title = '费用变化可见，单位产量成本需核实口径';
  const operating = volume
    ? '用能费用净变化为 ' + costMoney(change!, true) + '。按基期单位产量成本估算，产量变化对应费用变化 ' + costMoney(volume.scale, true)
      + '。其余 ' + costMoney(volume.intensity, true) + ' 对应单位产量成本变化。'
      + (stable ? '单位产量成本基本稳定，管理重点可放在变化较大的能源及费用项目。'
        : volume.intensity > 0 ? '再核对每单位产量的用能和账单费用，判断能否调整用量或计费方式。'
          : '单位产量费用下降抵减了部分支出。核对各能源的用量和费用明细，判断下降能否持续。')
    : state.provisional ? '当前比较涉及未完整结算的期间，录入记录用于核对台账。结算和产量口径确认后，再判断经营成本与生产规模的关系。'
      : (change === null ? (diagnosis.baseline ? '两期能源费用只有部分可比，经营分析以可比品种为限。' : '本期只有费用汇总，缺少可比基期。')
        : '本期费用净变化为 ' + costMoney(change, true) + '。已知费用变化可用于识别增减支来源。')
        + '产品构成或产量范围待核实，暂不能定量判断生产规模及单位产量成本的影响。';
  const dominant = energy[0]?.row;
  const business = [operating, ...(dominant && dominant.change !== null
    ? ['分能源观察，' + dominant.name + '是应优先核对的费用项目，变化 ' + costMoney(dominant.change, true)
      + '。' + (contribution.decrease > 0 && contribution.increase > 0 ? '正向增支与减支同时存在，净额会掩盖部分品种的变动。' : '结合费用结构和各品种实物量定位主要变化。')] : [])];
  const linked = findings.filter(({ effect }) => effect);
  const split = linked.length ? linked.reduce((sum, { effect }) => ({ scale: sum.scale + effect!.scale, intensity: sum.intensity + effect!.intensity }),
    { scale: 0, intensity: 0 }) : null;
  const picked = strategies.find((item) => item.priority === '优先核查') ?? strategies[0];
  const residual = diagnosis.rows.some(({ unexplained }) => material(unexplained));
  const drivers = [diagnosis.attribution.decomposed
    ? '先以能源品种分解用量与平均综合成本，再汇总金额。' + (split
      ? '有生产依据的品种可继续把用量影响拆为规模和单耗贡献，两项合计回到原用量影响。'
      : '产量口径待核实，用量影响仍保留为整体。')
      + '账单核对可定位价格、费用归集和固定费用的影响。' + (residual ? '部分品种有未解释金额，需对齐用量和结算期。' : '')
    : '现有费用和用量尚不能完成两因素分解。应先核对计量范围、费用结算期和内部转换归集。',
    state.provisional ? '现阶段优先核对预录入、实际和未结算记录，结算后再给可控性排序。'
      : picked ? costCauseCheck(diagnosis) + '评估优化机会时，' + picked.title + '。' + picked.reason + '可控比例须用业务和账单证据确认。'
        : '当前应先厘清生产经营需求和费用归集边界，可控比例仍待验证。'];
  const potential = [
    scenarios.length ? (scenarios.some(({ kind }) => kind === 'intensity')
      ? '单耗情景以本期产量和实物用量为基线，历史可比水平用于判断恢复空间。固定费用、采购承诺及生产约束会影响实际可避免金额。'
      : '现有数据支持按本期用电量试算费用变化。金额反映单位费用对总电费的敏感程度，需要实际账单和可调负荷才能验证计费收益。')
      : '现阶段缺少适用的基线或计费参数，先核对结算状态、生产边界和与账单同口径的用量。',
    measures.length ? '台账措施按验证阶段逐项展示。若措施作用于同一计量范围或共享基线，先核验相互影响，再计算组合收益。'
      : '现有台账没有可引用的已验证措施。技术验证优先对准可核查的用量或计费因素，确认实施成本和经营约束后再形成预计净收益。'];
  const strategy = [picked ? '先评估「' + picked.title + '」。' + picked.reason
    + (strategies.length > 1 ? '核对其余方向的计量依据和生产影响后，再比较各项措施。' : '确认实施条件后，再决定是否试行。')
    : '当前优先建立可比较的生产和费用基线。待用量或计费因素定位后，按技术条件、经济影响和生产约束形成候选策略。',
  ...(measures.some(({ net }) => net !== null) ? ['措施比选以同一周期的净收益为依据，同时核对实施成本、生产约束及兑现周期。'] : [])];
  return { state, production, contribution, energy, linked, split, scenarios, strategies, measures, title, unitRate,
    summary: diagnosis.currentTotal === null ? '当前缺少已记录费用。' : '本期成本 ' + costMoney(diagnosis.currentTotal)
      + (change === null ? '。' : '，较可比基期' + (change < 0 ? '减少 ' : change > 0 ? '增加 ' : '持平') + (change ? costMoney(Math.abs(change)) : '') + '。')
      + (change !== null && !state.provisional && diagnosis.attribution.decomposed === diagnosis.rows.length && Math.abs(diagnosis.attribution.volume) > Math.abs(diagnosis.attribution.average) ? '主要受用量变化影响。' : '')
      + (dominant?.change ? dominant.name + '费用变化 ' + costMoney(dominant.change, true) + '。' : ''),
    operatingSummary: volume ? '生产规模影响 ' + costMoney(volume.scale, true) + '，单位产量成本影响 ' + costMoney(volume.intensity, true) + '。' : production.basis,
    causeCheck: costCauseCheck(diagnosis),
    managementSummary: costCauseCheck(diagnosis) + (picked ? '评估优化机会时，' + picked.title + '，验证可调整条件。' : ''),
    narrative: { business, drivers, potential, strategy } satisfies CostReportNarrative };
}

export type CostReportAnalysis = ReturnType<typeof buildCostReportAnalysis>;
export type CostFullReport = { analysis: CostReportAnalysis; narrative: CostReportNarrative; mode: 'deepseek' | 'partial' | 'local' | 'fallback'; chapters?: Partial<Record<keyof CostReportNarrative, { source: 'model' | 'rule'; repaired: boolean; errors: string[] }>> };
