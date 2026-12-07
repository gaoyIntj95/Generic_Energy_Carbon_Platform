import type { ComponentProps } from 'react';
import { budgetAmount, budgetPercent, type BudgetDiagnosis, type BudgetInput, type BudgetJudgmentSource } from '../../modules/energy-efficiency/budgetAnalysis';
import { budgetUnitCoverage, reviewAnnualBudget } from '../../modules/energy-efficiency/budgetReview';
import { combinedBudgetFindings } from '../../modules/energy-efficiency/unifiedBudget';
import { BalanceDrawerIcon } from './BalanceDrawerIcon';
import { jointEvidence, type JointJudgmentSide } from './UnifiedBudgetJudgment';
import css from './UnifiedBudgetOverview.module.css';

type Side = { diagnosis?: BudgetDiagnosis; snapshot: { units: BudgetInput[] } };
type Finding = ReturnType<typeof combinedBudgetFindings>['risks'][number];
type AcceptedInsight = {
  title: string; detail: string; refs: string[]; kind: BudgetDiagnosis['kind'];
  sources: BudgetJudgmentSource[]; limitation?: string;
};
type Card = {
  title: string; category: string; icon: ComponentProps<typeof BalanceDrawerIcon>['name'];
  tone: 'energy' | 'carbon' | 'shared'; evidence: { label: string; value: string }[];
  analysis: string; action: string; limitation?: string; refs: string[];
};

const presentations = [
  { match: /年度预算余量较大$/, category: '预算编制', icon: 'target', action: '核查年度预算编制依据' },
  { match: /年度预算已超出|预测年度超预算|已覆盖来源预计超过目标|覆盖估算高于年度预算/, category: '预算执行', icon: 'alert', action: '按缺口评估可执行方案' },
  { match: /预测接近预算预警线$/, category: '预算执行', icon: 'shield', action: '更新剩余月份预测' },
  { match: /同期预算执行超偏$/, category: '同期偏差', icon: 'chart', action: '核对同期预算偏差' },
  { match: /月度预算尚未配置$/, category: '预算配置', icon: 'calendar', action: '核对同期比较条件' },
  { match: /分单元预算尚未配置|部分用能单元未配置预算/, category: '预算配置', icon: 'distribution', action: '确认分单元管控范围' },
  { match: /零预算待核实$/, category: '目标核查', icon: 'target', action: '确认零预算的适用范围' },
  { match: /预算待配置$/, category: '目标核查', icon: 'target', action: '补齐年度预算目标' },
  { match: /排放估算覆盖范围有限|缺少月度核算依据|碳预算执行情况待核对/, category: '分析范围', icon: 'search', action: '核实碳预算范围及数据' },
  { match: /折标与预算口径待核对|月度消费记录不完整|数据不足/, category: '数据核查', icon: 'database', action: '更新预算统计依据' },
] satisfies { match: RegExp; category: string; icon: Card['icon']; action: string }[];

function evidenceFor(finding: Finding, sides: Side[]) {
  return finding.refs.flatMap(ref => {
    const side = sides.find(item => item.diagnosis?.kind === ref.kind);
    if (!side?.diagnosis) return [];
    const d = side.diagnosis;
    const review = reviewAnnualBudget(d, { kind: 'baseline', pending: false });
    const name = d.kind === 'energy' ? '用能' : '碳排放';
    if (finding.title.endsWith('年度预算余量较大') && review.rate !== null) {
      return [{ label: '预计年末余量占年度预算', value: budgetPercent(100-review.rate) }];
    }
    if (/年度预算已超出/.test(finding.title) && review.actualOver > 0) {
      return [{ label: '已记录实绩超额', value: budgetAmount(review.actualOver)+' '+d.budget.unit }];
    }
    if (/预测年度超预算|已覆盖来源预计超过目标|覆盖估算高于年度预算/.test(finding.title)) {
      const gap = review.estimatedDifference ?? review.gap;
      if (gap !== null) return [{ label: review.gap === null ? '覆盖来源估算超出目标' : '预计超额', value: budgetAmount(gap)+' '+d.budget.unit }];
    }
    if (finding.title.endsWith('预测接近预算预警线') && review.rate !== null) {
      return [{ label: '预计预算执行率', value: budgetPercent(review.rate) }];
    }
    if (/分单元预算尚未配置|部分用能单元未配置预算/.test(finding.title)) {
      const coverage = budgetUnitCoverage(d, side.snapshot.units);
      return [{ label: '待核对独立目标的用能单元', value: coverage.missing.length+' / '+coverage.total+' 个' }];
    }
    if (/同期预算执行超偏$/.test(finding.title) && review.periodVariance !== null) {
      return [{ label: '同期实际减预算', value: budgetAmount(review.periodVariance)+' '+d.budget.unit }];
    }
    return [{ label: '重点核查对象', value: finding.title.endsWith('月度预算尚未配置') ? '月度预算' : name+'预算依据' }];
  }).filter((item,index,items) => items.findIndex(other => other.label===item.label && other.value===item.value)===index);
}

function ruleCards(sides: Side[]) {
  const findings = combinedBudgetFindings(sides);
  return findings.risks.flatMap(finding => {
    const presentation = presentations.find(item => item.match.test(finding.title));
    if (!presentation) return [];
    const related = sides.filter(side => finding.refs.some(ref => ref.kind===side.diagnosis?.kind));
    const actions = related.flatMap(side => side.diagnosis
      ? reviewAnnualBudget(side.diagnosis, {kind:'baseline',pending:false}).actions : []);
    let action = actions.find(item => item.title===presentation.action)?.detail;
    if (/已覆盖来源预计超过目标|覆盖估算高于年度预算/.test(finding.title)) {
      action = actions.find(item => item.title==='补齐缺失排放来源并复核超额下限')?.detail ?? action;
    }
    if (finding.title.endsWith('月度预算尚未配置')) {
      action = '如需跟踪月度偏差，请按实际生产计划分解年度目标。';
    }
    if (/分单元预算尚未配置|部分用能单元未配置预算/.test(finding.title)) {
      action = '与预算负责人核对哪些单元需要独立目标，仅为纳入管控的单元配置预算。';
    }
    if (!action) return [];
    const kinds = new Set(finding.refs.map(ref => ref.kind));
    const tone = kinds.size===1 ? finding.refs[0].kind : 'shared';
    const limitation = finding.type==='分析限制' ? finding.refs.map(ref => ref.detail)
      .filter((value,index,items)=>items.indexOf(value)===index).join(' ') : undefined;
    return [{
      title:finding.title, category:presentation.category, icon:presentation.icon, tone,
      evidence:evidenceFor(finding,sides),
      analysis:finding.title.endsWith('年度预算余量较大')
        ? '当前基准预测与年度目标差距较大，需结合预算编制时采用的经营假设核查。'
        : finding.detail,
      action, limitation,
      refs:finding.refs.map(ref => ref.id),
    } satisfies Card];
  });
}

export function BudgetFindingCards({ sides, insights, judgments }: {
  sides: Side[]; insights: AcceptedInsight[]; judgments: JointJudgmentSide[];
}) {
  const cards: Card[] = ruleCards(sides);
  const linked = jointEvidence(judgments.find(side => side.kind==='energy'),judgments.find(side => side.kind==='carbon'));
  if (linked) {
    const firstConfiguration = cards.findIndex(card => card.category==='预算配置');
    const sourceId = judgments.find(side => side.kind==='carbon')?.diagnosis?.carbonMonthly?.activities
      ?.find(source => source.name===linked.name)?.id;
    cards.splice(firstConfiguration<0 ? cards.length : firstConfiguration,0,{
      title:linked.name+'用能与排放同比增加', category:'能源活动', icon:'fuel', tone:'shared',
      evidence:[
        {label:'同比用能增量',value:budgetAmount(linked.energyChange)+' tce'},
        {label:'同比排放增量',value:budgetAmount(linked.carbonChange)+' tCO₂e'},
      ],
      analysis:linked.period+'，同一能源活动的折标用能与同因子估算排放均高于上年同期。',
      action:'核对'+linked.name+'台账和最新排产，再复算两项预算差额。',
      refs:sourceId ? [sourceId] : [],
    });
  }
  for (const insight of insights) {
    const match = cards.find(card => card.tone===insight.kind && (
      card.title===insight.title.replace(/^(用能|碳排放) · /,'')
      || card.action===insight.detail
      || (card.category==='预算编制' && insight.refs.includes('TARGET_HISTORY'))
      || (card.category==='分析范围' && insight.refs.includes('CARBON_LIMIT'))
    ));
    if (match) {
      match.action = insight.detail;
      match.limitation = [...new Set([match.limitation,insight.limitation].filter(Boolean))].join(' ');
      match.refs = [...new Set([...match.refs,...insight.refs])];
      continue;
    }
    const duplicate = cards.find(card => card.action===insight.detail);
    if (duplicate) {
      duplicate.limitation = [...new Set([duplicate.limitation,insight.limitation].filter(Boolean))].join(' ');
      duplicate.refs = [...new Set([...duplicate.refs,...insight.refs])];
      continue;
    }
    const metrics = insight.sources.flatMap(source => source.metrics ?? []);
    const metric = metrics.find(item => Number.isFinite(item.value));
    const source = insight.sources[0];
    if (!metric && !source) continue;
    cards.push({
      title:insight.title.replace(/^(用能|碳排放) · /,''),
      category:'专业研判', icon:'idea', tone:insight.kind,
      evidence:metric ? [{label:metric.label,value:budgetAmount(metric.value)+' '+metric.unit}]
        : [{label:'重点核查对象',value:insight.kind==='energy'?'用能预算':'排放来源'}],
      analysis: metric ? [metric.object,metric.period,metric.benchmark].filter(Boolean).join(' · ')
        : source.label.split('。')[0]+'。',
      action:insight.detail, limitation:insight.limitation, refs:insight.refs,
    });
  }
  if (!sides.some(side => side.diagnosis)) return null;
  return <section className={css.findingAdvice} aria-label="关键发现与行动建议">
    <h4>关键发现与行动建议</h4>
    <div className={css.findingAdviceList}>
      {cards.map(card => <article className={css.findingAdviceCard} data-kind={card.tone} key={card.title} data-evidence={card.refs.join('|')}>
        <header>
          <span className={css.findingAdviceIcon}><BalanceDrawerIcon name={card.icon}/></span>
          <div><small>{card.category}</small><h5>{card.title}</h5></div>
          <dl>{card.evidence.map(item => <div key={item.label+item.value}><dt>{item.label}</dt><dd>{item.value}</dd></div>)}</dl>
        </header>
        <p className={css.findingAdviceAnalysis}>{card.analysis}</p>
        {card.limitation && card.limitation!==card.analysis && <p className={css.findingAdviceLimit}>{card.limitation}</p>}
        <div className={css.findingAdviceAction}><BalanceDrawerIcon name="tasks"/><b>行动建议</b><p>{card.action}</p></div>
      </article>)}
      {!cards.length && <p className={css.findingAdviceEmpty}>当前暂无证据充分的新增关键发现，可随实绩及计划更新继续分析。</p>}
    </div>
  </section>;
}
