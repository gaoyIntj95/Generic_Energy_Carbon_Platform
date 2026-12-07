import { unsupportedRuntimeClaim } from './balanceEvidenceBoundary';
import type { BalanceDiagnosis } from './balanceAiContract';
import type { DiagnosisVersion } from '../../../server/balance-ai/deepDiagnosis';

export function balanceNarrative(version?: DiagnosisVersion) {
  const sections = new Map<string, string>();
  const seen = new Set<string>();
  function add(kind: string, id: string, field: string, value: unknown) {
    if (typeof value !== 'string') return;
    const line = value.trim();
    const opportunityAnalysis = kind === 'theme' && field !== 'text';
    if (!line || unsupportedRuntimeClaim(line) || (!opportunityAnalysis && seen.has(line)) || /^(优先核对主要发现的业务边界|在下一个可比期间复核)[。！]?$/.test(line)) return;
    sections.set(JSON.stringify([kind,id,field]), line);
    if (!opportunityAnalysis) seen.add(line);
  }
  const targets = new Map(version?.targets.map(t => [t.key,t]));
  for (const item of version?.items ?? []) {
    const target = targets.get(item.targetKey);
    if (!target || item.source !== 'ai' || item.validation !== 'accepted') continue;
    const kind = target.kind;
    const id = kind === 'enterprise' || kind === 'object' ? target.objectId : target.ids[0];
    add(kind,id,'text',item.text);
    for (const [field,value] of Object.entries(item.details)) {
      if (field === 'title' && kind === 'enterprise' && typeof value === 'string') {
        const anchors = [...new Set(version?.targets.flatMap(t => [t.energy, t.object]) ?? [])]
          .filter((name): name is string => !!name && name !== '全企业');
        if (!anchors.some(name => value.includes(name)) && !/供能|分配|强度|产量|计量|缺报|未发现/.test(value)) continue;
      }
      if (field === 'branches' && Array.isArray(value)) {
        add(kind,id,field,value.map(branch => branch.when+'，'+branch.then).join(' '));
      } else add(kind,id,field,Array.isArray(value) ? value.join('、') : value);
    }
  }
  return (kind: string, id?: string, field = 'text') => sections.get(JSON.stringify([kind,id,field]));
}

export function hasBalanceAiReport(version?: DiagnosisVersion) {
  if (!version?.revision || !['complete', 'partial'].includes(version.status)) return false;
  const ai = balanceNarrative(version);
  const opportunities = version.diagnosis?.analysis?.optimizationOpportunities ?? [];
  return opportunities.some(({ themeId }) => ['priorityReason', 'evidenceReading', 'interpretation', 'trialMeasure']
    .some(field => ai('theme', themeId, field))) || version.targets.some(target =>
    (target.kind === 'finding' && Boolean(ai('finding', target.ids[0])))
    || (target.kind === 'theme' && version.period.grain === 'year' && Boolean(ai('theme', target.ids[0], 'evidenceReading'))));
}



export function hasBalanceReport(diagnosis?: BalanceDiagnosis) {
  if (!diagnosis) return false;
  if (diagnosis.analysis?.themes.some(theme => theme.sourceIds.length > 0 && (theme.comparison || theme.kind === 'benchmark'
    || theme.kind === 'allocation' || theme.basis === 'valid-month-average'))) return true;
  if (diagnosis.highlights.some(highlight => highlight.reportFindings?.some(finding =>
    finding.category !== 'boundary' && finding.sourceIds.length > 0))) return true;
  return diagnosis.review?.status === 'checked' && diagnosis.review.checks.some(check => check.startsWith('消费波动覆盖'));
}

export function balanceReportState(version?: DiagnosisVersion) {
  if (!hasBalanceAiReport(version)) return '规则分析';
  return version?.status === 'partial' ? 'AI 研判部分采用' : '含 AI 研判';
}
