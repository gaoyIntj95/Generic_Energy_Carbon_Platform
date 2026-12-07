import { budgetAmount, budgetPercent, budgetProductionInsight, budgetSigned, budgetTargetReviewRate, type BudgetDiagnosis, type BudgetScenarioContext } from './budgetAnalysis.ts';
import { reviewAnnualBudget } from './budgetReview.ts';

export const budgetReportChapters = ['execution', 'forecast', 'control', 'strategy'] as const;
export type BudgetReportNarrative = Record<(typeof budgetReportChapters)[number], string[]>;

export const budgetReportNavigation = [
  ['overview', '预算结论与重点风险'],
  ['execution', '当前执行与目标核对'],
  ['forecast', '全年预测与情景对比'],
  ['control', '剩余预算与分月要求'],
  ['strategy', '管控措施与选择条件'],
  ['actions', '分工与跟踪安排'],
].map(([id, label], index) => ({ id, label, number: String(index + 1).padStart(2, '0'), sub: false }));

export const budgetReportTitle = (kind: BudgetDiagnosis['kind']) =>
  kind === 'energy' ? '用能预算研判与管控策略报告' : '碳排放预算研判与管控策略报告';

export function buildBudgetReportAnalysis(diagnosis: BudgetDiagnosis, context: BudgetScenarioContext) {
  const { budget, production, carbonMonthly } = diagnosis;
  const review = reviewAnnualBudget(diagnosis, context);
  const carbon = diagnosis.kind === 'carbon';
  const resource = carbon ? '排放' : '用能';
  const scope = carbonMonthly ? '按已覆盖来源估算，' : budget.conditional ? '按当前折标口径，' : '';
  const restrictedCarbon = Boolean(carbon && review.carbonBasis !== 'complete');
  const conditional = Boolean(restrictedCarbon || budget.conditional || budget.firstMissingMonth !== null);
  const amount = (value: number) => budgetAmount(value) + ' ' + budget.unit;
  const target = budget.target && budget.target > 0 ? budget.target : null;
  const used = budget.used;
  const yearEnd = budget.complete ? used : budget.actual.length === 12 && carbonMonthly ? used : review.forecast;
  const compare = (forecast: number | null) => carbon ? review.compareCarbon(forecast)?.gap ?? null
    : target === null || forecast === null ? null : Math.abs(forecast - target) < 1e-8 ? 0 : forecast - target;
  const gap = review.gap;
  const rawCapacity = !restrictedCarbon && target !== null && used !== null && budget.firstMissingMonth === null ? target - used : null;
  const recordedOver = review.recordedOver || null;
  const currentRate = carbon ? restrictedCarbon ? null : budget.usedRate : rawCapacity !== null && budget.firstMissingMonth === null ? used! / target! * 100 : null;
  const periodExecutionRate = budget.periodExecutionRate;
  const periodVariance = budget.periodVariance;
  const forecastRate = review.rate;
  const base = budget.forecast;
  const baseRemaining = budget.forecastRemaining;
  const fixedMonthly = carbonMonthly?.annualSupplement?.reduce((sum, item) => sum + item.value / 12, 0) ?? 0;
  const fixedRemaining = fixedMonthly * budget.forecastMonths.length;
  const flexible = baseRemaining === null ? null : Math.max(0, baseRemaining - fixedRemaining);
  const sensitivity = base !== null && flexible !== null && flexible > 0 ? [-10, 0, 10].map((rate) => {
    const yearEnd = base + flexible * rate / 100;
    return { rate, label: rate ? budgetSigned(rate) + '%' : '基准需求', yearEnd, gap: compare(yearEnd) };
  }) : [];
  const breakEven = rawCapacity !== null && rawCapacity >= fixedRemaining && flexible !== null && flexible > 0
    ? ((rawCapacity - fixedRemaining) / flexible - 1) * 100 : null;
  const remaining = review.remaining;
  const months = review.months.map((month, index) => ({
    ...month, baseline: budget.forecastMonths[index] ?? null,
    reference: rawCapacity === null || rawCapacity < 0 || remaining === null || remaining <= 0 || conditional
      ? null : rawCapacity * month.forecast / remaining,
  }));
  const referenceGaps = months.flatMap(month => month.reference === null ? [] : [{
    month: month.month, forecast: month.forecast, reference: month.reference, difference: month.forecast - month.reference,
  }]);
  const maxReferenceGap = Math.max(0, ...referenceGaps.map(month => month.difference));
  const peak = referenceGaps.filter(month => maxReferenceGap >= 0.005 && maxReferenceGap - month.difference < 0.005);
  const netGap = referenceGaps.reduce((total, month) => total + month.difference, 0);
  const pressure = peak.length && gap !== null && gap > 0 && referenceGaps.length === months.length
    && Math.abs(netGap - gap) < 0.005 ? { peak, netGap, share: peak.reduce((sum, month) => sum + month.difference, 0) / netGap * 100 } : null;
  const pressureMonths = pressure?.peak.map(month => month.month + '月').join('、');
  const pressureText = pressure && pressureMonths
    ? pressureMonths + (pressure.peak.length > 1 ? '并列' : '') + '为分月预测压力最大的期间。'
      + pressure.peak.map(month => month.month + '月预测 ' + amount(month.forecast) + '，参考额度 ' + amount(month.reference)
        + '，差距 ' + amount(month.difference)).join('。')
      + '。' + (pressure.peak.length > 1 ? '合计' : '该月') + '占剩余期间预测净缺口的 ' + budgetPercent(pressure.share)
      + '。参考额度由程序按需求分配，仅用于比较，不是已批准的月度预算。' : '';
  const chosen = review.scenario;
  const measure = diagnosis.scenarios.find((item) => item.kind === 'savings');
  const reduction = measure && measure.delta < 0 ? -measure.delta : null;
  const baseGap = compare(base);
  const remainingGap = reduction !== null && baseGap !== null && baseGap > 0
    ? Math.max(0, baseGap - reduction) : null;
  const coveredShare = remainingGap !== null ? Math.min(1, reduction! / baseGap!) * 100 : null;
  const planVolume = chosen?.kind === 'production' && (!carbon || chosen.carbon)
    ? chosen.months.reduce((sum, month) => sum + month.input, 0) : null;
  const intensityLimit = !conditional && gap !== null && gap > 0 && rawCapacity !== null && rawCapacity >= 0 && planVolume && planVolume > 0
    ? rawCapacity / planVolume : null;
  const insight = budgetProductionInsight(production);
  const elapsedMonths = budget.complete ? 12 : budget.actual.length;
  const timeRate = elapsedMonths / 12 * 100;
  const samePeriod = carbon ? null : diagnosis.previousComparable?.samePeriod ?? null;
  const carbonTrend = carbonMonthly && budget.scale !== null && diagnosis.previousComparable
    ? '本年和上年同期能源活动采用同一排放因子重算。本期覆盖能源活动排放较上年同期变化 '
      + budgetSigned((budget.scale - 1) * 100) + '%。该同比变化描述活动量和能源结构的影响，不能单独解释与年度目标的差距。' : '';
  const annualSupplement = carbonMonthly?.annualSupplement?.reduce((total, row) => total + row.value, 0) ?? 0;
  const carbonAllocation = annualSupplement > 0 && base !== null && base > 0
    ? '已登记过程及逸散年度分摊共 ' + amount(annualSupplement) + '，占全年基准覆盖估算的 '
      + (annualSupplement / base * 100).toFixed(2) + '%。'
      + (target !== null && base - annualSupplement > target + 0.005
        ? '即使从基准覆盖估算扣除此项，估算量仍高于年度目标。' : '') : '';
  const carbonSources = carbonMonthly?.activities;
  const carbonSourceText = carbonSources?.length
    ? diagnosis.cutoff + '能源活动覆盖估算按本期排放量排序，' + carbonSources.slice(0, 3).map(row =>
      row.name + ' ' + amount(row.current) + '（同比变化 ' + budgetSigned(row.current - row.previous) + ' ' + budget.unit + '）').join('、')
      + '。排序基于按活动量和适用因子计算的分项估算。' : '';
  const energyComparison = insight && production
    ? `可比生产台账中，产量同比 ${budgetSigned(insight.outputRate)}%，用能同比 ${budgetSigned(insight.energyRate)}%，单位产量用能同比 ${budgetSigned(insight.intensityRate)}%。以基期强度衡量，规模变化对应 ${amount(production.scaleEffect)}，强度变化对应 ${amount(production.intensityEffect)}。`
      + (production.scaleEffect * production.intensityEffect < 0 ? '两项影响方向相反，应看抵消后的净变化。' : '两项影响需合并理解同期用能变化。')
      + '单位用能同比变化提供历史效率线索。年度预算风险需用后续排产和适用强度另行判断，预算偏差归因仍需取得编制时的生产基准。'
    : samePeriod !== null && used !== null && samePeriod > 0
      ? `上年同期用能为 ${amount(samePeriod)}，本年同比 ${budgetSigned((used / samePeriod - 1) * 100)}%。现有生产台账不足以将用能变化拆解为产量与强度影响，应核对产量、产品组合及运行小时。`
      : '缺少同范围、同月份的产量及用能对照，暂无法判断规模和单耗分别影响了多少。预算复核应先恢复可比生产与用能基线。';
  const carbonComparison = carbonMonthly
    ? (diagnosis.physical ? '能源活动按同源实物量折算，过程及其他直接排放按各自依据预测或参考估算。' : '范围 1 的能源活动和范围 2 的外购能源按月度活动量及适用排放因子估算，已登记过程和逸散排放按年度量分摊。')
    : diagnosis.annual ? `已确认的年度核算来自${diagnosis.annual.task}，边界为${diagnosis.annual.boundary}。当前证据为年度汇总，进一步解释排放强度或能源结构影响需要同口径活动量与产量数据。`
      : '当前缺少同一组织边界的活动数据及经确认的全年排放。应先核对目标来源、排放源清单和因子版本，才能开展执行偏差分析。';
  const execution = [
    carbonMonthly ? (carbonTrend || '现有活动量不足以形成同因子、同期间趋势判断。')
      : currentRate !== null && elapsedMonths > 0
      ? `${scope}时间进度为 ${budgetPercent(timeRate)}，年度预算消耗比例为 ${budgetPercent(currentRate)}。`
        + (recordedOver ? `累计已高于目标 ${amount(recordedOver)}，先复核目标与累计记录是否同范围，再区分已发生差额和后续可控需求。`
          : '时间进度可用于发现偏差线索。正式判断还要结合月度生产节奏、检修安排及预算编制时的分月假设。')
      : review.notice || '当前证据不足以形成有效的执行进度比较。年度目标、已结月份和可比实绩需要在同一范围内核对。',
    carbonMonthly ? carbonSourceText : budget.monthlyTargetState === 'configured' && periodExecutionRate !== null
      ? `按已配置月度预算，截至当前累计预算为 ${amount(budget.cumulativeBudget!)}，同期预算执行率为 ${budgetPercent(periodExecutionRate)}，累计偏差为 ${amount(periodVariance ?? 0)}。该指标用于判断当前分月计划执行情况，不能替代年度预算消耗比例。`
      : budget.monthlyTargetState === 'missing' ? '当前未配置正式月度预算，不能形成同期预算执行率和累计月度预算偏差。'
        : budget.monthlyTargetState === 'configured' ? periodVariance !== null ? '同期预算为零，执行率不适用。累计偏差为 ' + amount(periodVariance) + '。' : '实际数据覆盖不满足同期比较条件，暂不计算同期指标。'
        : '月度预算配置未通过完整性或年度合计校验，暂不形成同期预算执行率。',
    carbon ? carbonComparison : energyComparison,
    gap !== null && gap < 0 && (forecastRate ?? 100) <= budgetTargetReviewRate
      ? '当前余量足以触发预算编制复核。先以批准的经营计划复算剩余需求，再核对目标包含的项目、计量边界及参数。经营需求和统计口径核实后，预算负责人可判断目标是否仍反映本年度的经营条件。'
      : carbonMonthly ? ''
        : '年度目标的有效性取决于经批准的经营计划与当前执行边界能否对应。预算负责人应保留原版本，并记录复核所用的计划和口径。',
  ].filter(Boolean);
  const forecast = [
    base !== null && baseRemaining !== null
      ? `基准预测包含剩余月份${resource} ${amount(baseRemaining)}。`
        + (diagnosis.method ? diagnosis.method.replace(/。?$/, '。') : '用本年与上年同期比例调整上年季节分布。')
        + (diagnosis.physical && carbonMonthly ? '预测仅随已覆盖能源活动量变化。' : carbonMonthly ? `剩余月份已登记过程及逸散分摊合计 ${amount(fixedRemaining)}。需求波动试算仅调整能源活动排放，保留原分摊额。`
          : '季节性基准会受到后续排产、检修及产品结构变化的影响。经营计划更新后，应使用可比月度需求再算一轮。')
      : budget.complete ? '本年度已有全年实绩。报告以全年实绩复盘预算执行，下一年度预测可用同口径全年记录建立基线。'
        : '生成基准预测需要连续的本年月度记录与可比的上年季节分布。资料补齐前，仅保留已取得的记录或核算依据。',
    ...(carbonAllocation ? [carbonAllocation] : []),
    ...(sensitivity.length ? ['表中的比例只用于改变剩余需求。实际排产应按产品结构和单位产出需求另行测算，措施效果应以当月可兑现净量为依据。', carbonMonthly
      ? (diagnosis.physical ? '敏感性试算改变剩余月份的能源活动需求。' : '敏感性试算只改变剩余期间的能源活动需求，固定分摊保持不变。') : recordedOver
      ? '改变剩余需求会改变年末超额。以当前累计和预算为前提，后续需求即使降为零，原目标仍不可达。'
      : breakEven !== null
        ? `${scope}以基准剩余${carbon ? '能源活动排放' : '用能'}为参照，${breakEven < -1e-8 ? '需求至少下降 ' + budgetPercent(-breakEven) + ' 方能满足预算' : breakEven > 1e-8 ? '需求增加 ' + budgetPercent(breakEven) + ' 时将用满预算' : '维持基准需求即用满预算'}。临界值用于判断需求波动风险，排产决策仍需采用产品结构、强度和运转条件。`
        : rawCapacity !== null ? '固定分摊量已超过可用额度，单独调整能源活动需求无法使当前试算满足预算约束。'
          : '明确有效年度目标后，可用同一组条件测算定位触及预算的需求边界。'] : []),
  ];
  const control = [
    restrictedCarbon ? '以下分月表供定位剩余期间能源活动需求。待取得同边界核算依据后再评估分月额度和压减安排。'
      : budget.complete || elapsedMonths === 12 ? '本年度已无剩余月份。保留年度比较结果供目标和口径复盘，下一年度分月安排应结合批准后的生产计划制定。'
      : recordedOver ? `${scope}累计已超出 ${amount(recordedOver)}。${remaining === null ? '' : `按当前情景，余下月份预计再增加 ${amount(remaining)}，全年预计超出 ${amount(gap!)}。`}核实年度目标、统计范围和累计记录后，单独报审已发生的超额。后续措施以减少新增${resource}为目标。`
        : gap === null || rawCapacity === null || remaining === null ? '暂无法形成分月管控额度。先核对年度目标、同范围累计记录和余下月份的预测。'
          : gap > 0 ? `${scope}还可使用 ${amount(rawCapacity)}，当前情景预计需要 ${amount(remaining)}。要满足现有目标，至少需在剩余月份减少 ${amount(gap)}。具体措施能减少多少，需按月核实。`
            : `${scope}还可使用 ${amount(rawCapacity)}，当前情景预计需要 ${amount(remaining)}。${gap === 0 ? '按预测，额度刚好用完。若出现新增需求，需要在其他月份相应调减' : '剩余预算可覆盖预计需求，可按月跟踪执行'}。`,
    ...(pressureText ? [pressureText] : []),
    ...(intensityLimit !== null ? [`按本情景的计划产量，剩余月份平均${resource}强度需控制在 ${intensityLimit.toLocaleString('zh-CN', { maximumSignificantDigits: 6 })} ${budget.unit}/${chosen?.carbon?.inputUnit ?? diagnosis.scenarioUnit ?? '产量单位'} 以内。执行前需确认排期和产品结构。`] : []),
    ...(months.some((month) => month.reference !== null)
      ? pressureText ? [] : ['表中参考额度按当前情景的分月需求占比分配。正式月度目标由预算负责人结合排产、检修及计量边界确认。']
      : months.length && !recordedOver && conditional ? ['当前口径仍有待核事项，分月仅列预测需求。年度预算与计量范围对齐后再下达分月额度。'] : []),
  ];
  const priority = restrictedCarbon ? '先复核目标编制边界、计量单位和设定依据' : budget.complete || elapsedMonths === 12 ? '复盘目标与年度实绩'
    : pressureMonths && chosen?.kind === 'production' ? '优先核实' + pressureMonths + '生产计划与用能强度'
    : recordedOver ? '复核累计超出并控制新增' : gap === null ? '补齐目标与预测依据'
      : gap > 0 ? '优先覆盖年内预算缺口' : '用预算约束校验剩余经营计划';
  const options = carbon ? [
    { name: '核算边界与碳预算目标复核', priority: conditional || Boolean(recordedOver) ? '优先' : '复盘',
      detail: '将目标逐项映射到组织、排放源及适用因子，区分统计差额与排放增量。由预算和核算人员共同留存原版本及差异说明，确认口径后再决定是否提交目标调整。' },
    { name: '能源效率与生产运行优化', priority: restrictedCarbon ? '口径确认后评估' : gap !== null && gap > 0 ? '优先核对' : '纳入滚动计划',
      detail: '将余下排期与重点排放设备负荷对照，在满足产量、质量和安全约束的前提下，优先核对可在年内兑现的负荷优化。按活动量和适用因子复算月度净减排，留存可核查基线。' },
    { name: '能源结构调整与绿电替代', priority: '条件具备后评估',
      detail: '燃料或外购能源替代可改变排放强度。先比对供能可靠性、合同、凭证和核算适用条件，并在同一核算方法下比较替代前后。资料齐全后再纳入年度预算试算。' },
  ] : [
    { name: '经营计划与年度预算匹配', priority: gap === null || gap <= 0 || conditional ? '优先' : '同步评估',
      detail: '用批准后的分月排产、检修计划和折标范围复算需求。若确认余量，先查预算编制假设及用量覆盖，再判断是否需要调整预算版本。' },
    { name: '效率优化与节能措施兑现', priority: gap !== null && gap > 0 ? '优先核对' : '按现有计划推进',
      detail: '优先找出单耗变化显著且有计量条件的工序，核对产品组合和负荷对单耗的影响。措施应核实基线、分月节能量、兑现日期与产量、品质和安全约束。' },
    { name: '剩余月份额度管理', priority: '纳入滚动计划',
      detail: '把分月需求与经确认的可用额度对表。应对高负荷月份时优先比较排期、负荷和可兑现节能量，再决定是否调整生产安排。按月记录实际偏差及计划变动。' },
  ];
  const strategy = [
    restrictedCarbon ? '优先取得目标编制底稿，明确目标是否覆盖燃料燃烧和外购能源，再用同范围的活动量、计量单位和适用因子复算。'
      : `管理优先事项为${priority}。` + (recordedOver
      ? '既有累计差额进入专项复核，措施按可影响的新增需求排序。'
      : gap !== null && gap > 0 ? '方案优先级应以年内净节能或净减排、兑现月份及经营约束为依据。'
        : '先确认生产保障所需资源及数据完整性，再决定是否需要新增专项措施。'),
    reduction !== null ? `已录入的措施情景相对基准减少 ${amount(reduction)}。`
      + (coveredShare !== null ? `在基准口径下可覆盖预计缺口的 ${budgetPercent(coveredShare)}，试算尚余缺口 ${amount(remainingGap!)}。` : '')
      + '确认实施和计量结果前，按预计效果跟踪。生产计划与措施存在重叠时，应使用合并后的分月数据复算。'
      : '以下为候选方案及适用条件。量化排序需要各方案的计量基线、实施月份、可兑现净量和成本依据。',
  ];
  const actions = [
    ['本轮复核', carbon ? '预算负责人、碳核算人员' : '预算负责人、能源管理员', priority,
      carbon ? '形成年度目标、排放源与因子版本的差异清单' : '确认年度目标版本、折标口径和预算编制假设'],
    ...(elapsedMonths < 12 ? [
      ['下期排产确认前', '生产计划与措施负责人', carbonMonthly ? '在同边界依据可用后，按批准的排产和适用因子复算剩余排放'
        : recordedOver ? '对剩余各月新增需求及可兑现措施逐项签认'
        : gap !== null && gap > 0 ? '对照缺口核查分月方案及可兑现净量' : '以经批准的分月排产复算全年需求', '形成量化的分月计划和执行责任'],
      ['每次月结后', carbon ? '碳核算人员' : '能源管理员', '用新一期台账更新估算与情景，记录范围、计划及措施变化', '提交滚动预测及偏差说明'],
    ] : []),
    ['年度预算复盘', '预算负责人、生产计划', '将年度结果与批准时的生产计划、口径及措施依据逐项对照', '落实到下一年度预算假设及月度基线'],
  ];
  return {
    review, carbon, scope, conditional, target, used, yearEnd, gap, recordedOver, currentRate, periodExecutionRate, periodVariance, forecastRate, timeRate, elapsedMonths,
    base, baseGap, months, sensitivity, breakEven, fixedRemaining, flexible, compare, samePeriod, priority, options, actions,
    pressure, pressureText, intensityLimit, carbonTrend, carbonAllocation, carbonSourceText,
    narrative: { execution, forecast, control, strategy } satisfies BudgetReportNarrative,
  };
}
