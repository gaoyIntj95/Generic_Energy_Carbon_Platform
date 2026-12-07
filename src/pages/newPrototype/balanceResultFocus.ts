import type { BalanceDiagnosis, BalanceFacts, BalanceHighlight } from '../../modules/energy-efficiency/balanceAiContract';

const decomposition = (item: BalanceHighlight) => item.decomposition ?? item.reportFindings?.find((finding) => finding.decomposition)?.decomposition;
const rate = (current: number, previous: number) => previous > 0 ? (current / previous - 1) * 100 : null;

import { displayMetric } from '../../modules/energy-efficiency/balanceDisplay';
export { metricNumber, displayMetric } from '../../modules/energy-efficiency/balanceDisplay';

export function balanceResultFocus(diagnosis: BalanceDiagnosis, facts?: BalanceFacts) {
  const candidates = diagnosis.highlights.filter((item) => decomposition(item));
  const primary = diagnosis.findingCount !== undefined ? diagnosis.highlights[0] : candidates.sort((a, b) => Math.abs(decomposition(b)!.intensity) - Math.abs(decomposition(a)!.intensity))[0] ?? diagnosis.highlights[0];
  const lead = primary?.reportFindings?.[0];
  const data = diagnosis.findingCount !== undefined ? lead?.decomposition : primary && decomposition(primary);
  const annualComparison = diagnosis.findingCount === undefined ? diagnosis.annualComparison : undefined;
  const matches = facts?.objects.filter((item) => primary?.objectId
    ? item.id === primary.objectId
    : item.name === primary?.object) ?? [];
  const metric = matches.length === 1 ? matches[0].intensity : undefined;
  const current = annualComparison?.current ?? metric?.months.find((item) => item.month === data?.month);
  const previous = annualComparison?.previous ?? metric?.months.find((item) => item.month === data?.baseMonth);
  const denominator = annualComparison?.denominatorName ?? metric?.denominatorName ?? '业务量';
  const productBased = annualComparison?.productBased ?? metric?.productBased;
  const annualRange = diagnosis.annualComparison;
  const annualPeriod = annualRange && `${annualRange.year} 年与 ${annualRange.year - 1} 年同期 · ${annualRange.throughMonth === 12
    ? '全年' : annualRange.throughMonth === 1 ? '1 月' : `1–${annualRange.throughMonth} 月`}`;
  const lowerScale = metric?.productBased ? '减产' : '业务量下降';
  const annualTitle = facts?.period.grain === 'year' ? primary?.reportFindings?.[0]?.title : undefined;
  let title = primary ? `${primary.object}：${annualTitle ?? primary.issue}` : diagnosis.review?.status === 'checked'
    ? '已覆盖的检查项目未发现异常' : '本轮尚未形成异常判断';
  if (data) {
    const detail = data.scale < 0 && data.intensity > 0
      ? data.net >= 0 ? `强度上升，抵消了${lowerScale}带来的降耗` : `强度上升，削弱了${lowerScale}带来的降耗`
      : data.scale > 0 && data.intensity < 0 ? data.net > 0 ? '强度改善，抵消了部分规模增长带来的用能增量' : '强度改善，抵消了规模增长带来的用能增量'
        : data.scale > 0 && data.intensity > 0 ? '规模与强度共同推动能耗上升'
          : data.scale < 0 && data.intensity < 0 ? '规模下降与强度改善共同推动降耗'
            : '能耗变化可从规模与强度两方面解释';
    title = `${primary.object}的${detail}`;
  }
  const metrics = current && previous && current.output > 0 && previous.output > 0 ? [
    { label: `${denominator}变化`, value: rate(current.output, previous.output) },
    { label: '综合能耗变化', value: rate(current.energy, previous.energy) },
    { label: productBased ? '单位产品能耗变化' : '用能强度变化', value: rate(current.energy / current.output, previous.energy / previous.output) },
  ] : [];
  let explanation = lead?.judgement ?? primary?.conclusion ?? diagnosis.summary;
  if (lead?.category === 'consumption') {
    const period = facts?.period;
    const hasOperatingEvidence = period?.grain === 'month' && lead.facts.some(line => line.startsWith('同期'));
    const base = metric?.months.find(point => point.month === (period?.month ?? 0) - 1);
    const end = metric?.months.find(point => point.month === period?.month);
    const intensityChange = hasOperatingEvidence && base && end && base.output > 0 && end.output > 0
      ? rate(end.energy / end.output, base.energy / base.output) : null;
    title = intensityChange !== null && metric
      ? lead.title + '，' + metric.name + '环比' + displayMetric(intensityChange, '%')
      : lead.title + '，需核对供用负荷';
    explanation = lead.analysis?.[0] ?? explanation;
  } else if (lead?.category === 'allocation') {
    title = lead.title + '，需核对能源去向';
  } else if (lead?.category === 'benchmark') {
    title = lead.title.replace(/对标偏离$/, '') + '偏离目标 ' + displayMetric(lead.metrics?.at(-1)?.value ?? null, '%').replace(/^\+/, '');
  } else if (lead && !data) {
    title = lead.judgement.replace(/。$/, '') || lead.title;
  }
  return { primary, lead, data, title, explanation, metrics: lead?.metrics ?? metrics.map(m=>({...m,unit:"%"})), productBased, annualPeriod, others: diagnosis.highlights.filter((item) => item !== primary) };
}
