import { displayMetric } from '../../src/modules/energy-efficiency/balanceDisplay.ts';
import { balanceAllocationRows, isApplicableBenchmark, type BalanceFacts, type BalanceHighlight, type BalanceIntensity, type BalanceObjectFacts, type BalanceReportFinding } from '../../src/modules/energy-efficiency/balanceAiContract.ts';
import { allocationFinding, buildAnnualComparison, consumptionFinding, intensityFinding } from './diagnosis.ts';
import { analyzeConsumptionMonths } from '../../src/mocks/energyConsumptionFluctuation.ts';

type Finding = BalanceReportFinding & Required<Pick<BalanceReportFinding, 'findingId' | 'category' | 'level' | 'impact'>>;
type Entry = { objectId: string; object: string; finding: Finding };
const order = { boundary: 0, benchmark: 1, intensity: 2, allocation: 3, consumption: 4 };
const fmt = (n: number) => Number(n.toFixed(3)).toLocaleString('zh-CN');
const change = (n: number, base: number) => base > 0 ? (n - base) / base * 100 : null;
const meets = (n: number | null, threshold: number) => n !== null && n >= threshold - 1e-10;
const valid = (p?: BalanceIntensity['months'][number]) => p && Number.isFinite(p.energy) && Number.isFinite(p.output) && p.energy >= 0 && p.output > 0 ? p : undefined;

function simple(title: string, judgement: string, action: string, sourceIds: string[]): BalanceReportFinding {
  return { title, judgement, action, sourceIds, facts: [judgement], owner: '能源管理人员', priority: 'follow-up',
    verification: '对齐指标、计量范围及期间后复算，并与来源记录逐项核对。', limitation: '台账变化的现场原因待核实。', method: [] };
}

function intensityRule(facts: BalanceFacts, object: BalanceObjectFacts, metric: BalanceIntensity): Finding | undefined {
  const annual = facts.period.grain === 'year';
  const m = facts.period.month;
  const previous = metric.annualBaseline?.months ?? [];
  const annualData = annual ? buildAnnualComparison({ ...facts, objects: [{ ...object, intensity: metric }] }) : undefined;
  const uniquePoint = (points: BalanceIntensity['months'], month: number) => {
    const matches = points.filter(point => point.month === month);
    return matches.length === 1 ? valid(matches[0]) : undefined;
  };
  const point = (offset: number) => offset > 0 ? uniquePoint(metric.months, offset) : uniquePoint(previous, offset + 12);
  const current = annual ? annualData?.current : point(m);
  if (!current) return;
  const base = annual ? annualData?.previous : point(m - 1);
  const intensity = (p: typeof base) => p && p.output > 0 ? p.energy / p.output : null;
  const comparable = (a: typeof base, b: typeof base) => a && b && ('basisVersion' in a ? a.basisVersion : undefined) === ('basisVersion' in b ? b.basisVersion : undefined);
  const rate = (a: typeof base, b: typeof base) => {
    if (!comparable(a,b)) return null;
    const x = intensity(a), y = intensity(b);
    return x !== null && y !== null ? change(x, y) : null;
  };
  const pairs = [{ name: annual ? '年度同期' : '环比', base, delta: rate(current, base),
    previous: annual ? null : rate(base, point(m - 2)) }];
  if (!annual) {
    const lastYear = (month: number) => uniquePoint(previous, month);
    pairs.push({ name: '同比', base: lastYear(m), delta: rate(current, lastYear(m)), previous: rate(point(m - 1), lastYear(m - 1)) });
  }
  const reverse = facts.analysisRules?.reverseChange;
  const candidates = pairs.flatMap(p => {
    if (!p.base || !comparable(current,p.base)) return [];
    const q = change(current.output, p.base.output), e = change(current.energy, p.base.energy);
    const opposite = q !== null && q < 0 && e !== null && e > 0;
    const special = reverse && reverse.outputDropPercent > 0 && reverse.energyRisePercent > 0 && opposite && meets(-q, reverse.outputDropPercent) && meets(e, reverse.energyRisePercent);
    const level = meets(p.delta, 15) ? 2 : ((meets(p.delta, 8) && meets(p.previous, 8)) || special) ? 3 : 4;
    if (level === 4 && !opposite && !p.delta) return [];
    return [{ ...p, base: p.base, q, e, level: level as 2 | 3 | 4 }];
  }).sort((a,b) => a.level-b.level || (b.delta ?? 0)-(a.delta ?? 0));
  const selected = candidates[0];
  if (!selected) return;
  const { level, delta, q, e } = selected;
  const label = delta === null ? '变化' : delta < 0 ? '改善' : '上升';
  const title = metric.name + label;
  const judgement = metric.name + selected.name + (delta === null ? '基期为零，变化率不可计算' : '变化 ' + displayMetric(delta,'%')) + '。';
  const report = simple(title, judgement, '核对同一期间的业务量、能源用量及运行记录。', metric.sourceIds);
  const tce = metric.unit.startsWith('tce/');
  if (tce && !annual && selected.name === '环比' && m > 1) {
    const detail = intensityFinding({ ...object, intensity: metric }, m);
    if (detail) Object.assign(report, detail.report);
  }
  const metrics = [{ label: metric.denominatorName + selected.name + '变化', value: q, unit: '%' }, { label: tce ? '综合能耗变化' : '指标分子变化', value: e, unit: '%' },
    { label: metric.name + '变化', value: delta, unit: '%' }];
  const baseline = selected.base;
  const scale = (current.output-baseline.output)*baseline.energy/baseline.output;
  const net = current.energy-baseline.energy;
  if (tce) report.bars = { title: selected.name + '规模与强度贡献', unit: 'tce', rows: [{ label:'规模贡献',value:scale },{ label:'强度贡献',value:net-scale },{ label:'净变化',value:net }] };
  return { ...report, title, judgement, metrics, triggerBasis: annual ? 'annual-comparable' : selected.name === '环比' ? 'previous-month' : 'prior-year',
    findingId: JSON.stringify([object.id,'intensity',metric.metricId ?? metric.name]), category:'intensity', level,
    impact: Math.abs(delta ?? 0), duration: meets(selected.previous,8) ? 2 : 1, sourceIds: [...new Set([...report.sourceIds,...(metric.annualBaseline?.sourceIds ?? [])])] };
}

export function evaluateBalance(facts: BalanceFacts) {
  const entries: Entry[] = [];
  const add = (id: string, name: string, finding: Finding) => {
    entries.push({ objectId:id, object:name, finding:{...finding, priority:finding.level <= 2 ? 'first':'follow-up'} });
  };
  for (const obj of facts.objects.filter(o => o.kind === '一级用能单元' && facts.periodState !== 'future')) {
    const blocked = new Set(obj.blockers?.map(b => b.metricId));
    const blockers = [...(obj.blockers ?? [])];
    for (const metric of obj.intensityMetrics ?? (obj.intensity ? [obj.intensity] : [])) {
      const current = metric.months.find(p=>p.month === facts.period.month);
      const base = facts.period.month === 1 ? metric.annualBaseline?.months.find(p=>p.month===12) : metric.months.find(p=>p.month===facts.period.month-1);
      if (facts.period.grain === 'month' && current && base && current.basisVersion !== base.basisVersion && !blocked.has(metric.metricId ?? metric.name)) {
        blockers.push({metricId:metric.metricId ?? metric.name,reason:metric.name+'环比两期统计边界版本不一致'});
      }
    }
    for (const b of blockers) {
      add(obj.id,obj.name,{...simple('统计口径需核对',b.reason+'；受阻指标：'+b.metricId,'核对边界变更前后的计量及分母记录。',[]),
        category:'boundary',findingId:JSON.stringify([obj.id,'boundary',b.metricId]),level:1,impact:0});
    }
    for (const metric of obj.intensityMetrics ?? (obj.intensity ? [obj.intensity] : [])) {
      if (blocked.has(metric.metricId ?? metric.name)) continue;
      const finding = intensityRule(facts,obj,metric);
      if (finding) add(obj.id,obj.name,finding);
    }
    for (const b of obj.benchmarks ?? []) {
      if (blocked.has(b.id) || !b.sourceIds.length || !Number.isFinite(b.actual) || !Number.isFinite(b.target) || b.target <= 0 || !isApplicableBenchmark(facts, b)) continue;
      const deviation = (b.actual-b.target)/b.target*100*(b.direction==='low'?1:-1);
      if (!meets(deviation,8)) continue;
      const title = b.name+'对标偏离';
      const source = b.sourceLabel ?? '企业目标';
      add(obj.id,obj.name,{...simple(title,'较适用'+source+'不利偏差 '+fmt(deviation)+'%。','核对企业目标、指标及适用期间。',b.sourceIds),
        findingId:JSON.stringify([obj.id,'benchmark',b.id]),category:'benchmark',triggerBasis:'target',level:meets(deviation,15)?2:3,impact:deviation,
        metrics:[{label:'实际值',value:b.actual,unit:b.unit},{label:source,value:b.target,unit:b.unit},{label:'不利偏差',value:deviation,unit:'%'}],
        bars:{title:b.name+'实际与目标',unit:b.unit,rows:[{label:'实际',value:b.actual},{label:'目标',value:b.target}]}});
    }
    for (const energy of obj.consumption) {
      const profile = analyzeConsumptionMonths(energy.months.filter(p=>facts.period.grain==='year'||p.month<=facts.period.month));
      for (const status of ['偏高','偏低']) {
        const hits = profile.months.filter(p=>p.status===status && (facts.period.grain==='year'||p.month===facts.period.month)).sort((a,b)=>Math.abs(b.deviation!)-Math.abs(a.deviation!) || a.month-b.month);
        const peak = hits[0];
        if (!peak) continue;
        const sources = {...obj,consumption:[{...energy,months:profile.months}]};
        const detail = consumptionFinding(sources,{energyTypeName:energy.name,month:peak.month},facts.period.grain==='year');
        if (!detail) continue;
        const months = hits.map(p=>p.month).sort((a,b)=>a-b);
        const validMonths = profile.months.filter(p=>p.closed && p.physicalAmount!==null && p.standardCoalAmount!==null);
        add(obj.id,obj.name,{...detail.report,title:energy.name+'消费'+status, judgement:months.join('、')+' 月'+energy.name+'消费'+status+'。'+detail.report.judgement,
          category:'consumption',triggerBasis:'valid-month-average',level:3,impact:Math.abs(peak.deviation!),duration:hits.length,findingId:JSON.stringify([obj.id,'consumption',energy.energyTypeId,status]),affectedMonths:months,
          metrics:[{label:peak.month+' 月用量',value:peak.physicalAmount,unit:energy.unit},{label:'有效月均值（含被检月）',value:validMonths.reduce((a,p)=>a+p.physicalAmount!,0)/validMonths.length,unit:energy.unit},{label:'相对均值偏差',value:peak.deviation,unit:'%'}]});
      }
    }
  }
  for (const row of balanceAllocationRows(facts)) {
    if (!row.sourceIds.length) continue;
    const scoped = {...facts,annualAllocations:facts.annualAllocations?.filter(r=>r.energyTypeId===row.energyTypeId),
      allocations:facts.allocations.map(p=>({...p,rows:p.rows.filter(r=>r.energyTypeId===row.energyTypeId)}))};
    const detail = allocationFinding(scoped);
    if (!detail || facts.periodState==='future') continue;
    const gap = row.unallocated-row.overAllocated, available = row.distributed+gap;
    const percent = available>0 ? Math.abs(gap)/available*100 : null;
    const limit = facts.analysisRules?.allocationPercent;
    add('enterprise','全企业',{...detail.report,title:row.name+(gap>0?'待分配':'超分配'),category:'allocation',triggerBasis:'allocation',
      level:limit!==undefined && limit>0 && meets(percent,limit) ? 3:4,impact:Math.max(row.unallocatedTce,row.overAllocatedTce),
      findingId:JSON.stringify(['enterprise','allocation',row.energyTypeId]),metrics:[{label:'可分配量',value:available,unit:row.unit},{label:'已分配量',value:row.distributed,unit:row.unit},{label:'分配差额',value:gap,unit:row.unit}],
      bars:{title:row.name+'能源分配',unit:row.unit,rows:[{label:'可分配量',value:available},{label:'已分配量',value:row.distributed}]}});
  }
  entries.sort((a,b)=>a.finding.level-b.finding.level || order[a.finding.category]-order[b.finding.category] || b.finding.impact-a.finding.impact ||
    (b.finding.duration??1)-(a.finding.duration??1) || a.finding.findingId.localeCompare(b.finding.findingId,'en'));
  const observations = entries.filter(e=>e.finding.level===4);
  const actionable = entries.filter(e=>e.finding.level<4);
  const groups = new Map<string,BalanceHighlight>();
  for (const {objectId,object,finding} of actionable) {
    let group = groups.get(objectId);
    if (!group) {
      group = {objectId,object,issue:finding.title,summary:finding.judgement,conclusion:finding.judgement,evidence:finding.facts.join(' '),limitation:finding.limitation,action:finding.action,reportFindings:[]};
      groups.set(objectId,group);
    }
    group.reportFindings!.push(finding);
  }
  return { highlights:[...groups.values()],observations,primaryFindingId:actionable[0]?.finding.findingId,findingCount:actionable.length };
}
