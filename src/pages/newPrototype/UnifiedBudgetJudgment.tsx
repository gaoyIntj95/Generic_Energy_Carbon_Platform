import { budgetAmount, budgetPercent, type BudgetDiagnosis, type BudgetInput } from '../../modules/energy-efficiency/budgetAnalysis';
import type { AssistantOpeningState } from './AssistantOpening';

export interface JointJudgmentSide {
  kind: 'energy' | 'carbon'; diagnosis?: BudgetDiagnosis; opening?: AssistantOpeningState;
  input: BudgetInput;
  modelConfigured?: boolean;
  error?: string; onRetry: () => void;
}
export function jointEvidence(energy?: JointJudgmentSide, carbon?: JointJudgmentSide) {
  const e = energy?.input, c = carbon?.input;
  const eResult = energy?.diagnosis, cResult = carbon?.diagnosis;
  if (e?.kind !== 'energy' || c?.kind !== 'carbon' || !eResult || !cResult || !e.comparable
    || !e.scopeId || e.scopeId !== c.scopeId || e.year !== c.year || eResult.scope !== cResult.scope
    || eResult.cutoff !== cResult.cutoff || eResult.budget.firstMissingMonth !== null || cResult.budget.firstMissingMonth !== null) return;

  const months = eResult.budget.actual.length;
  if (!months || months !== cResult.budget.actual.length || months !== e.closedMonths || months !== c.closedMonths) return;
  const candidates = (cResult.carbonMonthly?.activities ?? []).flatMap(row => {
    const source = c.monthly?.activitySources?.find(item => item.id === row.id);
    const factor = e.physical?.rows.find(item => item.id === row.id);
    const current = e.energySeries.filter(item => item.id === row.id);
    const prior = e.previousEnergySeries.filter(item => item.id === row.id);
    if (!source?.activity || !row.activity || !factor || factor.unit !== source.activity.unit || factor.carbonRate !== source.activity.rate
      || factor.energyRate == null || factor.energyRate <= 0 || current.length !== 1 || prior.length !== 1) return [];
    const rate = factor.energyRate;
    const totals = [[current[0].months, source.activity.actual], [prior[0].months, source.activity.previous]].map(([folded, activity]) => {
      const amounts = folded.slice(0, months);
      return amounts.length === months && amounts.every((value, i) => value != null && Number.isFinite(value) && Number.isFinite(activity[i])
        && Math.abs(value - activity[i]! * rate) < 0.005) ? amounts.reduce<number>((sum, value) => sum + value!, 0) : null;
    });
    const [used, previous] = totals;
    if (used === null || previous === null || used - previous < 0.005 || row.current - row.previous < 0.005) return [];
    return [{name:row.name, energyChange:used - previous, carbonChange:row.current - row.previous}];
  });
  const linked = candidates.sort((a,b) => b.carbonChange - a.carbonChange)[0];
  if (!linked) return;
  const period = e.year + '年' + (months === 1 ? '1月' : '1—' + months + '月');
  return { ...linked, period };
}

const names = { energy: '用能', carbon: '碳排放' };

export function summarizeUnifiedBudget(sides: JointJudgmentSide[]): {title:string; evidence:string; action:string; actionTitle?:string} {
  const energy = sides.find(side => side.kind === 'energy');
  const carbon = sides.find(side => side.kind === 'carbon');
  const e = energy?.diagnosis;
  const c = carbon?.diagnosis;
  if (e && c && (energy.input.scopeId !== carbon.input.scopeId || e.scope !== c.scope || e.year !== c.year || e.cutoff !== c.cutoff)) {
    return { title: '先对齐能碳分析范围', evidence: '两项预算的组织或统计期间不一致。', action: '请按同一组织、年度及数据截止时间重新分析，再比较年度风险。' };
  }
  const linked = jointEvidence(energy, carbon);
  const comparable = sides.flatMap(side => {
    const d = side.diagnosis;
    if (!d || !d.budget.target || d.budget.conditional) return [];
    const { budget } = d;
    const gap = budget.gap ?? budget.actualOver;
    return gap === null ? [] : [{ side, budget, gap, rate: 100 + gap / d.budget.target * 100 }];
  }).sort((a, b) => Number(b.budget.actualOver !== null) - Number(a.budget.actualOver !== null) || b.rate - a.rate);
  const focus = comparable[0];
  const amount = (value: number, unit: string) => budgetAmount(value) + ' ' + unit;

  if (focus && focus.gap > 0) {
    const { side, budget, gap } = focus;
    const recordedOver = budget.actualOver;
    const achieved = recordedOver !== null || budget.complete;
    const lead = names[side.kind];
    const other = comparable.find(item => item.side !== side);
    const comparison = other ? `${names[other.side.kind]}预算${other.gap > 0 ? '也有超额压力' : other.gap === 0 ? '与目标持平' : '仍有余量'}。` : '';
    const action = budget.complete ? '请复核超额的来源，并用全年实绩校准下一年度预算。'
      : recordedOver !== null ? '优先复核已发生的超额，按剩余月份控制新增量。'
        : budget.available !== null
          ? `按最新排产复核剩余月份需求。若需求仍高于剩余可用预算（${amount(budget.available, budget.unit)}），再试算年内可落实的措施能缩小多少缺口。`
          : '按最新排产复核剩余月份需求，再试算可在年内落实的措施。';
    return { title: `${lead}${achieved ? '已' : '预计'}超预算`, actionTitle: `优先管控${lead}预算`, evidence: `${lead}${achieved ? '已' : '预计'}超预算 ${amount(recordedOver ?? gap, budget.unit)}。${comparison}`, action };
  }

  const restricted = sides.find(side => side.diagnosis && !comparable.some(item => item.side === side));
  if (restricted?.diagnosis) {
    const d = restricted.diagnosis;
    const label = names[restricted.kind];
    const { budget } = d;
    const targetMissing = budget.target === null || budget.target === 0;
    const scopeUnknown = restricted.kind === 'carbon' && budget.carbonScope === 'unknown';
    const next = targetMissing ? '请预算负责人核实并保存同范围的年度目标。'
      : scopeUnknown ? '先在碳排放预算管理的「调整目标」中核对目标覆盖的排放来源，再判断是否需要压减。'
        : budget.missingSourceNames?.length ? `先补齐${budget.missingSourceNames.join('、')}的活动量及排放因子，再比较年度目标。`
          : budget.firstMissingMonth !== null ? `先补齐${budget.firstMissingMonth}月起缺失的统计数据，再比较年度目标。`
            : budget.conditional ? '先核对折标系数和预算覆盖的能源品种，再判断全年差额。'
              : '先补齐与目标同范围的统计数据，再判断全年差额。';
    const headline = targetMissing ? `先核实${label}年度目标` : scopeUnknown ? '先核对碳预算范围' : `先补齐${label}预算比较依据`;
    const estimate = budget.yearEnd === null ? '' : `${label}全年估算为 ${amount(budget.yearEnd, budget.unit)}，仍需补齐比较条件。`;
    return { title: headline, evidence: estimate, action: next, actionTitle: headline };
  }

  if (focus && comparable.length === sides.length && comparable.length === 2) {
    const { side, budget, gap, rate } = focus;
    const name = names[side.kind];
    const complete = comparable.every(item => item.budget.complete);
    if (complete) {
      return { title: '能碳预算年终复盘', evidence: `两项全年结果均未超预算，${name}预算执行率较高，为 ${budgetPercent(rate)}。`, action: '优先用这项实绩复核下一年度的产量和消耗假设。' };
    }
    const buffer = gap === 0 ? '当前用尽预算空间' : `尚有 ${amount(-gap, budget.unit)} 的余量`;
    const energyReview = e?.budget.status === '预计余量较大';
    const action = linked ? `先核对${linked.name}台账及后续排产。若排产有变，按新计划复算两项预算差额，再决定优先管控哪一侧。` : '先以最新排产复算两项预算差额，优先跟踪余量更紧的一侧。';
    return { title: '能碳预计均在预算内',
      evidence: (energyReview ? '用能预算余量较大，宜复核编制时采用的产量和单位能耗。' : '') + `${name}预算执行率较高，${buffer}，需随最新排产跟踪。`,
      action: linked ? '核对'+linked.name+'台账和最新排产，再复算两项预算差额。' : action, actionTitle: '跟踪'+name+'预算余量' };
  }

  const unavailable = sides.find(side => !side.diagnosis);
  const label = unavailable ? names[unavailable.kind] : '能碳';
  return { title: `等待${label}预算结果`, evidence: `${label}预算结果暂不可用。`, action: '请重新读取后再判断两项预算的管控重点，当前可用结果可在上方查看。' };
}
