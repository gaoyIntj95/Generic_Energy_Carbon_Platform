import { balanceAllocationRows, isApplicableBenchmark } from '../../src/modules/energy-efficiency/balanceAiContract.ts';
import type { BalanceDiagnosis, BalanceFacts, BalanceIssue } from '../../src/modules/energy-efficiency/balanceAiContract.ts';
import type { CostDiagnosis, CostSnapshot } from '../../src/modules/energy-efficiency/costAiContract.ts';
import { costBusinessState, costCauseCheck, costContribution, costOpportunities, costOverallJudgement, costRowJudgement } from '../../src/modules/energy-efficiency/costOptimization.ts';
import type { BudgetDiagnosis, BudgetScenario, BudgetScenarioContext, BudgetSnapshot } from '../../src/modules/energy-efficiency/budgetAnalysis.ts';
import { budgetActualConclusion, budgetScenarioAdvice, budgetScenarioConclusion } from '../../src/modules/energy-efficiency/budgetAnalysis.ts';
import { calculateBudgetScenario } from './budgetDiagnosis.ts';
import { budgetJudgmentEvidence } from './budgetJudgment.ts';
import type { AgentTool } from './deepseek.ts';
import { budgetDeviationReview, reviewAnnualBudget } from '../../src/modules/energy-efficiency/budgetReview.ts';

export type AgentData =
  | { kind: 'balance'; facts?: BalanceFacts; issues: BalanceIssue[]; diagnosis: BalanceDiagnosis }
  | { kind: 'cost'; snapshot: CostSnapshot; diagnosis: CostDiagnosis }
  | { kind: 'budget'; snapshot: BudgetSnapshot; diagnosis: BudgetDiagnosis; scenarioContext?: BudgetScenarioContext };

const string = { type: 'string' };
const month = { type: 'integer', minimum: 1, maximum: 12 };
function tool(name: string, description: string, properties: Record<string, unknown>, required: string[], run: AgentTool['run']): AgentTool {
  return { name, description, parameters: { type: 'object', properties, required, additionalProperties: false }, run: (args) => {
    if (Object.keys(args).some((key) => !Object.hasOwn(properties, key)) || required.some((key) => !Object.hasOwn(args, key))) throw new Error('参数不完整或超出工具范围。');
    return run(args);
  } };
}

interface ConversationScenarios { scenarios: BudgetScenario[]; remember: (scenario: BudgetScenario) => void }
function scenarioComparison(scenario: BudgetScenario) {
  return { targetDifference: scenario.gap === null ? null : Math.abs(scenario.gap),
    targetDirection: scenario.gap === null ? '未配置目标' : scenario.gap > 0 ? '超过年度目标' : '低于年度目标',
    baselineDifference: Math.abs(scenario.delta), baselineDirection: scenario.delta > 0 ? '较基准增加' : '较基准减少' };
}

export function buildAgentTools(data: AgentData, question: string, conversation?: ConversationScenarios): AgentTool[] {
  const overview = tool('get_analysis_scope', '当前分析范围、数据状态与可查询对象', {}, [], () => {
    if (data.kind === 'balance') return { kind: data.kind, period: data.facts?.period, periodState: data.facts?.periodState,
      objects: data.facts?.objects.map(({ id, name, kind, consumption, intensity }) => ({ id, name, kind, energies: consumption.map((row) => row.name), intensity: intensity?.name })),
      coverage: data.diagnosis.reportContext, review: data.diagnosis.review, limitations: data.diagnosis.limitations, attachmentStatus: '附件正文未解析', dataState: '模拟台账' };
    if (data.kind === 'cost') return { kind: data.kind, period: data.snapshot.period, baseline: data.snapshot.baseline, scope: data.snapshot.scope,
      energies: data.snapshot.rows.map((row) => row.name), dataState: costBusinessState(data.diagnosis), currentStatus: data.snapshot.currentStatus, baselineStatus: data.snapshot.baselineStatus,
      coverage: data.diagnosis.coverage, limitations: data.diagnosis.limitations };
    return { kind: data.kind, year: data.diagnosis.year, scope: data.diagnosis.scope, cutoff: data.diagnosis.cutoff, budgetKind: data.diagnosis.kind,
      scenarioContext: data.scenarioContext ?? { kind: 'baseline', pending: false }, limitations: data.diagnosis.limitations,
      units: data.snapshot.units.map((unit) => unit.scope), conversationScenarios: conversation?.scenarios.map((item) => ({ kind: item.kind, source: item.source })),
      dataState: '模拟台账；基准预测为条件化试算' };
  });
  if (data.kind === 'balance') {
    const period=data.facts?.period;
    const periodLabel=period ? period.year+'年'+(period.grain==='month'?period.month+'月':'度') : '';
    const sources: Record<string,string> = {
      get_analysis_scope:'分析范围与数据覆盖', read_balance_object:'用能单元消费与运营台账',
      read_energy_allocation:'企业能源分配记录', read_balance_diagnosis:'综合能效分析依据',
      compare_balance_months:'两期用量比较',
    };
    return [overview,
    tool('read_balance_object', '对象的能源消费、月度产量、强度及数据缺口。年度用量区分年度补录和有效月累计。', { objectId: string }, ['objectId'], (args) => {
      const object = data.facts?.objects.find((item) => item.id === args.objectId);
      if (!object) throw new Error('该对象不在当前快照范围，请先查询可用对象。');
      return { ...object, intensity: undefined,
        benchmarks: object.benchmarks?.filter(benchmark => data.facts && isApplicableBenchmark(data.facts, benchmark)),
        operatingMetrics: object.intensity && {
        denominatorName: object.intensity.denominatorName, denominatorSource: object.intensity.denominatorSource,
        totalEnergyUnit: 'tce', outputUnit: object.intensity.unit.split('/').slice(1).join('/') || '以运营台账为准',
        fieldMeaning: 'totalEnergyTce是综合能源消费总量；specificEnergyTcePerOutput才是每单位产量或运营分母的能耗，两者不得混用。',
        sourceIds: object.intensity.sourceIds,
        months: object.intensity.months.map((row) => ({ month: row.month, totalEnergyTce: row.energy, output: row.output,
          specificEnergyTcePerOutput: row.output > 0 ? row.energy / row.output : null })),
      } };
    }),
    tool('read_energy_allocation', '企业能源分配与计量边界。年度分析可省略 month 查询年度汇总，指定 month 查询有效月度记录。', { month },
      data.facts?.period.grain === 'year' ? [] : ['month'], (args) => {
      const facts = data.facts;
      const isAnnual = facts?.period.grain === 'year';
      const monthly = !isAnnual || facts.annualAllocations ? facts?.allocations.find((item) => item.month === args.month) : undefined;
      const annual = isAnnual && args.month === undefined ? balanceAllocationRows(facts) : undefined;
      const rows = annual?.length ? { year: data.facts?.period.year, grain: 'year', rows: annual } : monthly;
      if (!rows) throw new Error('当前快照没有所需期间的分配记录，请核对填报情况或切换页面期间重新分析。');
      return { ...rows, limitation: '企业分配边界与车间消耗边界不同，未分配量不能直接认定为车间损耗。' };
    }),
    tool('read_balance_diagnosis', '能效分析证据、优化机会、待核原因和措施条件；object接受对象名称或ID', { object: string }, [], (args) => {
      const name = data.facts?.objects.find((item) => item.id === args.object)?.name ?? args.object;
      const annualComparison = data.diagnosis.annualComparison;
      const matches = (item: {objectId?: string; object: string}) => args.object === undefined
        || (data.facts?.objects.some(o => o.id === args.object) ? item.objectId === args.object : item.object === name);
      const analysis = data.diagnosis.analysis;
      const optimizationOpportunities = analysis?.optimizationOpportunities?.flatMap(item => {
        const theme = analysis.themes.find(entry => entry.id === item.themeId);
        return theme && matches(theme) ? [{ ...item, evidence: analysis.themes.filter(entry =>
          item.evidenceThemeIds.includes(entry.id)).map(({ object, metric, periodLabel, metrics, sourceIds }) =>
          ({ object, metric, periodLabel, metrics, sourceIds })) }] : [];
      });
      return { highlights: data.diagnosis.highlights.filter(matches), optimizationOpportunities,
        primaryFindingId: data.diagnosis.primaryFindingId,
        observations: data.diagnosis.observations?.filter(matches),
        annualComparison: name === undefined || name === annualComparison?.object ? annualComparison : undefined,
        limitations: data.diagnosis.limitations, boundaries: data.diagnosis.reportContext?.boundaries };
    }),
    tool('compare_balance_months', '同一单元两个月的用量变化和可用的规模、强度分解', { objectId: string, baseMonth: month, month, energy: string }, ['objectId', 'baseMonth', 'month'], (args) => {
      if (![args.baseMonth, args.month].every((m) => typeof m === 'number' && Number.isInteger(m) && m >= 1 && m <= 12) || args.month === args.baseMonth) throw new Error('请选择两个不同的有效月份。');
      const object = data.facts?.objects.find((item) => item.id === args.objectId);
      if (!object) throw new Error('对象不在当前快照。');
      const rows = object.consumption.filter((item) => args.energy === undefined || item.name === args.energy).map((item) => {
        const base = item.months.find((m) => m.month === args.baseMonth && m.closed);
        const current = item.months.find((m) => m.month === args.month && m.closed);
        if (base?.physicalAmount == null || current?.physicalAmount == null) return { energy: item.name, unit: item.unit, unavailable: '缺少两个已结束月份的同口径用量。' };
        return { energy: item.name, unit: item.unit, previous: base.physicalAmount, current: current.physicalAmount,
          change: current.physicalAmount - base.physicalAmount, rate: base.physicalAmount > 0 ? (current.physicalAmount / base.physicalAmount - 1) * 100 : null,
          sourceIds: item.sourceIds };
      });
      if (!rows.length) throw new Error('该能源不在对象的消费记录中。');
      const base = object.intensity?.months.find((m) => m.month === args.baseMonth);
      const current = object.intensity?.months.find((m) => m.month === args.month);
      const closed = [args.baseMonth, args.month].every((m) => object.consumption.some((item) => item.months.some((row) => row.month === m && row.closed)));
      const metric = object.intensity;
      const comparable = base?.basisVersion === current?.basisVersion
        && !object.blockers?.some((item) => item.metricId === (metric?.metricId ?? metric?.name));
      const decomposition = comparable && closed && base && current && base.output > 0 && current.output > 0 ? {
        scope: '该单元全部能源的综合能耗分解，不是所筛选单一能源的分解',
        previousOutput: base.output, currentOutput: current.output, outputBasis: object.intensity?.denominatorName,
        outputUnit: object.intensity?.unit.split('/').slice(1).join('/'),
        previousEnergy: base.energy, currentEnergy: current.energy,
        previousIntensity: base.energy / base.output, currentIntensity: current.energy / current.output,
        scale: (current.output - base.output) * base.energy / base.output,
        intensity: current.output * (current.energy / current.output - base.energy / base.output),
        net: current.energy - base.energy, unit: 'tce', intensityUnit: 'tce/' + object.intensity?.unit.split('/').slice(1).join('/'), sourceIds: object.intensity?.sourceIds,
      } : null;
      return { object: object.name, baseMonth: args.baseMonth, month: args.month, rows, decomposition,
        limitation: comparable ? '分解描述账面变化，不证明设备故障或可实现节能量；产量口径和工况可比性仍需核实。'
          : '该指标存在口径限制，两期不能进行规模与强度分解。' };
    }),
    ].map(item=>({...item,sourceLabel:(args:Record<string,unknown>)=>{
      const object=data.facts?.objects.find(o=>o.id===args.objectId || o.id===args.object || o.name===args.object);
      const basis=item.name==='compare_balance_months' ? [period?.year && period.year+'年',args.baseMonth+'月至'+args.month+'月'].filter(Boolean).join('')
        : item.name==='read_energy_allocation' && period && args.month ? period.year+'年'+args.month+'月' : periodLabel;
      return [sources[item.name],object?.name,basis].filter(Boolean).join(' · ');
    }}));
  }
  if (data.kind === 'cost') return [overview,
    tool('read_cost_attribution', '分能源费用、用量和平均综合成本分解；费用单位为万元', { energy: string }, [], (args) => {
      const rows = data.diagnosis.rows.filter((row) => args.energy === undefined || row.name === args.energy);
      if (!rows.length) throw new Error('当前快照没有该能源费用。');
      return { period: data.snapshot.period, baseline: data.snapshot.baseline, scope: data.snapshot.scope, costUnit: '万元', rows,
        currentTotal: data.diagnosis.currentTotal, previousTotal: data.diagnosis.previousTotal, change: data.diagnosis.change,
        attribution: data.diagnosis.attribution, production: data.diagnosis.reportEvidence?.production?.comparable ? data.diagnosis.production : undefined,
        productionBasis: data.diagnosis.reportEvidence?.production, coverage: data.diagnosis.coverage,
        matchedMonths: data.snapshot.matchedMonths, recordedTotal: data.snapshot.recordedTotal,
        limitations: data.diagnosis.limitations, dataState: costBusinessState(data.diagnosis),
        averageUnit: '元/对应能源实物单位；平均综合成本并非合同单价',
        assessment: rows.map((row) => ({ energy: row.name, judgement: costRowJudgement(row, data.diagnosis) })),
        causeCheck: costCauseCheck(data.diagnosis), findings: data.diagnosis.findings, overall: costOverallJudgement(data.diagnosis), contribution: costContribution(data.diagnosis),
      };
    }),
    tool('read_cost_strategies', '降本策略的实施条件、归集限制和数据核查事项', {}, [], () => ({
      strategies: data.diagnosis.strategies, checks: data.diagnosis.checks, allocationImpact: data.diagnosis.allocationImpact,
      opportunities: costOpportunities(data.diagnosis),
      causeCheck: costCauseCheck(data.diagnosis), answerStyle: '先给判断，再分段说明依据和下一步。原因核查依据 causeCheck；评估候选机会时再核查可调参数。',
      assessmentBoundary: '增支驱动仅用于选择核查方向。评价可压减用量及收益须有独立的可调负荷、生产约束和计费依据。',
      benefitStatus: '目前缺少可靠基线、可调整参数与适用计费条件，收益待评估；费用增量不是节省金额。',
      allocationIssues: data.snapshot.allocationIssues, limitations: data.diagnosis.limitations,
    })),
  ];
  return [overview,
    tool('read_conversation_scenario', '本会话最近一次成功临时试算，供“刚才试算”连续追问；不代表页面方案', { kind: { type: 'string', enum: ['production', 'savings'] } }, [], (args) => {
      if (args.kind !== undefined && args.kind !== 'production' && args.kind !== 'savings') throw new Error('情景类型无效。');
      const scenario = conversation?.scenarios.filter((item) => args.kind === undefined || item.kind === args.kind).at(-1);
      if (!scenario) throw new Error('本会话没有已成功回答的临时试算，请提供参数后计算。');
      return { ...scenario, ...scenarioComparison(scenario), unit: 'tce', savedToPage: false, inputStatus: '用户假设，尚未经业务核实',
        conclusion: budgetScenarioConclusion(data.diagnosis, scenario), limitations: data.diagnosis.limitations };
    }),
    tool('read_budget_execution', '年度预算、已记录实绩、基准预测和生产关联；预测不等于实绩', {}, [], () => ({
      ...data.diagnosis, budget: { ...data.diagnosis.budget, monthlyTargetValues: data.snapshot.current.monthlyTargetValues },
      monthlyTargetValues: data.snapshot.current.monthlyTargetValues, scenarios: undefined, actualConclusion: budgetActualConclusion(data.diagnosis),
      current: data.snapshot.current, units: data.snapshot.units,
      largestPositiveMonth: data.diagnosis.monthDeviations?.filter(row => row.variance > 0).sort((a, b) => b.variance - a.variance)[0],
      limitation: '同比规模和强度分解只解释同比用能变化。月均额度仅为理论上限。企业和单元产量不能直接相加。' })),
    tool('read_budget_deviation_evidence', '预算偏差研判的已知依据和待补资料。同比产量与能耗强度影响不能直接认定为预算偏差原因。', {}, [], () => {
      const context = data.scenarioContext ?? { kind: 'baseline', pending: false };
      const review = reviewAnnualBudget(data.diagnosis, context);
      const evidence = budgetJudgmentEvidence(data.diagnosis, context, data.snapshot.units);
      return { summary: review.summary, ...budgetDeviationReview(data.diagnosis, review), actions: review.actions,
        facts: evidence.data.facts, unavailable: evidence.unavailable, limits: evidence.limits,
        limitation: '缺少措施基线及实施证据，无法认定余量是节能成果。' };
    }),
    tool('read_budget_scenario', '所选或明确指定情景的月度预测与管理建议', { kind: { type: 'string', enum: ['baseline', 'production', 'savings'] } }, [], (args) => {
      const kind = args.kind ?? data.scenarioContext?.kind ?? 'baseline';
      if (!['baseline', 'production', 'savings'].includes(String(kind))) throw new Error('情景类型无效。');
      if (kind === 'baseline') return { kind, yearEnd: data.diagnosis.budget.forecast, months: data.diagnosis.budget.forecastMonths.map((forecast, i) => ({ month: data.diagnosis.budget.actual.length + i + 1, forecast })),
        unit: data.diagnosis.budget.unit, method: data.diagnosis.method, conclusion: budgetScenarioConclusion(data.diagnosis), limitations: data.diagnosis.limitations,
        management: reviewAnnualBudget(data.diagnosis, { kind, pending: false }) };
      if (data.scenarioContext?.kind === kind && data.scenarioContext.pending) throw new Error('当前参数未重算，不能引用旧情景。请先在页面完成试算，或明确提供本次要试算的逐月参数。');
      const scenario = data.diagnosis.scenarios.find((item) => item.kind === kind);
      if (!scenario) throw new Error('该情景尚未计算。请提供剩余各月参数和依据。');
      return { ...scenario, ...scenarioComparison(scenario), unit: data.diagnosis.budget.unit, conclusion: budgetScenarioConclusion(data.diagnosis, scenario),
        inputUnit: scenario.carbon?.inputUnit ?? (scenario.kind === 'production' ? data.diagnosis.scenarioUnit : data.diagnosis.budget.unit),
        baselineYearEnd: data.diagnosis.budget.forecast, baselineMethod: data.diagnosis.method,
        advice: budgetScenarioAdvice(data.diagnosis, scenario), limitations: data.diagnosis.limitations,
        management: { ...reviewAnnualBudget(data.diagnosis, { kind: scenario.kind, pending: false }), delta: scenario.delta } };
    }),
    tool('simulate_budget_scenario', '按用户明确提供的逐月假设临时试算，不保存或更改正式预算', {
      kind: { type: 'string', enum: ['production', 'savings'] },
      months: { type: 'array', items: month }, values: { type: 'array', items: { type: 'number', minimum: 0 } },
      source: { type: 'string', description: '逐字引用本条用户消息中包含月份、数值和依据的原文。生产计划单位须匹配当前产量单位；节能量须为tce。' },
    }, ['kind', 'months', 'values', 'source'], (args) => {
      if (data.diagnosis.kind === 'carbon') throw new Error('请在碳预算页签填写计划产量和排放强度，或填写分月预计净减排量。完成试算后可继续追问。');
      if (args.kind !== 'production' && args.kind !== 'savings') throw new Error('只能试算生产或节能情景。');
      if (typeof args.source !== 'string' || !args.source.trim() || !question.includes(args.source)) throw new Error('请引用当前用户明确提供的参数依据，不得自行补造。');
      const expected = data.diagnosis.budget.forecastMonths.map((_, index) => data.diagnosis.budget.actual.length + index + 1);
      if (!Array.isArray(args.months) || !expected.length || JSON.stringify(args.months) !== JSON.stringify(expected)) throw new Error('请按剩余月份顺序提供完整的逐月参数。');
      const normalized = args.source.replace(/[,，]/g, '');
      const numbers = Array.from(normalized.matchAll(/\d+(?:\.\d+)?/g), (item) => Number(item[0]));
      if (!Array.isArray(args.values) || args.values.some((value) => typeof value !== 'number' || !numbers.includes(value))
        || expected.some((m) => !new RegExp('(?:^|[^0-9])' + m + '\\s*月').test(normalized))) throw new Error('请明确填写各月数值和月份，例如“11月计划产量24000t，12月25000t”。');
      const monthMarkers = [...normalized.matchAll(/(?<!\d)(\d{1,2})\s*月/g)];
      const values = args.values;
      if (expected.some((m, index) => {
        const positions = monthMarkers.filter((item) => Number(item[1]) === m);
        if (positions.length !== 1) return true;
        const start = positions[0].index! + positions[0][0].length;
        const end = monthMarkers.find((item) => item.index! >= start)?.index ?? normalized.length;
        return !Array.from(normalized.slice(start, end).matchAll(/\d+(?:\.\d+)?/g), (item) => Number(item[0])).includes(values[index]);
      })) throw new Error('月份与参数对应不清楚，请逐月说明计划或节能量。');
      const requiredUnit = args.kind === 'savings' ? 'tce' : data.diagnosis.scenarioUnit;
      if (!requiredUnit || !new RegExp(requiredUnit.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '(?![A-Za-z])').test(normalized)) throw new Error('请在本次参数中明确标注单位：' + (requiredUnit ?? '当前缺少可比产量单位') + '。');
      const scenario = calculateBudgetScenario(data.diagnosis, args.kind, args.values, args.source);
      conversation?.remember(scenario);
      return { ...scenario, ...scenarioComparison(scenario), unit: 'tce', saved: false, inputStatus: '用户假设，尚未经业务核实',
        inputUnit: scenario.kind === 'production' ? data.diagnosis.scenarioUnit : 'tce',
        conclusion: budgetScenarioConclusion(data.diagnosis, scenario), advice: budgetScenarioAdvice(data.diagnosis, scenario), limitations: data.diagnosis.limitations };
    }),
  ];
}
