import type { CostDiagnosis, CostReading, CostSnapshot } from '../../src/modules/energy-efficiency/costAiContract.ts';
import { costBusinessState, costOpportunities, costOverallJudgement, costPeriodState, costProductionLink, costRowJudgement } from '../../src/modules/energy-efficiency/costOptimization.ts';

const decimal = new Intl.NumberFormat('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const money = (amount: number) => `${decimal.format(amount)} 万元`;
const signedMoney = (amount: number) => `${amount > 0 ? '+' : ''}${money(amount)}`;
const average = (reading: CostReading | null) => reading?.cost != null && reading.quantity != null && reading.quantity > 0
  ? reading.cost * 10_000 / reading.quantity : null;

const checksByEnergy = new Map([
  ['电力', '请补充分时电量、分时电价、最大需量和基本电费账单，再按计费项目核对费用变化。'],
  ['原煤', '请结合入厂煤价、热值、水分和供热或发电量，判断费用变化主要来自煤价还是燃料利用效率。'],
  ['天然气', '请核对合同结算价、阶梯用气条件和锅炉分表，再结合产汽量与负荷比较同工况下的单位产汽气耗。'],
]);

const measuresByEnergy = new Map([
  ['电力', {
    title: '评估单位产量用电优化', measure: '先定位单位产量电耗偏高的班次，再评估减少待机用电、调整可转移负荷或错开设备启动。',
    condition: '需要有分时计量、电价、设备负载和需量账单，并确认生产节拍、可调整负荷范围和设备并发约束。',
    expected: '在产量和工况相近的试行期间，比较电耗、峰段用电和最大需量，再按适用计费规则计算费用变化。',
  }],
  ['原煤', {
    title: '评估煤质与燃料利用效率', measure: '按到厂有效热量比较采购方案，并核对相近负荷下的供热或发电煤耗。',
    condition: '需要匹配采购价格、煤质化验、适用炉型和有效产出，并确认采购或燃用调整符合工艺与环保要求。',
    expected: '以单位有效供能的燃料消耗和费用验证效果，同时核对煤质变化对供能能力的影响。',
  }],
  ['天然气', {
    title: '评估锅炉供汽与用气效率', measure: '根据供汽需求调整锅炉负荷组合，优先核实长期低负荷和启停时段的天然气用量。',
    condition: '需要有锅炉分表、产汽量、合同价格和运行负荷，并满足供汽压力、连续性和安全操作要求。',
    expected: '在供汽量和压力相近的期间，比较单位产汽气耗及费用。',
  }],
]);

export function diagnoseCost(snapshot: CostSnapshot): CostDiagnosis {
  const rows = snapshot.rows.map((row) => {
    const { current, previous } = row;
    const change = current.cost != null && previous?.cost != null ? current.cost - previous.cost : null;
    const currentAverage = average(current);
    const previousAverage = average(previous);
    const volumeEffect = change !== null && previousAverage !== null
      && current.quantity !== null && previous?.quantity != null
      ? (current.quantity - previous.quantity) * previousAverage / 10_000 : null;
    const averageEffect = volumeEffect !== null && current.quantity !== null && currentAverage !== null && previousAverage !== null
      ? current.quantity * (currentAverage - previousAverage) / 10_000 : null;
    const unexplained = change === null ? null : change - (volumeEffect ?? 0) - (averageEffect ?? 0);
    return {
      ...row, change, currentAverage, previousAverage, volumeEffect, averageEffect,
      unexplained: unexplained !== null && Math.abs(unexplained) < 0.0000001 ? 0 : unexplained,
      productionEffect: costProductionLink(snapshot.reportEvidence?.production?.comparable && snapshot.currentStatus !== 'future' && snapshot.currentStatus !== 'open' && snapshot.baselineStatus !== 'open' && snapshot.baselineStatus !== 'future' ? snapshot.reportEvidence.production.output ?? snapshot.production : undefined, current, previous, volumeEffect !== null ? previousAverage : null),
    };
  });
  const recorded = rows.filter((row) => row.current.cost !== null);
  const comparable = rows.filter((row) => row.change !== null);
  const currentTotal = recorded.length ? recorded.reduce((sum, row) => sum + row.current.cost!, 0) : null;
  const previousTotal = comparable.length ? comparable.reduce((sum, row) => sum + row.previous!.cost!, 0) : null;
  const complete = comparable.length > 0 && comparable.length === rows.length;
  const change = complete ? comparable.reduce((sum, row) => sum + row.change!, 0) : null;
  const rate = change !== null && previousTotal !== null && previousTotal > 0 ? change / previousTotal * 100 : null;
  const drivers = comparable.filter((row) => row.change !== 0)
    .sort((left, right) => {
      const relative = (row: typeof left) => row.previous?.cost ? Math.abs(row.change! / row.previous.cost) : 0;
      return Math.abs(right.change!) - Math.abs(left.change!) || relative(right) - relative(left)
        || Number(right.averageEffect !== null) - Number(left.averageEffect !== null) || left.name.localeCompare(right.name, 'zh-CN');
    });
  const primary = drivers[0];
  const attribution = comparable.reduce((result, row) => ({
    volume: result.volume + (row.volumeEffect ?? 0),
    average: result.average + (row.averageEffect ?? 0),
    residual: result.residual + (row.unexplained ?? 0),
    decomposed: result.decomposed + Number(row.averageEffect !== null),
    comparable: comparable.length,
  }), { volume: 0, average: 0, residual: 0, decomposed: 0, comparable: comparable.length });
  const coverage = snapshot.baseline ? `本期与${snapshot.baseline}共有 ${comparable.length}/${rows.length} 个能源品种可以比较，其中 ${attribution.decomposed} 个同时具备用量和平均综合成本分解条件。`
    : `${snapshot.period}共有 ${recorded.length}/${rows.length} 个能源品种有成本记录。选择具体月份后，才能查看月度变化。`;
  const value = change === null ? '' : `，较基期净变化 ${signedMoney(change)}`;
  const mainSummary = currentTotal === null ? '当前期间缺少有效费用台账。'
    : `本期${recorded.length < rows.length ? '已填报品种的' : ''}成本合计 ${money(currentTotal)}${value}${rate === null ? '' : `（${decimal.format(rate)}%）`}。${primary ? `可比品种中，${primary.name}变动最大（${signedMoney(primary.change!)}）。` : ''}${complete ? '' : coverage}`;
  const primaryEffect = primary?.productionEffect;
  const primaryContext = primary && primaryEffect && primaryEffect.scale > 0.005 && primaryEffect.intensity < -0.005
    ? `${primary.name}的用量增加与产量增长有关；单位产量用量下降，抵消了其中 ${money(-primaryEffect.intensity)} 的影响。` : '';
  const summary = (snapshot.matchedMonths?.length ? '共同有效月份内，' : '') + mainSummary + primaryContext;
  const issues = snapshot.allocationIssues ?? [];
  const blocked = new Set(issues.map((issue) => issue.energy));
  const strategies = rows.flatMap((row) => {
    const measure = measuresByEnergy.get(row.name);
    const effect = row.productionEffect;
    if (!measure || !effect || effect.intensity <= 0.005 || blocked.has(row.name)) return [];
    return [{
      object: `企业${row.name}`, ...measure,
      evidence: `按上期平均综合成本折算，单位产量用量变化影响 ${signedMoney(effect.intensity)}。改善空间以可比工况验证。`,
    }];
  });
  const checks = drivers.filter((row) => row.averageEffect === null || Math.abs(row.averageEffect) >= 0.005 || blocked.has(row.name))
    .map((row) => ({ object: row.name, action: checksByEnergy.get(row.name) ?? '匹配两期用量与账单，核对实际计费项目和结算周期。' }));
  const allocationImpact = issues.map(({ energy, object, parent }) =>
    `${object}的${energy}记录还没有和${parent}建立同品种的归集关系。企业层面的费用和实物量仍可比较，但暂时不能把${energy}费用分摊到该单元或上级范围，也不能据此提出设备降本建议或测算收益。`);
  const currentState = snapshot.currentStatus === 'future' ? '本期尚未开始' : snapshot.currentStatus === 'open' ? '本期尚未结束' : '';
  const baseState = snapshot.baselineStatus === 'future' ? '基期尚未开始' : snapshot.baselineStatus === 'open' ? '基期尚未结束' : '';
  const dataState = [currentState, baseState].filter(Boolean).join('、');
  const findings: NonNullable<CostDiagnosis['findings']> = [];
  for (const row of rows) {
    const state = row.current.costState;
    const reason = state === 'unknown' ? '历史零值缺少填报标记，状态待核实'
      : state === 'notApplicable' ? '本期费用不适用'
      : row.current.cost === null ? '本期费用未上报'
      : row.current.quantity === 0 && row.current.cost > 0 ? '已记录费用，用量为零。请核对计费项目'
      : row.current.cost === 0 && (row.current.quantity ?? 0) > 0 ? '已登记零费用，请核对费用归集或供能来源'
      : row.current.quantity === null ? '缺少同口径用量' : '';
    if (reason) findings.push({ id: 'quality:' + row.name, group: 'quality', text: row.name + '：' + reason + '。' });
  }
  allocationImpact.forEach((text,i) => findings.push({id:'allocation:'+issues[i].object+':'+issues[i].energy,group:'quality',text}));
  for (const sign of [1, -1]) {
    const group = drivers.filter(r => r.change! * sign > 0);
    if (!group.length) continue;
    const total = group.reduce((s,r) => s + r.change!,0);
    findings.push({ id: 'impact:'+sign+':'+group[0].name, group:'impact',
      text: `可比品种${sign > 0 ? '增支' : '减支'}合计 ${money(Math.abs(total))}，主要来源为${group[0].name}（${signedMoney(group[0].change!)}）。` });
  }
  if (drivers.some(r => r.change! > 0) && drivers.some(r => r.change! < 0))
    findings.push({id:'offset', group:'impact',text:'增支与减支相互抵消，可比品种净变化 '+signedMoney(drivers.reduce((sum,r)=>sum+r.change!,0))+'。'});
  if (primary?.averageEffect != null && primary.volumeEffect != null)
    findings.push({id:'driver:'+primary.name,group:'driver',text:primary.name+'用量影响 '+signedMoney(primary.volumeEffect)+'，平均综合成本影响 '+signedMoney(primary.averageEffect)+'。具体原因须核对两期用量和账单。'});
  const diagnosis: CostDiagnosis = {
    findings, status: !recorded.length ? 'insufficient' : complete && attribution.decomposed === rows.length && !dataState && !issues.length ? 'complete' : 'partial',
    analysisContext: { period: snapshot.period, scope: snapshot.scope, currentStatus: snapshot.currentStatus, baselineStatus: snapshot.baselineStatus },
    summary, coverage: [coverage,snapshot.coverageNote].filter(Boolean).join(" "), currentTotal, previousTotal, change, rate,
    dataState: dataState ? `模拟数据分析 · ${dataState}` : '模拟数据分析',
    baseline: snapshot.baseline, production: snapshot.reportEvidence?.production?.output ?? snapshot.production, reportEvidence: snapshot.reportEvidence, attribution,
    rows: [...drivers, ...rows.filter((row) => !drivers.includes(row))], strategies,
    checks, allocationImpact,
    recommendations: strategies.map((item) => item.title + '。' + item.measure),
    limitations: ['平均综合成本包含台账已记录的各类费用，合同价格与具体计费原因须按账单分项核实。',
      '节省金额须具备可比运行基线、可调整用量及适用计费条件。',
      '生产关联以企业总产量为参照，单位产量用量变化可能包含产品结构、设备工况及其他用能影响。'],
  };
  for (const opportunity of costOpportunities(diagnosis)) {
    findings.push({id:'opportunity:'+opportunity.energy+':'+opportunity.direction,group:'opportunity',text:opportunity.title+'。'+opportunity.verification});
  }
  return diagnosis;
}

export function answerCost(snapshot: CostSnapshot, result: CostDiagnosis, question: string, history: string[]) {
  const requestedPeriods = [...question.matchAll(/(\d{4})\s*年\s*(\d{1,2})\s*月/g)]
    .map((match) => `${match[1]} 年 ${Number(match[2])} 月`);
  const normalizedPeriod = (period: string | null) => period?.replace(/\s/g, '');
  if (requestedPeriods.some((period) => normalizedPeriod(period) !== normalizedPeriod(snapshot.period) && normalizedPeriod(period) !== normalizedPeriod(snapshot.baseline))) {
    return `当前分析期间为 ${snapshot.period}，请先在业务页面应用所需月份，再打开助手查看。`;
  }
  const activeYear = Number(snapshot.period.match(/(\d{4})/)?.[1]);
  const queriedYears = [...question.matchAll(/(\d{4})\s*年/g)].map((match) => Number(match[1]));
  const queriedMonths = [...question.matchAll(/(?:^|\D)(1[0-2]|[1-9])\s*月/g)].map((match) => Number(match[1]));
  const knownMonths = [snapshot.period, snapshot.baseline].flatMap((period) => {
    const match = period?.match(/(\d{4})\s*年\s*(\d{1,2})\s*月/);
    return match ? [{ year: Number(match[1]), month: Number(match[2]) }] : [];
  });
  if ((!requestedPeriods.length && queriedYears.some((year) => year !== activeYear))
    || queriedMonths.some((month) => !knownMonths.some((period) => period.month === month))) {
    return `当前可核对 ${snapshot.period}${snapshot.baseline ? '及基期 ' + snapshot.baseline : ''}。请在页面应用所需期间后再分析。`;
  }
  const mentions = (text: string) => result.rows.filter((row) => text.toLowerCase().includes(row.name.toLowerCase())
    || (row.name === '电力' && /电费|用电|电价/.test(text))
    || (row.name === '天然气' && /气费|用气|气价/.test(text)) || (row.name === '原煤' && /煤耗|煤费|煤价/.test(text)));
  const direct = mentions(question);
  const selected = direct.length ? direct : /^(那|再|它|这个|为什么|怎么|如何|这些)/.test(question)
    ? [...history].reverse().map(mentions).find((rows) => rows.length) ?? [] : [];
  const opportunities = costOpportunities(result);
  const targeted = opportunities.find((item) => question.includes(`请针对「${item.title}」`));
  if (targeted) {
    const row = result.rows.find((item) => item.name === targeted.energy)!;
    return `${snapshot.scope}，${snapshot.period}，${targeted.title}（${targeted.status}）。${costRowJudgement(row, result)}`
      + `候选措施：${targeted.measure}需补充${targeted.requirements}。${targeted.verification}${targeted.constraint}潜在降本收益待评估，关联费用变化不是可节省金额。`;
  }
  if (/车间|锅炉|动力中心|具体产品|某产品|产品[A-Za-z0-9]/.test(question) || (/产品/.test(question) && !/单位产量|产量|强度|产品结构/.test(question))) {
    return `当前只能比较企业层面的能源费用。要归属到车间或产品，还需要对应的分表和业务量数据。${snapshot.allocationGaps.join('')}`;
  }
  if (/优化|降本|收益|节省|能省|省钱|策略|机会|峰谷|移峰/.test(question) && costPeriodState(result).future) {
    const relevant = opportunities.filter((item) => !selected.length || selected.some((row) => row.name === item.energy));
    return '本期尚未开始。以下仅供核对，收益待评估。' + (relevant.length
      ? relevant.map((item) => `\n${item.title}（${item.status}）。${item.evidence}${item.measure}需补充${item.requirements}，期间结束后用完整实绩复核。`).join('')
      : '相关记录不足以提出可验证的优化方向。请先核对两期费用、用量和产量记录。');
  }
  if (/能省|节省|收益|省钱/.test(question)) {
    const relevant = opportunities.filter((item) => !selected.length || selected.some((row) => row.name === item.energy));
    return '潜在降本收益待评估，不能把费用增量或单位产量用量参照影响直接当成可节省金额。'
      + (relevant.length ? relevant.map((item) => `${item.title}需补充${item.requirements}。${item.verification}`).join('')
        : '需要两期同口径账单、适用的合同计费规则、可比运行基线与可调整用量记录。');
  }
  if (selected.length > 1) return `可按能源分别核查，请指定一个品种（${selected.map((item) => item.name).join('、')}）。`;
  const row = selected[0];
  if (!row && /产量|强度|产品结构/.test(question)) {
    const linked = result.rows.filter((item) => item.productionEffect);
    return linked.length ? costBusinessState(result) + '。' + linked.map((item) => `${item.name}：产量变化参照影响 ${signedMoney(item.productionEffect!.scale)}，单位产量用量变化参照影响 ${signedMoney(item.productionEffect!.intensity)}。`).join(' ')
      + '以上按基期平均综合成本计算，产品结构和运行原因需另行核实，不代表可实现收益。'
      : '当前缺少两期同口径产量、用量或费用，暂不能分解生产因素影响。';
  }
  if (row) {
    if (/产量|强度|产品结构/.test(question)) {
      const effect = row.productionEffect;
      return effect && result.production
        ? `${costBusinessState(result)}。${row.name}用量影响 ${signedMoney(row.volumeEffect!)}，其中产量变化参照影响 ${signedMoney(effect.scale)}，单位产量用量变化参照影响 ${signedMoney(effect.intensity)}。产量 ${result.production.previous} → ${result.production.current} ${result.production.unit}；产品结构和运行原因尚待核实，不能将强度影响直接当成可节省金额。`
        : `${row.name}尚缺两期同口径产量、用量或费用，暂不能分解生产因素影响。`;
    }
    if (/优化|降本|峰谷|移峰/.test(question)) {
      const relevant = opportunities.filter((item) => item.energy === row.name);
      return relevant.length ? relevant.map((item) => `${item.title}（${item.status}）：${item.evidence}${item.measure}需补充${item.requirements}。${item.constraint}`).join('\n')
        : `${row.name}尚未识别证据充分的可控降本对象。${costRowJudgement(row, result)}`;
    }
    if (/怎么查|如何核查|建议|策略|机会/.test(question)) {
      const strategy = result.strategies.find((item) => item.object === `企业${row.name}`);
      if (strategy) return `${strategy.title}。${strategy.measure}${strategy.evidence}${strategy.condition}`;
      const check = result.checks.find((item) => item.object === row.name);
      if (check) return `建议先核对${check.object}数据。${check.action}`;
    }
    if (row.current.cost === null) return `${snapshot.period}${row.name}缺少已填报成本记录。`;
    const cost = `${costBusinessState(result)}。${snapshot.period}${row.name}已录入费用 ${money(row.current.cost)}。${row.change === null
      ? (snapshot.baseline ? '当前缺少可比基期。' : '切换到月度可查看费用环比。')
      : `${snapshot.baseline}费用 ${money(row.previous!.cost!)}，两期变化 ${signedMoney(row.change)}。`}`;
    if (row.volumeEffect === null || row.averageEffect === null) return cost + (row.unexplained === null
      ? '取得两期同口径费用及用量后可分解。'
      : `${row.volumeEffect === null ? '' : `已可计算用量影响 ${signedMoney(row.volumeEffect)}。`}暂无法归入分项的金额为 ${signedMoney(row.unexplained)}，需核实两期同口径用量与计费条件。`);
    const previous = row.previous!;
    const ratio = `${previous.quantity?.toLocaleString('zh-CN')} → ${row.current.quantity?.toLocaleString('zh-CN')} ${row.unit}，平均综合成本 ${row.previousAverage?.toFixed(4)} → ${row.currentAverage?.toFixed(4)} 元/${row.unit}。`;
    return cost + ratio
      + `用量影响 ${signedMoney(row.volumeEffect)}，平均综合成本影响 ${signedMoney(row.averageEffect)}，未解释金额 ${signedMoney(row.unexplained ?? 0)}。计费原因需结合账单核实。`;
  }
  if (/优化|降本|建议|策略|机会/.test(question)) return opportunities.length
    ? opportunities.map((item) => `${item.title}（${item.priority}，${item.status}）。${item.evidence}${item.measure}需补充${item.requirements}。收益待评估。`).join('\n')
    : costOverallJudgement(result, opportunities).summary;
  if (/怎么查|核查/.test(question)) return result.checks[0] ? `建议先核对${result.checks[0].object}。${result.checks[0].action}` : '建议先补齐同一统计范围内两期的费用和用量。';
  return costBusinessState(result) + '。' + costOverallJudgement(result).summary;
}
