import { requestAssistant } from '../../modules/energy-efficiency/assistantRequest';
import type { BudgetDiagnosis, BudgetScenario, BudgetScenarioContext } from '../../modules/energy-efficiency/budgetAnalysis';
import type { CostAttachmentPreview } from '../../modules/energy-efficiency/costAttachment';
import type { BudgetReportNarrative } from '../../modules/energy-efficiency/budgetReportAnalysis';
import type { BalanceSupplement, BalanceSupplementInput } from '../../modules/energy-efficiency/balanceAiContract';

export type AssistantHistoryKind = 'balance' | 'cost' | 'energy' | 'carbon';

export interface AssistantPageFilters {
  year: number;
  period: 'month' | 'year';
  month: number;
  compareYear?: boolean;
}

export interface AssistantMessage {
  analysisId: string;
  requestId?: string;
  revision?: number;
  text: string;
  answer: string;
  attachments: { id: string; fileName: string; size: number; preview?: CostAttachmentPreview }[];
  mode?: 'local' | 'deepseek';
  sources?: { id: string; label: string }[];
  supplement?: BalanceSupplement;
}

export interface AssistantConversationRecord {
  id: string;
  analysisId: string;
  kind: AssistantHistoryKind;
  organization: string;
  scope: string;
  period: string;
  generatedAt: string;
  pageFilters?: AssistantPageFilters;
  comparisonPeriod?: string | null;
  updatedAt: number;
  revision?: number;
  fingerprint: string;
  cutoff?: string;
  summary: string;
  judgmentText?: string;
  budgetVersion?: { diagnosis: BudgetDiagnosis; snapshotId?: string; hasAi?: boolean; narrative?: Partial<BudgetReportNarrative> };
  scenario?: BudgetScenarioContext;
  scenarioKey?: string;
  messages: AssistantMessage[];
  serverSaved?: boolean;
  reportAvailable?: boolean;
  firstQuestion?: string;
}

export type AssistantHistoryCursor = { hasMessages: number; updated: number; id: string };
export type AssistantHistoryPage = { records: AssistantConversationRecord[]; next?: AssistantHistoryCursor };
export type AssistantMessagePage = { messages: AssistantMessage[]; before?: number };

const storageKey = 'carbon-platform.assistant-conversations.v1';
const pendingRequests = new Map<string, { key: string; id: string }>();

export function readAssistantHistory(): AssistantConversationRecord[] {
  try {
    const records: unknown = JSON.parse(window.localStorage.getItem(storageKey) ?? '[]');
    if (Array.isArray(records)) return records.filter((record) =>
      record && typeof record.id === 'string' && typeof record.analysisId === 'string'
      && typeof record.updatedAt === 'number' && Array.isArray(record.messages));
  } catch {
    // Unavailable or invalid browser storage is treated as having no saved records.
  }
  return [];
}

export function saveAssistantRecord(record: AssistantConversationRecord) {
  const records = readAssistantHistory().filter((item) => item.id !== record.id);
  const next = [record, ...records];
  window.localStorage.setItem(storageKey, JSON.stringify(next));
  return next;
}

export function historyComparisonPeriod(record: AssistantConversationRecord) {
  if (record.kind !== 'cost') return undefined;
  if (record.comparisonPeriod !== undefined) return record.comparisonPeriod;
  // Earlier cost records saved the snapshot but did not store the comparison period separately.
  try {
    const snapshot = JSON.parse(record.fingerprint);
    return typeof snapshot?.baseline === 'string' ? snapshot.baseline : null;
  } catch {
    return undefined;
  }
}

export function historyPageFilters(record: AssistantConversationRecord): AssistantPageFilters | undefined {
  if (record.pageFilters) return record.pageFilters;
  const periodLabel = record.period.replace(/\s/g, '');
  const yearly = /^(\d{4})年度$/.exec(periodLabel);
  if (yearly) return { year: Number(yearly[1]), period: 'year', month: 1 };
  const monthly = /^(\d{4})年(1[0-2]|[1-9])月$/.exec(periodLabel);
  if (!monthly) return undefined;
  const year = Number(monthly[1]);
  const month = Number(monthly[2]);
  if (record.kind !== 'cost') return { year, period: 'month', month };
  const baseline = historyComparisonPeriod(record)?.replace(/\s/g, '');
  const compareYear = baseline === (year - 1) + '年' + month + '月';
  const compareMonth = baseline === (month === 1 ? year - 1 : year) + '年' + (month === 1 ? 12 : month - 1) + '月';
  return compareYear || compareMonth ? { year, period: 'month', month, compareYear } : undefined;
}

export function historyScenarioLabel(scenario?: BudgetScenarioContext, kind?: AssistantHistoryKind) {
  const savings = kind === 'carbon' ? '降碳措施情景' : '节能措施情景';
  if (!scenario) return '';
  if (scenario.kind === 'baseline') return '基准预测';
  const label = scenario.kind === 'production' ? '生产计划情景' : savings;
  return scenario.pending ? label + '（待试算）' : label;
}

export function appendAssistantMessage(record: AssistantConversationRecord, message: AssistantMessage) {
  const messages = message.requestId && record.messages.some(item => item.requestId === message.requestId)
    ? record.messages : [...record.messages, message];
  return { ...record, updatedAt: Date.now(), firstQuestion: record.firstQuestion ?? messages[0]?.text, messages };
}

export type BudgetTrialInput = { kind: BudgetScenario['kind']; values: number[]; source: string };

export async function requestRecordAnswer(record: AssistantConversationRecord, text: string, attachments: AssistantMessage['attachments'] = [], supplement?: BalanceSupplementInput, onTrialInput?: (input: BudgetTrialInput) => void) {
  const attachmentIds = attachments.map(item => item.id);
  const key = JSON.stringify([text, attachmentIds, supplement]);
  let requestId: string | undefined;
  if (record.serverSaved) {
    const previous = pendingRequests.get(record.id);
    requestId = previous?.key === key ? previous.id : crypto.randomUUID();
    pendingRequests.set(record.id, { key, id: requestId });
  }
  const reply = await requestAssistant<Partial<AssistantMessage> & { diagnosisId?: string; trialInput?: BudgetTrialInput }>('answer', {
    analysisId: record.analysisId, question: text, attachmentIds, supplement,
    history: record.messages.filter(message => !message.supplement).slice(-12).map((message) => message.text),
    scenarioContext: record.scenario, scenarioKey: record.scenarioKey,
    ...(record.serverSaved ? { requestId, fingerprint: record.fingerprint, revision: record.revision } : {}),
  });
  if (!reply.answer || (reply.diagnosisId && reply.diagnosisId !== record.analysisId)) throw new Error('本次问答未完成，请重试。');
  if (record.kind === 'energy' && reply.trialInput) onTrialInput?.(reply.trialInput);
  if (requestId && pendingRequests.get(record.id)?.id === requestId) pendingRequests.delete(record.id);
  const message: AssistantMessage = { analysisId: record.analysisId, requestId: reply.requestId, revision: reply.revision,
    text, answer: reply.answer, attachments: reply.attachments ?? attachments, mode: reply.mode, sources: reply.sources, supplement: reply.supplement };
  return appendAssistantMessage(record, message);
}
