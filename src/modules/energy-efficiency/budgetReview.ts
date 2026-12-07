import { evaluateCarbonBudgetRate } from './budgetAnalysis';
import { budgetAmount, budgetPercent, budgetSigned, budgetTargetReviewRate, type BudgetDiagnosis, type BudgetInput, type BudgetScenario, type BudgetScenarioContext } from './budgetAnalysis.ts';

export function budgetQuestionPrefix(diagnosis: BudgetDiagnosis) {
  return `${diagnosis.year}年度，${diagnosis.scope}，${diagnosis.cutoff}，${diagnosis.kind === 'carbon' ? '碳排放' : '能源'}预算：`;
}

export function budgetDeviationReview(diagnosis: BudgetDiagnosis, review: ReturnType<typeof reviewAnnualBudget>) {
  const { budget, production } = diagnosis;
  const carbon = diagnosis.kind === 'carbon';
  const amount = (value: number) => budgetAmount(value) + ' ' + budget.unit;
  const remainingMonths = review.months.map(item => item.month);
  const period = remainingMonths.length === 1 ? remainingMonths[0] + '月'
    : remainingMonths.length > 1 ? remainingMonths[0] + '—' + remainingMonths.at(-1) + '月' : '剩余月份';
  const findings = [
    {
      title: '生产规模',
      detail: production
        ? '与上年同期相比，产量变化对用能的影响为 ' + budgetSigned(production.scaleEffect) + ' ' + budget.unit + '。需核对预算编制采用的同期计划产量，才能判断是否低于计划。'
        : '缺少按相同月份、单位和产品范围核对的产量与用能数据，暂无法判断产量变化的影响。',
    },
    {
      title: carbon ? '能源与排放强度' : '能源效率',
      detail: production
        ? '与上年同期相比，单位产量用能变化的影响为 ' + budgetSigned(production.intensityEffect) + ' ' + budget.unit + '。核实节能成果还需措施基线及实施后记录。'
        : carbon ? '判断强度变化需同范围的产量、能源活动量和排放因子。'
          : '缺少同范围的用能和产量对照，暂无法判断单位产量用能变化。',
    },
    {
      title: '预算编制',
      detail: '请补充预算编制采用的计划产量、强度和统计范围，核对目标与当前经营计划的差异。',
    },
    {
      title: '数据完整性',
      detail: diagnosis.carbonMonthly ? '当前结果按已覆盖排放来源估算。请核对未纳入的来源和目标覆盖范围。'
        : carbon && !diagnosis.annual ? '请补齐同一组织边界的核算结果或活动数据及因子。'
          : budget.firstMissingMonth !== null ? '从 ' + budget.firstMissingMonth + ' 月起有缺报。补齐用能记录后再判断全年偏差。'
            : budget.conditional ? '部分能源统计口径待核对。请核实能源品种、统计范围及折标系数。'
              : budget.used === null ? '当前累计数据不足，请核对是否已填报。'
                : (diagnosis.cutoff ? diagnosis.cutoff + '，' : '') + '累计数据已取得。对照预算底稿核对统计范围是否一致。',
    },
    ...(!budget.complete ? [{
      title: '剩余需求',
      detail: review.remaining === null ? '补齐预测依据及最新排产计划后，评估剩余月份需求。'
        : period + '预计需求为 ' + amount(review.remaining) + '。可补充最新计划或措施，评估年末差额变化。',
    }] : []),
  ];
  return { findings, period };
}

export function reviewAnnualBudget(diagnosis: BudgetDiagnosis, context: BudgetScenarioContext) {
  const { budget, production } = diagnosis;
  const carbon = diagnosis.kind === 'carbon';
  const resource = carbon ? '排放' : '用能';
  const amount = (value: number) => budgetAmount(value) + ' ' + budget.unit;
  const label = context.kind === 'baseline' ? '基准预测'
    : context.kind === 'production' ? '生产计划情景' : carbon ? '降碳措施情景' : '节能措施情景';
  const scenario = context.pending ? undefined : diagnosis.scenarios.find((item) => item.kind === context.kind);
  const pending = !budget.complete && context.kind !== 'baseline' && !scenario;
  const forecast = pending ? null : scenario?.yearEnd ?? (carbon && budget.actual.length === 12 && !budget.complete ? budget.yearEnd : budget.forecast);
  const months = pending ? [] : scenario?.months ?? budget.forecastMonths.map((value, index) => ({
    month: budget.actual.length + index + 1, forecast: value,
  }));
  const remaining = months.length ? months.reduce((sum, item) => sum + item.forecast, 0) : null;
  const cumulativeBudget = budget.cumulativeBudget;
  const periodVariance = budget.periodVariance;
  const periodExecutionRate = budget.periodExecutionRate;
  const validTarget = budget.target !== null && budget.target > 0 ? budget.target : null;
  const carbonBasis = carbon ? budget.carbonBasis ?? (budget.carbonScope === 'complete' || diagnosis.annual && !diagnosis.physical ? 'complete' : 'unknown') : undefined;
  const estimated = carbonBasis !== undefined && carbonBasis !== 'complete';
  const yearEnd = budget.complete ? budget.used : forecast;
  const compareCarbon = (value: number | null) => carbonBasis
    ? evaluateCarbonBudgetRate(value, budget.target, carbonBasis, budget.lowerBoundVerified) : undefined;
  const carbonRate = pending ? undefined : compareCarbon(yearEnd);
  const estimatedDifference = carbonRate?.lowerBoundOver ?? null;
  const rawGap = carbonRate ? carbonRate.gap : validTarget === null || yearEnd === null ? null : yearEnd - validTarget;
  const gap = rawGap !== null && Math.abs(rawGap) < 1e-8 ? 0 : rawGap;
  const actualOver = !estimated && validTarget !== null ? budget.actualOver ?? 0 : 0;
  const available = estimated || budget.complete || validTarget === null || budget.used === null || budget.firstMissingMonth !== null
    ? null : budget.available;
  const rate = carbonRate ? carbonRate.kind === 'official' ? carbonRate.rate : null : validTarget !== null && forecast !== null ? forecast / validTarget * 100 : null;
  const near = rate !== null && rate >= (diagnosis.warningThreshold ?? 0.95) * 100;
  const large = rate !== null && rate <= budgetTargetReviewRate && !near;
  const notice = carbon ? diagnosis.carbonMonthly
    ? [diagnosis.physical ? '各来源按已取得的活动及核算依据汇总。' : '当前结果按已覆盖来源估算。过程及逸散排放使用年度量分摊。', ...diagnosis.carbonMonthly.issues].join(' ')
    : !budget.complete ? diagnosis.summary : ''
    : [
      budget.conditional && diagnosis.concerns.find((item) => item.title === '折标与预算口径待核对')?.detail,
      budget.firstMissingMonth !== null && diagnosis.limitations.find((item) => item.startsWith(budget.firstMissingMonth + '月缺少')),
    ].filter(Boolean).join(' ');
  const periodNotice = budget.monthlyTargetState === 'incomplete' ? '月度预算配置不完整，暂不判断同期预算执行。'
    : budget.monthlyTargetState === 'inconsistent' ? '月度预算合计与年度目标不一致，暂不判断同期预算执行。'
    : budget.monthlyTargetState === 'missing' ? '未配置月度预算，无法判断同期执行情况。' : '';
  const conditional = budget.conditional ? '按当前折标口径，' : '';
  const title = budget.target === null ? '年度目标待配置，暂无法判断目标差额'
    : budget.target === 0 ? '先核实零目标含义，再判断年度预算'
      : actualOver > 0 ? '已记录实绩超过年度预算'
        : budget.complete ? estimated ? '全年覆盖来源估算已汇总，目标范围待核实'
          : budget.conditional ? '全年实绩已汇总，结论取决于统计口径' : '全年实绩已确认，可复核年度目标'
          : pending ? label + (budget.forecast === null ? '待补依据' : '待试算')
            : estimated && forecast !== null ? estimatedDifference !== null && estimatedDifference > 0
              ? '已覆盖来源预计排放超过年度目标，当前差额为下限' : '已生成全年排放估算，预算达成需核对覆盖范围'
            : gap === null ? '暂不具备全年目标研判条件'
              : gap > 0 ? label + '高于年度目标'
                : near ? label + '接近预算上限，关注后续经营变化'
                  : large ? '预计全年' + resource + '低于预算' + budgetPercent(100 - rate!) + '，建议复核年度预算目标'
                    : '当前预测下年度目标预计可达成';
  const summary = (actualOver > 0 ? conditional + '已记录实绩' + (budget.firstMissingMonth !== null ? '至少' : '') + '超过年度目标 ' + amount(actualOver) + '。' : '')
    + (pending ? budget.forecast === null ? '' : '请提交当前参数，查看全年预计和目标差额。'
      : budget.complete ? diagnosis.summary
        : forecast === null ? (estimated || !notice ? diagnosis.summary : '')
          : conditional + label + '全年' + resource + '约 ' + amount(forecast)
            + (estimatedDifference !== null ? '，仅已覆盖来源的估算已超过年度目标 ' + amount(estimatedDifference) + '，这是超额下限。'
                : gap === null ? '。' : gap === 0 ? '，与年度预算持平。'
              : '，' + (gap > 0 ? '预计超预算 ' : '预计预算余量 ') + amount(Math.abs(gap)) + '。'));
  const plannedOutput = scenario?.kind === 'production' ? scenario.months.reduce((sum, month) => sum + month.input, 0) : null;
  const intensityLimit = !budget.conditional && available !== null && plannedOutput && gap !== null && gap > 0
    ? available / plannedOutput : null;
  const decisionGap = estimatedDifference ?? gap;
  const recordedOver = actualOver;
  const decisionBalance = available;
  const limitBasis = estimated ? '按已覆盖来源估算，' : conditional;
  const alreadyOver = recordedOver > 0 && !budget.complete;
  const budgetDecision = estimated ? '当前试算用于定位需要复核的排放来源。目标范围和估算口径对齐前，暂不能确定正式预算差额或下达压减要求。'
    : alreadyOver
    ? limitBasis + '即使剩余月份' + resource + '降到零，全年仍至少超预算 ' + amount(recordedOver) + '。后续措施只能减少新增' + resource + '。'
    : !budget.complete && decisionGap !== null && remaining !== null
      ? decisionGap > 0
        ? limitBasis + '剩余期间相对本情景的预算压减需求为 ' + amount(decisionGap) + '。可实现的削减量取决于生产约束、措施基线和实施月份。'
        : decisionGap === 0
          ? limitBasis + '当前方案刚好用完预算。生产计划增加需求时，新增' + resource + '量需由同期间措施抵消。'
          : limitBasis + '预计还有 ' + amount(-decisionGap) + ' 的增量空间。计划变化和数据补录若使全年预计增加这么多，预算余量就会用尽。'
      : null;
  const scenarioDecision = scenario && !budget.complete
    ? (scenario.delta === 0 ? '当前情景与基准无差额。' : (scenario.reference ? '当前情景比原计划预测' : '当前情景比基准') + (scenario.delta < 0 ? '少' : '多') + amount(Math.abs(scenario.delta)) + '。')
      + (estimated ? '目标范围确认后再评估是否需要调整措施。'
        : alreadyOver && remaining !== null ? '可继续比较方案能减少多少后续' + resource + '，作为控制新增量的依据。'
        : decisionGap !== null && decisionGap > 0 ? '优先核对措施能否在年内兑现。' : '')
    : null;
  const nextDecision = pending
    ? budget.forecast === null ? '先补齐可比月度数据，再评估当前情景。' : '先用当前参数完成试算，再决定是否需要调整剩余月份计划。'
    : budget.complete ? '用全年实绩与预算编制时的产量、业务范围对照，识别下一年度需要修正的假设。'
      : estimated ? '先核对目标的组织边界、排放源和因子依据，补齐未覆盖来源后再评估。'
        : budget.target === null || budget.target === 0 ? '请预算负责人确认同范围、有效的年度目标，配置后可计算年末差额。'
        : alreadyOver ? '把本年已发生的超额交由预算负责人复核，再把剩余月份的管控重点放在新增' + resource + '上。'
          : budget.firstMissingMonth !== null ? '先补齐 ' + budget.firstMissingMonth + ' 月的数据，再重算全年与目标的差额。'
            : forecast === null ? '补齐同范围的历史月度记录或明确剩余月份需求后，再判断是否需要调整计划。'
              : decisionGap !== null && decisionGap <= 0 && budget.conditional
                ? '先复核零折标品种应计入的用量，再复核年度目标的编制依据和剩余生产计划。'
                : large ? '复核年度目标的编制依据，对照剩余生产计划验证余量，再决定是否提出调整。'
                    : decisionBalance !== null && decisionGap !== null && decisionGap > 0
                      ? '剩余月份总量需控制在 ' + amount(decisionBalance) + ' 以内。按月核对高峰需求，优先处理超额最大的月份。'
                      : null;
  const strategy = [
    budgetDecision,
    scenarioDecision,
    intensityLimit !== null && !alreadyOver && production
      && '按本次剩余月份计划产量，平均' + (carbon ? '排放' : '用能') + '强度需控制在 ' + intensityLimit.toLocaleString('zh-CN', { maximumSignificantDigits: 6 }) + ' ' + budget.unit + '/' + production.unit + ' 以内。',
    nextDecision,
  ].filter((item): item is string => Boolean(item)).slice(0, 3);
  const monthlyDeviation = diagnosis.concerns.find(item => item.title.endsWith('同期预算执行超偏'));
  const actions = [
    monthlyDeviation && { title: '核对同期预算偏差', detail: monthlyDeviation.detail + ' 请对照相同月份的实际记录和生效月度预算，定位偏差月份。' },
    estimatedDifference !== null && estimatedDifference > 0 && { title: '补齐缺失排放来源并复核超额下限',
      detail: '核对年度目标覆盖的排放源、企业级用量及排放因子，确认估算超出幅度后再评估减排措施。' },
    notice && (!carbon || estimated || forecast === null) && { title: carbon ? '核实碳预算范围及数据' : '更新预算统计依据', detail: carbon
      ? budget.carbonScope === 'unknown' ? '在碳排放预算管理中打开「调整目标」，核对并保存这笔预算覆盖的排放来源。'
        : '在用能台账或碳核算中补齐预算范围内缺少的活动量及排放因子，再查看预算比较。'
      : '核对能源消费记录及折标参数。补齐依据后，用同口径重新分析。' },
    validTarget === null && { title: budget.target === 0 ? '确认零预算的适用范围' : '补齐年度预算目标', detail: '由预算负责人核对目标范围和版本，按现有预算流程办理。' },
    (actualOver > 0 || (gap !== null && gap > 0)) && { title: '按缺口评估可执行方案', detail: '先核对剩余生产计划与可兑现措施。同步跟踪实施月份、责任人和预计效果，按月复算剩余缺口。' },
    large && { title: '核查年度预算编制依据', detail: '对比计划产量、实际产量和同口径单位产量用能。' },
    !budget.complete && (forecast === null || near || large || scenario || (estimatedDifference ?? 0) > 0) && { title: '更新剩余月份预测', detail: forecast === null && !pending
      ? '补齐可比实绩及剩余月份计划，具备预测条件后再判断年度目标。'
      : (months.length === 1 ? '获取' + months[0].month + '月' : '获取剩余月份的') + '最新排产及措施计划，复算年末差额。' },
    budget.complete && { title: '复盘全年实际与目标偏差', detail: '核对执行偏差与预算编制假设，为下一年度预算提供依据。' },
  ].filter((item): item is { title: string; detail: string } => Boolean(item));
  const scenarioSummary = pending ? '当前方案待试算。' : budget.complete ? '年度实绩已汇总，请查看全年预算差额。'
    : estimated && forecast !== null ? '按已覆盖来源估算。请结合未覆盖排放复核预算承载能力。'
      : gap === null ? '补齐预测和预算依据后，才能判断预算承载能力。'
      : (budget.conditional ? '按当前折标口径，' : '') + (gap > 0 ? '当前预算无法覆盖预计需求。' : '当前预算可覆盖预计需求。');
  return {
    carbonRate, carbonBasis, compareCarbon, label, pending, forecast, months, scenario, remaining, available, gap, rate, actualOver, recordedOver, near, large, estimatedDifference,
    cumulativeBudget, periodVariance, periodExecutionRate, periodNotice,
    title, summary, notice, strategy, actions, scenarioSummary,
    rateNote: rate === null ? '' : '预计执行率 ' + budgetPercent(rate),
  };
}

export function budgetPageFindings(diagnosis: BudgetDiagnosis, units: BudgetInput[]) {
  const { budget, carbonMonthly: carbonEstimate } = diagnosis;
  const carbon = diagnosis.kind === 'carbon';
  const review = reviewAnnualBudget(diagnosis, { kind: 'baseline', pending: false });
  const { actualOver, gap, near, large, notice } = review;
  const shownGap = review.estimatedDifference ?? gap;
  const hasTarget = budget.target !== null && budget.target > 0;
  const targetState = budget.target === 0 ? '零预算待核实' : '预算待配置';
  const displayAmount = (value: number) => value.toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const coverage = carbon ? null : budgetUnitCoverage(diagnosis, units);
  const factor = diagnosis.concerns.find((item) => item.title === '折标与预算口径待核对');
  const risks = [
    factor && { title: factor.title, type: '分析限制', detail: factor.detail },
    !carbon && budget.firstMissingMonth !== null && { title: '月度消费记录不完整', type: '分析限制',
      detail: diagnosis.limitations.find(item => item.startsWith(budget.firstMissingMonth + '月缺少')) ?? notice },
    carbon && !budget.complete && budget.carbonScope !== 'complete' && { title: carbonEstimate ? '排放估算覆盖范围有限' : '缺少月度核算依据', type: '分析限制',
      detail: carbonEstimate ? (diagnosis.physical ? budget.carbonScope === 'partial' ? '请补齐预算范围内缺少依据的排放来源。' : '请核对已覆盖排放来源与预算边界。' : '过程及逸散排放按年度量分摊，未覆盖来源仍会影响全年差额。') : '缺少同边界月度数据，全年排放待核实。' },
    actualOver > 0 && { title: '年度预算已超出', type: '重点研判', detail: '已记录实绩' + (budget.firstMissingMonth !== null ? '至少' : '') + '超过年度目标 ' + displayAmount(actualOver) + ' ' + budget.unit + '。' },
    ...diagnosis.concerns.filter(item => item.title.endsWith('同期预算执行超偏') || item.title === '数据不足，暂无法研判')
      .map(item => ({ ...item, type: item.title.includes('数据不足') ? '分析限制' : '重点研判' })),
    actualOver === 0 && shownGap !== null && shownGap > 0 && !budget.complete &&
      { title: budget.carbonScope === 'partial' ? '已覆盖来源预计超过目标'
        : carbonEstimate && budget.carbonScope !== 'complete' ? '覆盖估算高于年度预算' : '预测年度超预算', type: '重点研判',
      detail: budget.carbonScope === 'partial' ? '已覆盖来源估算高于年度目标 ' + displayAmount(shownGap) + ' ' + budget.unit + '，缺失来源尚未计入。'
        : carbonEstimate && budget.carbonScope !== 'complete'
        ? '全年覆盖估算较年度预算目标高 ' + displayAmount(shownGap) + ' ' + budget.unit + '，口径待核对，暂不认定为正式预算超额。'
        : '按当前基准预计超额 ' + displayAmount(shownGap) + ' ' + budget.unit + '。' },
    gap !== null && gap <= 0 && near && { title: '预测接近预算预警线', type: '重点研判', detail: review.rateNote + '。' },
    large && { title: '年度预算余量较大', type: '重点研判', detail: '预计年末余量占年度预算' + budgetPercent(100 - review.rate!) + '。' },
    !budget.complete && budget.monthlyTargetState === 'missing' && { title: '月度预算尚未配置', type: '分析限制', detail: '暂无法判断同期预算偏差。' },
    !hasTarget && { title: targetState, type: '管理完善', detail: '年度执行率和预算差额待确认。' },
    coverage && coverage.missing.length > 0 && { title: coverage.missing.length === coverage.total ? '分单元预算尚未配置' : '部分用能单元未配置预算', type: '管理完善',
      detail: coverage.total + ' 个一级用能单元中，' + (coverage.total - coverage.missing.length) + ' 个已配置目标。', prompt: budgetReviewQuestions.units },
  ].filter((item): item is { id?: string; title: string; type: string; detail: string; prompt?: string } => Boolean(item));
  const actions = review.actions.map(action => action.title === '按缺口评估可执行方案' && review.strategy[0]
    ? { ...action, detail: review.strategy[0] + ' 核对剩余月份的排产计划和可兑现的措施。' }
    : action);
  if (carbon && !budget.complete && gap !== null && gap <= 0 && budget.forecastRemaining !== null) {
    actions.push({ title: '跟踪剩余月份排放', detail: '核对最新排产及主要用能变化，按月更新预计排放和预算余量。' });
    if (!near) risks.push({ title: '全年预计在预算内', type: '重点研判', detail: gap === 0
      ? '按当前预测，全年排放与预算持平。' : '按当前预测，预算余量为 ' + displayAmount(-gap) + ' ' + budget.unit + '。' });
  }
  if (!actions.length && !budget.complete) {
    if (coverage?.missing.length) actions.push({ title: '确认分单元管控范围', detail: '与预算负责人核对' + coverage.missing.join('、') + '是否需要独立目标，仅为纳入管控的单元配置预算。' });
    else if (review.periodNotice) actions.push({ title: '核对同期比较条件', detail: budget.monthlyTargetState === 'missing'
      ? '如需跟踪月度偏差，请按实际生产计划分解年度目标。' : review.periodNotice });
  }
  return { risks, actions };
}

export const budgetReviewQuestions = {
  management: '请复核年度预算的下一步决策。说明先补哪些依据，以及复算后何时应纠偏、复核目标或继续跟踪。',
  units: '请核对本年度哪些一级用能单元未配置独立预算目标，以及补齐配置后可以判断哪些预算偏差。',
  scenario: '请复核当前选中且已完成的情景试算。解释相对基准的变化和主要输入，区分已填写的依据、尚需核实的执行条件和数据限制。基准预测或情景尚未重算时，请提示先完成所选情景试算。',
};

export function budgetUnitCoverage(diagnosis: BudgetDiagnosis, units: BudgetInput[]) {
  const applicable = units.filter((unit) => unit.kind === 'energy' && unit.year === diagnosis.year);
  return {
    total: applicable.length,
    missing: applicable.filter((unit) => unit.target === null).map((unit) => unit.scope),
  };
}

export function budgetManagementActions(diagnosis: BudgetDiagnosis, units: BudgetInput[]) {
  const { budget } = diagnosis;
  const dataAction = budget.conditional || budget.firstMissingMonth !== null
    ? `先${[budget.conditional && '核实能源品种边界及折标系数', budget.firstMissingMonth !== null && `补齐从 ${budget.firstMissingMonth} 月起缺漏的消费记录`].filter(Boolean).join('，再')}。更新数据后重新分析，再判断目标差异。`
    : null;
  const targetAction = budget.target === null ? '先配置同范围的年度目标，再比较执行偏差。'
    : budget.target === 0 ? '先确认零目标的适用范围，再判断是否需要按现有流程调整目标。'
    : budget.complete ? '核对全年实绩和目标编制依据，复盘偏差并用于下一年度编制。'
    : !dataAction && budget.status === '已超预算' ? '先核对未结月份的追加用能需求，评估可兑现的节能措施。缺少全年预测时，结合生产计划补做年末评估。'
    : budget.forecast === null ? '补齐可比历史实绩与剩余月份经营计划。预测条件具备后，再比较年末用能与年度目标。'
    : '复算后若预计超出目标，先评估可执行的节能或用能安排。若预计余量仍较大，结合年度产量、产品结构和目标编制依据复核目标，必要时按现有流程提出调整。其余情况按月更新实绩和计划。';
  const { missing } = budgetUnitCoverage(diagnosis, units);
  return [
    dataAction,
    targetAction,
    missing.length > 0 && '核对未配置目标的用能单元及各自用能范围。补齐独立目标后，再开展单元级预算偏差判断。',
  ].filter((item): item is string => Boolean(item));
}

export function budgetScenarioParameterReview(kind: BudgetScenario['kind']) {
  return kind === 'savings'
    ? '分月节能量从基准用能中扣减。执行前核对节能测算基线、措施排期和当月可兑现净节能量，并排除基准已计入的措施。'
    : '分月计划产量按本轮用能强度换算。执行前确认计划版本、产品结构和单位产量用能是否仍适用，停产月需另核基础用能。';
}
