import { budgetQuestionKinds } from '../../modules/energy-efficiency/unifiedBudget';
import { UnifiedBudgetOverview } from './UnifiedBudgetOverview';
import unifiedStyles from './UnifiedBudgetOverview.module.css';
import { BalanceChatTurn } from './BalanceChatTurn';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { balancePeriodKey, isSiteObservation, suggestSupplementObject, suggestSupplementPeriod } from '../../modules/energy-efficiency/balanceSupplementIntake';
import type { BalanceDiagnosis, BalanceFacts, BalanceIssue, BalanceOperatingLog, BalanceSupplementInput } from '../../modules/energy-efficiency/balanceAiContract';
import type { CostDiagnosis, CostSnapshot } from '../../modules/energy-efficiency/costAiContract';
import { budgetAmount, budgetConversationScope, type BudgetDiagnosis, type BudgetScenario, type BudgetScenarioContext, type BudgetSnapshot } from '../../modules/energy-efficiency/budgetAnalysis';
import { BudgetParameterQuestion, UnrecognizedBudgetParameters, budgetConversationInput } from '../../modules/energy-efficiency/budgetConversation';
import { reviewAnnualBudget } from '../../modules/energy-efficiency/budgetReview';
import { createBalanceDiagnosisReader } from '../../modules/energy-efficiency/balanceDiagnosisReader';
import type { DiagnosisVersion } from '../../../server/balance-ai/deepDiagnosis';
import { balanceReportState, hasBalanceAiReport, hasBalanceReport } from '../../modules/energy-efficiency/balanceNarrative';
import { requestAssistant } from '../../modules/energy-efficiency/assistantRequest';
import { costAttachmentAccept, costAttachmentMaxBytes, type CostAttachmentPreview } from '../../modules/energy-efficiency/costAttachment';
import { BalanceAssistantResult, BalanceQuickQuestions } from './BalanceAssistantResult';
import { BalanceDrawerIcon } from './BalanceDrawerIcon';
import { BalanceReportPage } from './BalanceReportPage';
import { budgetReportTitle } from '../../modules/energy-efficiency/budgetReportAnalysis';
import type { BalanceReportProps } from './BalanceDiagnosisReport';
import type { AssistantOpeningState } from './AssistantOpening';
import { CostAssistantResult, CostQuickQuestions } from './CostAssistantResult';
import { costBusinessState } from '../../modules/energy-efficiency/costOptimization';
import { BudgetAssistantResult, BudgetQuickQuestions, type BudgetScenarioWorkspace } from './BudgetAssistantResult';
import { AiAssistantEntry } from './AiAssistantEntry';
import { AssistantHistory } from './AssistantHistory';
import { appendAssistantMessage, readAssistantHistory, saveAssistantRecord, historyPageFilters, requestRecordAnswer, type AssistantConversationRecord, type AssistantPageFilters } from './assistantConversationHistory';
import { Button, Drawer } from './PrototypeUI';
import { AssetAiReportModal, type AssetAiConfig, type AssetAiEvidence } from './AssetAiAnalysis';
import type { BalanceAiObject } from './balanceAiWorkflow';
import styles from './BalanceAiAssistant.module.css';

function displayAssistantState(state?: string) {
  if (!state) return '数据审核状态待核实';
  if (state.includes('尚未开始')) return '本期尚未开始';
  if (state.includes('尚未结束') || state.includes('尚未结算')) return '本期尚未结算';
  return '数据审核状态待核实';
}

export interface BalanceAiContext {
  period: string;
  cutoff: string;
  evidence: AssetAiEvidence[];
  pendingCount: number;
  issues: BalanceIssue[];
  facts?: BalanceFacts;
  organization?: string;
  objects?: BalanceAiObject[];
}

type AnalysisContext = BalanceAiContext
  | { cost: CostSnapshot; period: string; organization: string }
  | { budget: BudgetSnapshot; alternateBudget?: () => BudgetSnapshot; period: string; organization: string };
type Diagnosis = BalanceDiagnosis | CostDiagnosis | BudgetDiagnosis;

interface Attachment {
  id: string;
  fileName: string;
  size: number;
  status: 'uploading' | 'received' | 'failed';
  error?: string;
  preview?: CostAttachmentPreview;
  operatingLog?: BalanceOperatingLog;
  analysisId?: string;
}

interface Round {
  serverSaved?: boolean;
  revision?: number;
  snapshotId?: string;
  analysisId: string;
  generatedAt: string;
  fingerprint: string;
  diagnosis: Diagnosis;
  evidence: AssetAiEvidence[];
  balanceReport?: BalanceReportProps;
  conversation?: { mode: 'local' | 'deepseek'; model: string };
  analysisState?: string;
  opening?: AssistantOpeningState;
  scenarioOpenings?: Record<string, AssistantOpeningState>;
}

interface Session {
  rounds: Round[];
  pendingSave?: AssistantConversationRecord;
  busy: boolean;
  sending: boolean;
  analysisError: string;
  retryScenario?: BudgetScenarioContext['kind'];
  messageError: string;
  draft: string;
  siteChoice?: { objectId?: string; periodConfirmed?: boolean; ordinary?: boolean; correctsRequestId?: string };
  attachments: Attachment[];
  budgetChat?: { kind: BudgetScenarioContext['kind']; scenarioKey: string };
  budgetParameterQuestion?: BudgetParameterQuestion;
  budgetWorkspace: BudgetScenarioWorkspace;
}

const emptySession: Session = {
  rounds: [], busy: false, sending: false, analysisError: '', messageError: '', draft: '', attachments: [],
  budgetWorkspace: { selected: 'baseline', dirty: {}, drafts: {}, busy: false },
};
const fileAccept = '.pdf,.xls,.xlsx,.doc,.docx,image/png,image/jpeg,image/webp';
const formatSize = (size: number) => size < 1024 * 1024 ? `${Math.ceil(size / 1024)} KB` : `${(size / 1024 / 1024).toFixed(1)} MB`;

// 新分析及研判完成时记录活动时间。读取历史或重绘抽屉沿用原时间。
function saveActivity(record: AssistantConversationRecord, persist: (r: AssistantConversationRecord) => void,
  remember: (r: AssistantConversationRecord) => void) {
  const activity = { ...record, updatedAt: Date.now() };
  try { persist(activity); } catch { remember(activity); }
}

export function AnalysisAssistant({ context, notify, pageFilters, onApplyHistoryFilters }: {
  context: AnalysisContext;
  notify: (message: string) => void;
  pageFilters?: AssistantPageFilters;
  onApplyHistoryFilters?: (filters: AssistantPageFilters, kind: AssistantConversationRecord['kind']) => void;
}) {
  const [open, setOpen] = useState(false);
  const [sessions, setSessions] = useState<Record<string, Session>>({});
  const [reportId, setReportId] = useState('');
  const [reportScenario, setReportScenario] = useState<BudgetScenarioContext['kind']>('baseline');
  const [pinnedReport,setPinnedReport]=useState<BalanceReportProps>();
  const [savedBudgetReport, setSavedBudgetReport] = useState<AssistantConversationRecord>();
  const [historyOpen, setHistoryOpen] = useState(false);
  const [history, setHistory] = useState(readAssistantHistory);
  const [historyHasDraft, setHistoryHasDraft] = useState(false);
  const historyButton = useRef<HTMLButtonElement>(null);
  const historyReturnScope = useRef<{ filters: AssistantPageFilters; pageKind: AssistantConversationRecord['kind']; budgetKind: BudgetDiagnosis['kind'] | null }>(undefined);
  const [confirmClose, setConfirmClose] = useState(false);
  const [budgetKind, setBudgetKind] = useState<BudgetDiagnosis['kind'] | null>(null);
  const [scenarioExpanded, setScenarioExpanded] = useState(false);
  const [drawerReport, setDrawerReport] = useState(false);
  const activeConversation = useRef<HTMLDivElement>(null);
  const previousConversation = useRef({ key: '', messages: 0, showing: false });
  const [olderTurns, setOlderTurns] = useState({ id: '', count: 20 });
  const [unreadReply, setUnreadReply] = useState('');
  const keepReplyPosition = useRef(false);
  const scrollAnchor = useRef<{ scroller: HTMLElement; height: number; top: number }>(undefined);
  const inFlight = useRef(new Set<string>());
  const fileInput = useRef<HTMLInputElement>(null);
  const messageInput = useRef<HTMLTextAreaElement>(null);
  const lastMessage = useRef<HTMLDivElement>(null);
  const balance = 'cost' in context || 'budget' in context ? undefined : context;
  const cost = 'cost' in context ? context.cost : undefined;
  const pageBudget = 'budget' in context ? context.budget : undefined;
  const readAlternateBudget = 'budget' in context ? context.alternateBudget : undefined;
  const alternate = useMemo(() => open ? readAlternateBudget?.() : undefined, [open, readAlternateBudget]);
  const budget = pageBudget && alternate ? [pageBudget, alternate].find(s => s.current.kind === 'energy')! : budgetKind && alternate?.current.kind === budgetKind ? alternate : pageBudget;
  const paired = Boolean(pageBudget && alternate);
  const budgetLabel = budget?.current.kind === 'carbon' ? '碳排放预算' : '用能预算';
  const title = budget ? 'AI能碳预算助手' : cost ? 'AI用能成本优化助手' : 'AI能效优化助手';
  const entryCopy = budget
    ? {
      description: '结合预算执行与生产经营计划，智能研判年度目标达成风险，推演不同经营情景，辅助制定能碳管控策略。',
      chatTitle: '智能分析',
      chatDetail: '年度目标研判、经营情景推演与管控策略分析。',
      reportDetail: '汇总预算执行、目标达成风险及优化策略。',
    }
    : cost
      ? {
        description: '解析用能成本变化，识别降本机会，推荐针对性优化策略。',
        chatTitle: '智能分析',
        chatDetail: '研判成本变化原因，评估降本策略',
        reportDetail: '汇总成本归因、优化策略及收益评估',
      }
      : {
        description: '融合能效对标、能流及用能变化分析，识别能效提升空间，辅助能源平衡分析与运行优化。',
        chatTitle: '智能分析',
        chatDetail: '查看用能变化和优化机会，了解下一步先查什么。',
        reportDetail: '形成综合分析结论及优化实施建议。',
      };
  const currentEvidence = balance?.objects?.find((object) => object.id === 'enterprise')?.evidence ?? balance?.evidence ?? [];
  const historyKind = budget?.current.kind ?? (cost ? 'cost' : 'balance');
  const organization = context.organization ?? '当前企业';
  const scope = budget?.current.scope ?? cost?.scope ?? organization;
  const comparisonPeriod = cost?.baseline;
  const key = JSON.stringify([historyKind, scope, organization, context.period, cost && pageFilters?.period !== 'year' ? comparisonPeriod : undefined]);
  const historyRecords = history.filter((record) => record.organization === organization
    && (budget ? record.kind === 'energy' || record.kind === 'carbon' : record.kind === historyKind));
  const session = sessions[key] ?? emptySession;
  const latest = session.rounds.at(-1);
  const fingerprint = JSON.stringify(budget ?? cost ?? [balance?.cutoff, balance?.facts, currentEvidence,
    balance?.issues.map(({ objectId, issue, evidence, action, codes, consumptionSignal, efficiencyMetricNames }) =>
      ({ objectId, issue, evidence, action, codes, consumptionSignal, efficiencyMetricNames }))]);
  const stale = Boolean(latest && latest.fingerprint !== fingerprint);
  const obsolete = stale || Boolean(session.analysisError) || session.busy;
  const changeSession = (change: (current: Session) => Partial<Session>, sessionKey = key) => setSessions((current) => ({
    ...current, [sessionKey]: { ...(current[sessionKey] ?? emptySession), ...change(current[sessionKey] ?? emptySession) },
  }));
  const update = (patch: Partial<Session>) => changeSession(() => patch);

  function rememberRecord(record: AssistantConversationRecord) {
    setHistory((records) => [record, ...records.filter((item) => item.id !== record.id)]);
  }

  function persistRecord(record: AssistantConversationRecord) {
    if (record.serverSaved) { rememberRecord(record); return; }
    const saved = saveAssistantRecord(record);
    setHistory((records) => [...saved, ...records.filter((item) => !saved.some((entry) => entry.id === item.id))]);
  }

  function conversationRecord(round: Round, scenario?: BudgetScenarioContext): AssistantConversationRecord {
    const scenarioKey = 'budget' in round.diagnosis ? budgetConversationScope(round.diagnosis, scenario) : undefined;
    const id = scenarioKey ? JSON.stringify([round.analysisId, scenarioKey]) : round.analysisId;
    const record = historyRecords.find((item) => item.id === id);
    return {
      id, analysisId: round.analysisId, kind: 'budget' in round.diagnosis ? round.diagnosis.kind : historyKind, organization, scope: 'budget' in round.diagnosis ? round.diagnosis.scope : scope, period: context.period,
      generatedAt: round.generatedAt, updatedAt: record?.updatedAt ?? 0,
      revision: round.balanceReport?.version?.revision ?? round.revision, pageFilters, comparisonPeriod, serverSaved: round.serverSaved,
      fingerprint: round.fingerprint, cutoff: 'budget' in round.diagnosis ? round.diagnosis.cutoff
        : round.balanceReport?.cutoff,
      summary: 'budget' in round.diagnosis && scenario ? reviewAnnualBudget(round.diagnosis, scenario).summary : round.diagnosis.summary, scenario, scenarioKey, messages: record?.messages ?? [],
      budgetVersion: record?.budgetVersion ?? ('budget' in round.diagnosis ? { diagnosis: round.diagnosis, snapshotId: round.snapshotId } : undefined),
      judgmentText: record?.judgmentText ?? (scenario?.kind === 'baseline' && round.opening?.judgment ? round.opening.answer : undefined),
    };
  }

  const readingId=open && !obsolete && ['正在读取分析版本','智能分析进行中'].includes(latest?.analysisState ?? '') ? latest?.analysisId : undefined;
  useEffect(()=>{
    if (!readingId) return;
    let active=true;
    let timer:ReturnType<typeof setTimeout>;
    const read=createBalanceDiagnosisReader();
    function publish(state:string|undefined,version?:BalanceReportProps['version']) {
      if (!active) return;
      setSessions(all=>{
        const current=all[key];
        if(!current) return all;
        return {...all,[key]:{...current,rounds:current.rounds.map(r=>r.analysisId!==readingId || (version && (r.balanceReport?.version?.revision ?? 0) > version.revision) ? r : {
          ...r,analysisState:state ?? (hasBalanceReport(r.balanceReport?.diagnosis)
            ? balanceReportState(r.balanceReport?.version) : '数据不足'),diagnosis:version?.diagnosis ?? r.diagnosis,
          balanceReport:r.balanceReport && {...r.balanceReport,version:version ?? r.balanceReport.version,diagnosis:version?.diagnosis ?? r.balanceReport.diagnosis},
        })}};
      });
    }
    async function refresh() {
      try {
        const response=await read(readingId!);
        if(!active || !response) return;
        if(response.pending) {
          publish('智能分析进行中',response.result);
          timer=setTimeout(refresh,1000);
        } else {
          publish(hasBalanceReport(response.result.diagnosis)
            ? balanceReportState(response.result) : '数据不足', response.result);
        }
      } catch { publish(undefined); }
    }
    void refresh();
    return ()=>{active=false;clearTimeout(timer);};
  },[key,readingId]);

  async function generateOpening(round: Round, refresh = false, kind: BudgetScenarioContext['kind'] = 'baseline') {
    const scenarioContext = { kind, pending: false };
    const scenarioKey = kind !== 'baseline' && 'budget' in round.diagnosis ? budgetConversationScope(round.diagnosis, scenarioContext) : '';
    const requestKey = 'opening:' + round.analysisId + scenarioKey;
    if (inFlight.current.has(requestKey)) return;
    inFlight.current.add(requestKey);
    const openingSessionKey = 'budget' in round.diagnosis ? JSON.stringify([round.diagnosis.kind, round.diagnosis.scope, organization, context.period, undefined]) : key;
    const updateOpening = (opening: AssistantOpeningState) => changeSession((current) => ({
      rounds: current.rounds.map((item) => item.analysisId !== round.analysisId ? item
        : scenarioKey ? { ...item, scenarioOpenings: { ...item.scenarioOpenings, [scenarioKey]: opening } } : { ...item, opening }),
    }), openingSessionKey);
    const known = scenarioKey ? round.scenarioOpenings?.[scenarioKey] : round.opening;
    const previous = refresh && (known?.mode === 'deepseek' || known?.judgment) ? known : undefined;
    updateOpening({ ...previous, status: 'loading' });
    try {
      const result = await requestAssistant<Omit<AssistantOpeningState, 'status'> & { diagnosisId?: string }>('opening', {
        analysisId: round.analysisId, ...(refresh && { refresh: true }), ...(scenarioKey && { scenarioContext, scenarioKey }),
      });
      if (!result.answer || (result.mode !== 'deepseek' && !result.judgment && !('budget' in round.diagnosis && round.diagnosis.kind === 'carbon' && result.mode === 'local'))) throw new Error('模型解读未就绪，请检查服务配置或稍后重试。');
      if (result.diagnosisId && result.diagnosisId !== round.analysisId) throw new Error('研判返回了不同的分析修订。');
      if ((round.snapshotId && result.snapshotId && round.snapshotId !== result.snapshotId)
        || (round.revision && result.revision && round.revision !== result.revision)) throw new Error('研判依据与所选快照或修订不符。');
      const opening: AssistantOpeningState = { ...result, snapshotId: result.snapshotId ?? round.snapshotId,
        revision: result.revision ?? round.revision, status: 'completed' };
      if (result.judgment?.aiFailure && previous?.judgment && !previous.judgment.aiFailure) {
        updateOpening({ ...previous, status: 'failed', error: result.judgment.aiFailure });
        return;
      }
      updateOpening(opening);
      if (budget && result.judgment) {
        const record = conversationRecord(round, scenarioContext);
        if (result.judgment.aiFailure && record.judgmentText) return;
        const saved = { ...record, judgmentText: result.answer, budgetVersion: record.budgetVersion && { ...record.budgetVersion,
          hasAi: result.judgment.items.some(item => item.origin === 'ai' || !!item.supplement) } };
        saveActivity(saved, persistRecord, rememberRecord);
      }
    } catch (error) {
      updateOpening({ ...previous, status: 'failed', error: error instanceof Error ? error.message : '本次解读未完成，请重试。' });
    } finally { inFlight.current.delete(requestKey); }
  }

  function prepareQuestion(question: string) {
    const draft = session.draft.trim() ? `${session.draft}\n${question}` : question;
    if (draft.length > 2000) {
      notify('已保留原有输入，请缩短内容后再添加建议问题。');
      messageInput.current?.focus();
      return;
    }
    update({ draft, siteChoice: undefined });
    messageInput.current?.focus();
  }

  async function investigateOpportunity(themeId?: string) {
    if (!latest?.balanceReport) throw new Error('请先完成本轮分析。');
    const analysisId = latest.analysisId;
    const revision = latest.balanceReport.version?.revision ?? 0;
    const response = await requestAssistant<{ status: string; message: string; result: DiagnosisVersion }>(
      'opportunity-investigation', { analysisId, revision, themeId }, 90_000,
    );
    if (response.result.analysisId !== analysisId || response.result.revision < revision) {
      throw new Error('研判返回的分析版本与当前机会不一致，请重试。');
    }
    const version = response.result;
    changeSession(current => ({ rounds: current.rounds.map(round => {
      if (round.analysisId !== analysisId || !round.balanceReport || (round.balanceReport.version?.revision ?? 0) > version.revision) return round;
      return { ...round, diagnosis: version.diagnosis, analysisState: hasBalanceAiReport(version) ? balanceReportState(version) : round.analysisState,
        balanceReport: { ...round.balanceReport, diagnosis: version.diagnosis, version } };
    }) }));
    return response;
  }

  async function analyze(rejudge = false, nextScenario = session.retryScenario ?? 'baseline', input = budget) {
    const targetKey = input ? budgetSessionKey(input) : key;
    const setAnalysis = (patch: Partial<Session>) => changeSession(() => patch, targetKey);
    if (inFlight.current.has(targetKey)) return;
    inFlight.current.add(targetKey);
    setAnalysis({ busy: true, analysisError: '', messageError: '', retryScenario: nextScenario });
    try {
      const cutoff = balance && (balance.cutoff || new Date().toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false }));
      const endpoint = budget ? (rejudge ? 'budget-retry' : 'budget-diagnose') : cost ? 'cost-diagnose' : 'diagnose';
      const result = await requestAssistant<{ analysis?: { analysisId: string; diagnosis: Diagnosis; conversation?: Round['conversation']; serverSaved?: boolean } }>(endpoint, rejudge ? { analysisId: latest?.analysisId } : { snapshot: input ?? cost ?? {
          organization, period: context.period, cutoff, facts: balance?.facts, issues: balance?.issues,
        },
        ...(balance ? { history: { scope, fingerprint, pageFilters } } : {}),
      });
      if (!result.analysis?.diagnosis || (input && (!('budget' in result.analysis.diagnosis) || result.analysis.diagnosis.kind !== input.current.kind || result.analysis.diagnosis.year !== input.current.year || result.analysis.diagnosis.scope !== input.current.scope))) throw new Error('服务端未返回诊断结果。');
      const versioned=!!balance?.facts;
      const automaticOpening = !balance && !cost && !paired && result.analysis.conversation?.mode === 'deepseek';
      const generatedAt = new Date().toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai' });
      const diagnosis = result.analysis.diagnosis;
      const balanceReport = balance && 'highlights' in diagnosis ? structuredClone({
        title: diagnosis.analysis ? '能效平衡与优化分析报告' : '能源平衡与能效诊断报告', analysisId: result.analysis.analysisId, scope: context.organization ?? '全企业', period: context.period,
        cutoff: cutoff ?? '未记录', generatedAt, diagnosis, facts: balance.facts,
      }) : undefined;
      const round: Round = { ...result.analysis, fingerprint: input ? JSON.stringify(input) : fingerprint, generatedAt, evidence: currentEvidence, balanceReport,
        analysisState:versioned?'正在读取分析版本':undefined, opening: automaticOpening ? { status: 'loading' } : undefined };
      changeSession((current) => ({ rounds: [...current.rounds, round], busy: false, retryScenario: undefined, budgetChat: undefined, budgetParameterQuestion: undefined, budgetWorkspace: { selected: 'baseline', editing: nextScenario === 'baseline' ? undefined : nextScenario, openEditor: nextScenario !== 'baseline', dirty: {}, drafts: {}, busy: false } }), targetKey);
      saveActivity(conversationRecord(round, budget ? { kind: 'baseline', pending: false } : undefined), persistRecord, rememberRecord);
      if (automaticOpening) void generateOpening(round);
    } catch (error) {
      setAnalysis({ busy: false, analysisError: error instanceof Error ? error.message : '本轮分析未完成，请重试。' });
    } finally {
      inFlight.current.delete(targetKey);
    }
  }

  function budgetSessionKey(input: BudgetSnapshot) {
    return JSON.stringify([input.current.kind, input.current.scope, organization, context.period, undefined]);
  }
  const snapshots = [pageBudget, alternate].filter((s): s is BudgetSnapshot => !!s)
    .sort((a, b) => Number(a.current.kind === 'carbon') - Number(b.current.kind === 'carbon'));
  const sides = snapshots.map(snapshot => {
    const sideSession = sessions[budgetSessionKey(snapshot)];
    const round = sideSession?.rounds.at(-1);
    const changed = !!round && round.fingerprint !== JSON.stringify(snapshot);
    const diagnosis = !changed && !sideSession?.analysisError && !sideSession?.busy && round && 'budget' in round.diagnosis ? round.diagnosis : undefined;
    return { snapshot, diagnosis, round, changed, busy: sideSession?.busy, failure: sideSession?.analysisError, error: sideSession?.analysisError || (changed ? '本侧分析依据已更新。' : undefined) };
  });
  const judgmentSides = sides.map(side => ({
    kind: side.snapshot.current.kind, input: side.snapshot.current, diagnosis: side.diagnosis,
    opening: side.diagnosis ? side.round?.opening : undefined, error: side.error,
    modelConfigured: side.round?.conversation?.mode === 'deepseek',
    onRetry: () => {
      if (side.round && side.diagnosis) void generateOpening(side.round, true);
      else void analyze(false, 'baseline', side.snapshot);
    },
  }));
  const pairedJudgmentLoading = judgmentSides.some(side => side.diagnosis
    && (side.opening?.status === 'loading' || (side.modelConfigured && !side.opening)));
  useEffect(() => {
    let active = true;
    if (open && !historyOpen) queueMicrotask(() => {
      if (!active) return;
      if (paired) {
        for (const side of sides) {
          if ((!side.round || side.changed) && !side.busy && !side.failure) void analyze(false, 'baseline', side.snapshot);
        }
      } else if (!latest && !session.busy && !session.analysisError) void analyze();
    });
    return () => { active = false; };
    // 已有版本保留到显式重新分析；不同业务独立读取。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, key, historyOpen, paired]);
  async function uploadFile(file: File) {
    const operatingFile = Boolean(balance?.facts);
    if (operatingFile && (!latest || obsolete || session.attachments.length)) return;
    const parseFile = Boolean(operatingFile || cost || budget && /\.xlsx$/i.test(file.name));
    const local: Attachment = { id: crypto.randomUUID(), fileName: file.name, size: file.size, status: 'uploading' };
    changeSession((current) => ({ attachments: [...current.attachments, local] }));
    const replace = (attachment: Attachment) => changeSession((current) => ({
      attachments: current.attachments.map((item) => item.id === local.id ? attachment : item),
    }));
    try {
      if (file.size > (parseFile ? costAttachmentMaxBytes : 20 * 1024 * 1024)) {
        throw new Error(`单个附件不能超过 ${parseFile ? 10 : 20} MB。`);
      }
      const contentBase64 = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result).split(',')[1] ?? '');
        reader.onerror = () => reject(new Error('文件读取失败，请重新选择。'));
        reader.readAsDataURL(file);
      });
      const endpoint = operatingFile ? 'operating-log-attachments' : parseFile ? 'cost-attachments' : 'attachments';
      const result = await requestAssistant<{ attachment?: Attachment }>(endpoint, {
        fileName: file.name, mediaType: file.type, size: file.size, contentBase64,
        ...(operatingFile && { analysisId: latest?.analysisId }),
      }, parseFile ? 150_000 : undefined);
      if (!result.attachment) throw new Error('文件上传失败，请重新选择。');
      replace(result.attachment);
    } catch (error) {
      replace({ ...local, status: 'failed', error: error instanceof Error ? error.message : '文件上传失败。' });
    }
  }

  const facts = balance?.facts;
  const sourceFile = session.attachments.find(file => file.analysisId);
  const operatingLog = sourceFile?.operatingLog;
  const choice = session.siteChoice;
  const expectedPeriod = facts && balancePeriodKey(facts.period);
  const observation = Boolean(facts && !sourceFile && !choice?.ordinary && (choice?.correctsRequestId || isSiteObservation(session.draft)));
  const siteObjects = facts?.objects ?? [];
  const objectMatches = operatingLog ? siteObjects.filter(object => object.name === operatingLog.object) : [];
  const fileObjectId = objectMatches.length === 1 ? objectMatches[0].id : '';
  const knownObject = suggestSupplementObject(session.draft, siteObjects);
  const targetId = operatingLog ? fileObjectId : choice?.objectId ?? knownObject;
  const textPeriod = facts && suggestSupplementPeriod(session.draft, facts.period);
  const targetPeriod = operatingLog?.period ?? (choice?.periodConfirmed ? expectedPeriod : textPeriod);
  const staleFile = Boolean(sourceFile && sourceFile.analysisId !== latest?.analysisId);
  const canRecord = Boolean(facts && !staleFile && targetId && targetPeriod && targetPeriod === expectedPeriod
    && (!operatingLog || !knownObject || knownObject === fileObjectId)
    && (!operatingLog || !textPeriod || textPeriod === operatingLog.period));
  const supplement: BalanceSupplementInput | undefined = (observation || operatingLog) && canRecord ? {
    objectId: targetId, eventPeriod: targetPeriod,
    provider: session.draft.match(/(?:^|\n)提供者[：:]\s*([^\n]{1,100})/)?.[1].trim() || '未注明',
    source: sourceFile?.fileName ?? (session.draft.match(/(?:^|\n)来源[：:]\s*([^\n]{1,200})/)?.[1].trim() || '用户现场说明'),
    ...(choice?.correctsRequestId && { correctsRequestId: choice.correctsRequestId }),
  } : undefined;
  const draftPresent = Boolean(session.draft.trim() || session.attachments.length);
  const selectedScenario = session.budgetWorkspace.selected;
  const selectedOpening = selectedScenario === 'baseline' ? latest?.opening : latest && 'budget' in latest.diagnosis
    ? latest.scenarioOpenings?.[budgetConversationScope(latest.diagnosis, {kind: selectedScenario, pending: false})] : undefined;
  useEffect(() => {
    let active = true;
    if (paired && open && !historyOpen)
      queueMicrotask(() => { if (active) for (const side of sides) {
        if (side.diagnosis && side.round?.conversation?.mode === 'deepseek' && !side.round.opening) void generateOpening(side.round);
      } });
    return () => { active = false; };
    // Each side can start when its own baseline is available.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, paired, historyOpen, sides.map(side => (side.diagnosis ? side.round?.analysisId : '') + ':' + side.round?.opening?.status).join('|')]);
  const chatRound = paired ? sides.find(side => side.diagnosis)?.round : latest;
  const diagnosis = chatRound && 'budget' in chatRound.diagnosis ? chatRound.diagnosis : undefined;
  const chat = session.budgetChat;
  const chatKind = chat?.kind ?? selectedScenario;
  const chatChanged = chat && diagnosis && budgetConversationScope(diagnosis, { kind: chat.kind, pending: false }) !== chat.scenarioKey;
  const chatContext = { kind: chatKind, pending: false } as const;
  const openingBusy = !paired && latest?.opening?.status === 'loading';
  const currentRecord = chatRound && conversationRecord(chatRound, budget ? chatContext : undefined);
  const pendingSave = session.pendingSave;
  const visibleRecord = chatChanged ? historyRecords.find(item => item.analysisId === chatRound?.analysisId && item.scenarioKey === chat.scenarioKey) : currentRecord;
  const messages = (visibleRecord?.id === pendingSave?.id ? pendingSave : visibleRecord)?.messages ?? [];
  const visibleTurnCount = olderTurns.id === currentRecord?.id ? olderTurns.count : 20;
  const hiddenTurns = balance ? Math.max(0, messages.length - visibleTurnCount) : 0;
  const readyToSend = Boolean((paired ? sides.some(side => side.diagnosis) : latest && !obsolete) && !session.sending && !openingBusy && !session.budgetWorkspace.busy && !pendingSave);
  const sendAllowed = Boolean(readyToSend && draftPresent
    && (!(observation || operatingLog) || Boolean(supplement))
    && (!sourceFile || (!staleFile && session.attachments.length === 1 && Boolean(operatingLog || sourceFile.preview?.excerpts.length)
      && sourceFile.preview?.status !== 'failed'))
    && session.attachments.every((item) => item.status === 'received'));

  useEffect(() => {
    const previous = previousConversation.current;
    const showing = open && !historyOpen;
    const newReply = previous.key === key && messages.length > previous.messages;
    previousConversation.current = { key, messages: messages.length, showing };
    const preservePosition = keepReplyPosition.current;
    keepReplyPosition.current = false;
    if (!showing || !messages.length || (budget && (!newReply || preservePosition))) return;
    if (balance && (newReply && preservePosition || (!newReply && previous.showing && previous.key === key))) return;
    const latestTurn = balance && activeConversation.current?.querySelector('[role="log"] > article:last-child');
    if (latestTurn) latestTurn.scrollIntoView?.({ block: 'start' });
    else lastMessage.current?.scrollIntoView?.({ block: 'end' });
  }, [open, historyOpen, key, budget, balance, messages.length]);

  useLayoutEffect(() => {
    const anchor = scrollAnchor.current;
    if (!anchor) return;
    anchor.scroller.scrollTop = anchor.top + anchor.scroller.scrollHeight - anchor.height;
    scrollAnchor.current = undefined;
  }, [olderTurns]);

  function savePendingRecord() {
    if (!pendingSave) return;
    try {
      persistRecord(pendingSave);
      update({ pendingSave: undefined, messageError: '' });
    } catch {
      update({ messageError: '回答尚未保存到此浏览器，请重试保存。' });
    }
  }

  async function sendQuestion() {
    const requestKey = 'answer:' + key;
    if (!currentRecord || !sendAllowed || inFlight.current.has(requestKey)) return;
    inFlight.current.add(requestKey);
    const draftText = session.draft.trim();
    const clarification = session.budgetParameterQuestion;
    const text = clarification?.replyPattern.test(draftText) ? clarification.prefix + draftText + clarification.suffix
      : draftText || (operatingLog ? '请结合运行台账核查本轮用电情况。' : '我上传了补证材料，请说明现有数据可以核查什么。');
    const attachments = session.attachments;
    update({ sending: true, messageError: '', budgetParameterQuestion: undefined });
    try {
      if (paired) {
        if (budgetResult && /试算|预测|情景/.test(text) && /\d/.test(text) && !/依据|为什么|可靠/.test(text)) {
          const parsed = budgetConversationInput(budgetResult, text, attachments, chatKind);
          if (parsed?.kind === 'savings' && budgetResult.physical) {
            update({sending:false, budgetWorkspace:{...session.budgetWorkspace, editing:'savings'}});
            setScenarioExpanded(true);
            notify('请核对节约能源品种和实物量后试算。');
            return;
          }
          if (parsed) {
            const months = budgetResult.budget.forecastMonths.map((_, i) => budgetResult.budget.actual.length+i+1);
            update({ sending: false, draft: '', budgetWorkspace: { ...session.budgetWorkspace, editing: parsed.kind,
              drafts: { ...session.budgetWorkspace.drafts, [parsed.kind]: { ...session.budgetWorkspace.drafts[parsed.kind], ...Object.fromEntries(parsed.values.map((value,i) => ['month-'+months[i],String(value ?? '')])), source: parsed.source } },
              dirty: { ...session.budgetWorkspace.dirty, [parsed.kind]: true } } });
            setScenarioExpanded(true);
            notify('已将参数填入统一情景表单，请核对依据后开始试算。');
            return;
          }
        }
        const scenarioQuestion = chatKind !== 'baseline' && !/基准(?:预算|预测|情景)|按基准/.test(text);
        if (scenarioQuestion && session.budgetWorkspace.dirty[chatKind as BudgetScenario['kind']]) throw new Error('参数已修改，请先重新试算，再分析当前情景。');
        const kinds = budgetQuestionKinds(text);
        const pairContext = {kind: scenarioQuestion ? chatKind : 'baseline', pending:false} as const;
        const refs = kinds.flatMap(kind => {
          const side = sides.find(s => s.diagnosis?.kind === kind);
          if (!side?.diagnosis || !side.round) return [];
          const scenarioKey = budgetConversationScope(side.diagnosis,pairContext);
          if (scenarioQuestion && (!side.diagnosis.scenarios.some(s => s.kind === chatKind) ||
            kind === 'carbon' && session.budgetWorkspace.companionScenarioKey !== scenarioKey)) return [];
          return [{analysisId:side.round.analysisId,scenarioKey}];
        });
        if (kinds.length === 2 && refs.length === 2) {
          const reply = await requestAssistant<{answer:string; mode:'deepseek'|'local'; sources:{id:string;label:string}[]}>('answer', {
            analysisId:refs[0].analysisId, question:text, budgetPair:refs, scenarioContext:pairContext, attachmentIds:attachments.map(a=>a.id),
          });
          const record = appendAssistantMessage(currentRecord,{analysisId:currentRecord.analysisId,text,attachments,...reply});
          try { persistRecord(record); update({sending:false,draft:'',attachments:[]}); }
          catch { update({sending:false,draft:'',attachments:[],pendingSave:record,messageError:'回答尚未保存，请重试保存。'}); }
          return;
        }
        const replies = await Promise.all(sides.filter(side => kinds.includes(side.snapshot.current.kind)).map(async side => {
          const name = side.snapshot.current.kind === 'energy' ? '用能预算' : '碳排放预算';
          if (!side.diagnosis || !side.round) return { answer: name + '：' + (side.error ?? '本侧分析尚未完成。'), sources: [] };
          if (scenarioQuestion && (!side.diagnosis.scenarios.some(item => item.kind === chatKind) || side.diagnosis.kind === 'carbon' && session.budgetWorkspace.companionScenarioKey !== budgetConversationScope(side.diagnosis, { kind: chatKind, pending: false }))) return { answer: name + '：本侧没有本次有效情景结果，仅保留基准依据，不能推断试算变化。', sources: [] };
          try {
            const target = conversationRecord(side.round, { kind: scenarioQuestion ? chatKind : 'baseline', pending: false });
            const reply = await requestRecordAnswer(target, text, attachments);
            const message = reply.messages.at(-1)!;
            return { answer: name + '（' + (message.mode === 'deepseek' ? 'AI分析' : '程序基础分析') + '）\n' + message.answer,
              sources: [{ id: side.round.analysisId, label: name + ' · ' + side.round.analysisId }, ...(message.sources ?? [])] };
          } catch (error) { return { answer: name + '：' + (error instanceof Error ? error.message : '本侧回答失败，可重试。'), sources: [] }; }
        }));
        const record = appendAssistantMessage(currentRecord, { analysisId: currentRecord.analysisId, text, attachments,
          answer: replies.map(reply => reply.answer).join('\n\n') + (kinds.length > 1 ? '\n\n缺少另一侧有效依据，暂不能形成综合判断。' : ''),
          mode: 'local', sources: replies.flatMap(reply => reply.sources) });
        try { persistRecord(record); update({ sending: false, draft: '', attachments: [] }); }
        catch { update({ sending: false, draft: '', attachments: [], pendingSave: record, messageError: '回答尚未保存，请重试保存。' }); }
        return;
      }
      let parsedInput: ReturnType<typeof budgetConversationInput>;
      let answered: AssistantConversationRecord | undefined;
      if (budgetResult) {
        try {
          parsedInput = budgetConversationInput(budgetResult, text, attachments, chatKind);
        } catch (error) {
          // Free-form energy requests may use the existing evidence-checked model tool.
          if (!(error instanceof UnrecognizedBudgetParameters) || budgetResult.kind !== 'energy'
            || latest?.conversation?.mode !== 'deepseek' || attachments.length) throw error;
        }
        if (!parsedInput) {
          if (chatChanged) throw new Error('该情景的参数已更新。请从卡片点击「深入分析」引用最新试算，或选择基准预算快捷追问。');
          answered = await requestRecordAnswer(currentRecord, text, attachments, undefined, verified => { parsedInput = verified; });
        }
      }
      const input = parsedInput;
      let record: AssistantConversationRecord;
      if (input && latest && budgetResult) {
        const { scenarios } = await requestAssistant<{ scenarios?: BudgetScenario[] }>('budget-scenario', {
          ...input,
          ...(input.kind === 'production' && budgetResult.kind === 'energy' && { originalPlan: budgetResult.budget.forecastMonths.map((_,i)=>Number(session.budgetWorkspace.drafts.production?.['original-'+(budgetResult.budget.actual.length+i+1)] || NaN)) }),
          analysisId: latest.analysisId,
        });
        const scenario = scenarios?.find(item => item.kind === input.kind);
        if (!scenarios || !scenario) throw new Error('方案试算未完成，请重试。');
        const diagnosis = { ...budgetResult, scenarios };
        const round = { ...latest, diagnosis };
        const context = { kind: input.kind, pending: false };
        const review = reviewAnnualBudget(diagnosis, context);
        const targetRecord = conversationRecord(round, context);
        const comparePlan = scenario.reference ? '原计划预测' : '基准预测';
        const change = scenario.delta === 0 ? '与'+comparePlan+'持平。'
          : '较'+comparePlan + (scenario.delta > 0 ? '增加 ' : '减少 ') + budgetAmount(Math.abs(scenario.delta)) + ' ' + diagnosis.budget.unit + '。';
        const gap = review.estimatedDifference ?? review.gap;
        const difference = gap === null ? '' : (diagnosis.carbonMonthly ? '覆盖估算' : '') + (gap > 0 ? '超额 ' : '余量 ') + budgetAmount(Math.abs(gap)) + ' ' + diagnosis.budget.unit;
        const answer = [review.label + ' · 全年预计 ' + budgetAmount(scenario.yearEnd) + ' ' + diagnosis.budget.unit,
          change, [review.rateNote, difference].filter(Boolean).join(' · '),
          diagnosis.carbonMonthly && '按已覆盖来源估算，正式差额待核对。'].filter(Boolean).join('\n');
        const continuing = currentRecord.scenario?.kind === input.kind && /改为|调整为|重新试算/.test(text);
        record = appendAssistantMessage({ ...targetRecord, summary: review.summary,
          messages: continuing ? currentRecord.messages : targetRecord.messages,
          firstQuestion: continuing ? currentRecord.firstQuestion : targetRecord.firstQuestion },
          { analysisId: latest.analysisId, text, answer, mode: 'local',
            attachments: attachments.map(({ id, fileName, size }) => ({ id, fileName, size })) });
        const drafts = Object.fromEntries(scenario.months.map(item => ['month-' + item.month, String(item.input)]));
        changeSession(current => ({
          rounds: current.rounds.map(item => item.analysisId === latest.analysisId ? round : item),
          budgetChat: { kind: input.kind, scenarioKey: targetRecord.scenarioKey! },
          budgetWorkspace: { ...current.budgetWorkspace, selected: input.kind, editing: input.kind,
            dirty: { ...current.budgetWorkspace.dirty, [input.kind]: false },
            drafts: { ...current.budgetWorkspace.drafts, [input.kind]: { ...drafts, source: scenario.source,
              ...(input.carbonParameters && { productionUnit: input.carbonParameters.productionUnit ?? '',
                intensity: String(input.carbonParameters.intensity) }) } } },
        }));
      } else {
        record = answered ?? await requestRecordAnswer(currentRecord, text, attachments, supplement);
      }
      const scroller = activeConversation.current;
      if (balance && messages.length && scroller && scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight > 100) {
        keepReplyPosition.current = true;
        setUnreadReply(record.id);
      }
      const completed = { sending: false, draft: '', attachments: [], siteChoice: undefined };
      try {
        persistRecord(record);
        update(completed);
      } catch {
        update({ ...completed, pendingSave: record, messageError: '回答尚未保存到此浏览器，请重试保存。' });
      }
    } catch (error) {
      const reason=error instanceof Error ? error.message : '本次问答未完成，请重试。';
      update({ sending: false, budgetParameterQuestion: error instanceof BudgetParameterQuestion ? error : undefined, messageError: /DeepSeek|服务端密钥|JSON|模型输出|结构化校验/i.test(reason) ? '智能问答服务暂不可用，问题已保留，可稍后重试。' : reason });
    } finally {
      inFlight.current.delete(requestKey);
    }
  }

  const report = paired ? sides.flatMap(side => sessions[budgetSessionKey(side.snapshot)]?.rounds ?? []).find(round => round.analysisId === reportId)
    : cost || budget ? session.rounds.find(round => round.analysisId === reportId)
    : latest?.analysisId === reportId && !obsolete ? latest : undefined;
  const costReport = report && 'rows' in report.diagnosis ? report.diagnosis : undefined;
  const balanceReport = report && 'highlights' in report.diagnosis ? report.diagnosis : undefined;
  const budgetReport = report && 'budget' in report.diagnosis ? report.diagnosis : undefined;
  const primarySide = sides.find(side => side.diagnosis && side.round?.analysisId === reportId);
  const otherSide = drawerReport && primarySide && budgetReport ? sides.find(side =>
    side.round && side.diagnosis && side.diagnosis.kind !== budgetReport.kind && side.diagnosis.year === budgetReport.year
    && side.diagnosis.scope === budgetReport.scope && side.diagnosis.cutoff === budgetReport.cutoff
    && side.snapshot.current.scopeId === primarySide.snapshot.current.scopeId
    && (reportScenario === 'baseline' || side.diagnosis.scenarios.some(s => s.kind === reportScenario)
      && session.budgetWorkspace.companionScenarioKey === budgetConversationScope(
        side.diagnosis.kind === 'carbon' ? side.diagnosis : budgetReport, {kind:reportScenario,pending:false}))) : undefined;
  const otherContext = reportScenario;
  const otherOpening = otherContext === 'baseline' ? otherSide?.round?.opening : otherSide?.diagnosis &&
    otherSide.round?.scenarioOpenings?.[budgetConversationScope(otherSide.diagnosis, {kind:otherContext,pending:false})];
  const reportOpening = reportScenario === 'baseline' ? report?.opening : budgetReport && report?.scenarioOpenings?.[budgetConversationScope(budgetReport, {kind: reportScenario, pending: false})];
  const balanceResult = latest && 'highlights' in latest.diagnosis ? latest.diagnosis : undefined;
  const costResult = latest && 'rows' in latest.diagnosis ? latest.diagnosis : undefined;
  const budgetResult = latest && 'budget' in latest.diagnosis ? latest.diagnosis : undefined;
  const fallbackBudgetSide = paired && (!budgetResult || obsolete) ? sides.find(side => side.diagnosis && side.round) : undefined;
  const config: AssetAiConfig | undefined = report && !budgetReport && !costReport && !report.balanceReport ? {
    tone: budget ? 'aiBudget' : cost ? 'aiAnalysis' : 'aiBalance', title,
    reportTitle: budget ? budgetLabel + '执行与年末研判报告' : cost ? '用能成本分析与优化策略报告' : '能源平衡与能效诊断报告',
    previewOnly: true, localBalanceDiagnosis: balanceReport,
    description: '基于当前期间原型台账的诊断', period: context.period, scope: context.organization ?? '全企业',
    cutoff: balance?.cutoff ?? '未记录', level: '企业范围综合诊断',
    reasoningType: cost ? '成本与用量对照' : '能源差额追踪、强度变化分解和运行指标核对',
    judgement: report.diagnosis.summary, logic: balanceReport?.relationships.join(' ') ?? '',
    evidence: report.evidence,
    priorityAction: report.diagnosis.recommendations.join(' ') || '继续观察台账覆盖和下一期指标变化。',
    uncertainty: report.diagnosis.limitations.join(' ') || '以当前可用台账覆盖为准。',
    inputs: cost ? ['能源成本、能源消费台账'] : ['能源平衡、能耗和运营台账', '页面诊断规则'],
  } : undefined;

  async function openHistoricalReport(round: Round) {
    if (budget && round.revision) {
      try {
        const { analysis } = await requestAssistant<{ analysis: { diagnosis: BudgetDiagnosis; analysisId: string } }>('budget-version', { analysisId: round.analysisId });
        if (analysis.analysisId !== round.analysisId) throw new Error('预算修订与所选记录不一致。');
        changeSession(current => ({ rounds: current.rounds.map(item => item.analysisId === round.analysisId ? { ...item, diagnosis: analysis.diagnosis } : item) }));
      } catch (error) {
        update({ analysisError: error instanceof Error ? error.message : '读取预算修订失败。' });
        return;
      }
    }
    setReportScenario('baseline');
    setReportId(round.analysisId);
  }

  async function openSavedReport(record: AssistantConversationRecord) {
    if (record.budgetVersion) { setSavedBudgetReport(record); return; }
    try {
      const saved = await requestAssistant<Pick<BalanceReportProps, 'diagnosis' | 'version' | 'facts'>>('history-report', {
        analysisId: record.analysisId, revision: record.revision,
      });
      if (!hasBalanceReport(saved.diagnosis)) throw new Error('此轮尚未形成有效分析结论。');
      setPinnedReport({ title: '能效平衡与优化分析报告', scope: record.scope, period: record.period, cutoff: record.cutoff ?? '未记录',
        generatedAt: record.generatedAt, analysisId: record.analysisId, ...saved });
      setReportId(record.analysisId);
    } catch (error) {
      notify(error instanceof Error ? error.message : '读取历史报告失败，请重试。');
    }
  }

  function restoreScopeFromHistory() {
    const previous = historyReturnScope.current;
    historyReturnScope.current = undefined;
    if (previous) {
      setBudgetKind(previous.budgetKind);
      onApplyHistoryFilters?.(previous.filters, previous.pageKind);
    }
  }

  const availableBalanceReport = balance && !obsolete && hasBalanceReport(latest?.balanceReport?.diagnosis) ? latest?.balanceReport : undefined;
  const balanceCutoff = !obsolete && latest?.balanceReport?.cutoff;
  const reportDisabled = confirmClose || (balance ? !availableBalanceReport : !latest || obsolete || session.busy);
  const reanalysisAction = budget && latest && !obsolete &&
    <Button disabled={session.sending || openingBusy} onClick={() => void analyze(true)}>按本轮依据重新研判</Button>;
  const analysisActions = <div className={styles.reportActions}>
    {(stale || session.analysisError) && <Button disabled={session.busy} onClick={() => void analyze()}>
      {stale ? (balance ? '重新分析' : '使用最新依据重新分析') : '重试分析'}
    </Button>}
    {reanalysisAction}
  </div>;
  const budgetBasis = budgetResult && <div>
    <p>数据来源：{budgetResult.annual ? budgetResult.annual.task + '（核算版本 v' + budgetResult.annual.version + '） · ' + budgetResult.annual.boundary
      : budgetResult.carbonMonthly ? budgetResult.carbonMonthly.source + ' · ' + budgetResult.carbonMonthly.historySource
        : budgetResult.kind === 'carbon' ? '同边界核算依据待补齐' : '月度能源消费折标台账、年度预算及可用生产台账'}。</p>
    {budgetResult.production && <p>企业产量口径 · {budgetResult.production.basis}</p>}
    <ul>{budgetResult.limitations.map(item => <li key={item}>{item}</li>)}</ul>
  </div>;
  const attachmentCards = session.attachments.length > 0 && <div className={styles.attachments} aria-label="待发送附件">
    {session.attachments.map((item) => {
      const preview = item.preview && <>
        {item.analysisId && /\.xlsx$/i.test(item.fileName) && !item.operatingLog && <p>停机通电核查所用台账的表头为用能单元、日期、设备、运行时长(h)、停机通电时长(h)。</p>}
        {item.preview.notices.map((notice) => <p key={notice}>{notice}</p>)}
        {item.preview.excerpts.map(({ location, text }) => <section key={location}>
          <strong>{location}</strong>
          <pre>{text}</pre>
        </section>)}
      </>;
      return <div key={item.id}>
        <span>{item.fileName} · {formatSize(item.size)}</span>
        <small>{item.status === 'uploading' ? (cost || facts ? '上传并解析中…' : '上传中…')
          : item.preview?.status === 'failed' ? '解析失败'
          : item.preview?.status === 'partial' ? '部分识别，待确认'
          : item.analysisId && !item.operatingLog ? '预览完成 · 待发送'
          : item.operatingLog ? '解析完成 · 待发送'
          : item.preview?.status === 'parsed' ? '待确认'
          : item.status === 'received' ? '已接收' : item.error}</small>
        {preview && (cost
          ? <div className={styles.attachmentPreview}>{preview}</div>
          : <details className={styles.attachmentPreview} open={item.preview?.status === 'failed' || undefined}>
            <summary>查看解析结果</summary>{preview}
          </details>)}
        <button type="button" disabled={session.sending} onClick={() => changeSession((current) => ({
          attachments: current.attachments.filter((file) => file.id !== item.id), messageError: '',
        }))}>移除</button>
      </div>;
    })}
  </div>;

  return <>
    <AiAssistantEntry requirementId={budget ? 'REQ-AI-BUDGET' : cost ? 'REQ-AI-ANALYSIS' : 'REQ-AI-BALANCE'} title={title}
      {...entryCopy} onStart={() => { if (budget) { setBudgetKind(null); setReportId(''); setDrawerReport(false); setScenarioExpanded(false); } setOpen(true); setHistoryOpen(false); }} />
    {open && <Drawer title={title} width={900} modal
      onClose={() => {
        if ((draftPresent || pendingSave || historyHasDraft) && !session.sending) {
          setConfirmClose(true);
          return;
        }
        if (historyOpen) restoreScopeFromHistory();
        setOpen(false);
      }}
      className={`${styles.drawer} ${styles.balanceDrawer} ${styles.efficiencyDrawer} ${balance ? styles.optimizationDrawer : budget ? styles.energyBudgetDrawer : styles.costDrawer}`}
      overlayClassName={styles.overlay} bodyClassName={styles.body}
      titleIcon={<span className={styles.efficiencyTitleIcon}><BalanceDrawerIcon name="assistant" /></span>}
      subtitle={!historyOpen && <div className={styles.balanceHeaderMeta}><p className={styles.period}>{organization} · {context.period}{scope !== organization && ' · ' + scope}{!paired && budgetResult && !obsolete && ' · ' + budgetResult.cutoff}
        {!budget && ' · ' + (costResult && !obsolete ? costBusinessState(costResult) : displayAssistantState(balanceResult && !obsolete ? balanceResult.reportContext?.dataState : undefined))}</p>
      </div>}
      footer={historyOpen || confirmClose ? <></> : <form className={styles.composer} onSubmit={(event) => { event.preventDefault(); void sendQuestion(); }}>
        <label className={styles.inputLabel} htmlFor="balance-ai-message"><BalanceDrawerIcon name="chat" /> {budget ? '智能分析与追问' : balance ? '分析追问或描述现场情况' : '继续智能分析'}</label>
        {balance && balanceResult && !obsolete && !confirmClose && !choice?.correctsRequestId && <BalanceQuickQuestions diagnosis={balanceResult} facts={balance.facts}
          period={context.period} disabled={session.sending} onQuestion={prepareQuestion} />}
        {!paired && budgetResult && !obsolete && !confirmClose && <BudgetQuickQuestions diagnosis={budgetResult} disabled={session.sending || session.budgetWorkspace.busy} onQuestion={question => {
          update({ budgetChat: {kind:'baseline',scenarioKey:budgetConversationScope(budgetResult)} }); prepareQuestion(question);
        }} />}
        {paired && sides.some(side => side.diagnosis) && <div className={styles.efficiencyQuickQuestions}>{(
          chatKind !== 'baseline' && !session.budgetWorkspace.dirty[chatKind]
            ? ['本次情景怎样影响全年预算？', '本次试算用了哪些假设？']
            : sides.flatMap(side => side.diagnosis?.kind === 'energy' ? ['用能预算需要关注什么？']
              : side.diagnosis?.kind === 'carbon' ? [side.diagnosis.budget.carbonScope === 'complete' ? '哪些来源对碳预算影响最大？' : '碳预算比较还缺哪些依据？'] : [])
        ).map(text => <button key={text} type="button" disabled={session.sending} onClick={() => { update({ budgetChat: undefined }); prepareQuestion(text); }}>{text}</button>)}</div>}
        {costResult && !obsolete && !confirmClose && <CostQuickQuestions diagnosis={costResult} period={context.period} disabled={session.sending} onQuestion={prepareQuestion} />}
        {(observation || sourceFile?.status === 'received') && facts && <div className={styles.siteIntake} aria-label="现场资料关联">
          {sourceFile && (!operatingLog || !canRecord) ? <p role="status">
            {staleFile ? '附件属于上次分析，请移除后重新上传。'
              : sourceFile.preview?.status === 'failed' ? '附件无法读取，可移除后重传或仅发送文字。'
              : !operatingLog ? '发送后保留附件预览，资料待核实。'
              : '台账对象或期间与本轮范围或输入说明不符，请核对后再发送。'}
          </p> : <>
            {targetId && targetPeriod === expectedPeriod && <p>发送后关联到 {siteObjects.find(object => object.id === targetId)?.name} · {context.period}，待核实。</p>}
            {!sourceFile && (targetId ? <button type="button" disabled={session.sending} onClick={() => update({ siteChoice: { ...choice, objectId: '' } })}>更改对象</button> :
              <label>涉及哪个用能单元？
                <select value="" disabled={session.sending} onChange={event => update({ siteChoice: { ...choice, objectId: event.target.value } })}>
                  <option value="">请选择</option>
                  {siteObjects.map(object => <option key={object.id} value={object.id}>{object.name} · {object.kind} · {object.parent}</option>)}
                </select>
              </label>)}
            {!sourceFile && !targetPeriod && <label><input type="checkbox" disabled={session.sending}
              onChange={event => update({ siteChoice: { ...choice, periodConfirmed: event.target.checked } })}/>确认发生在 {context.period}</label>}
            {targetPeriod && targetPeriod !== expectedPeriod && <p role="status">说明的发生期间与本轮不同，请修改输入或切换分析期间。</p>}
            {!sourceFile && <button type="button" disabled={session.sending} onClick={() => update(choice?.correctsRequestId
              ? { draft: '', siteChoice: undefined } : { siteChoice: { ordinary: true } })}>{choice?.correctsRequestId ? '取消更正' : '仅作为普通消息'}</button>}
          </>}
        </div>}
        {facts && attachmentCards}
        <div className={styles.efficiencyInput}>
          <button type="button" className={styles.attachButton} aria-label="添加附件" title="添加附件"
            disabled={session.sending || Boolean(facts && (!latest || obsolete || session.attachments.length || choice?.correctsRequestId)) || Boolean(cost && session.attachments.some(item => item.status === 'uploading'))}
            onClick={() => fileInput.current?.click()}>
            <BalanceDrawerIcon name="attach" />
          </button>
          <textarea ref={messageInput} id="balance-ai-message" value={session.draft} maxLength={2000} disabled={session.sending} readOnly={Boolean(choice?.correctsRequestId)}
            placeholder={budget ? '追问预算问题、描述试算情景或补充资料…' : cost ? '继续提问，或补充能源账单及运行资料...' : '继续提问、上传资料，或输入「现场说明：…」'} onChange={(event) => update({ draft: event.target.value, siteChoice: undefined })} />
          <button type="submit" className={styles.primary} disabled={!sendAllowed}>
            {!session.sending && !openingBusy && <BalanceDrawerIcon name="send" />}
            {session.sending ? '处理中…' : openingBusy ? '分析中…' : '发送'}
          </button>
          <input ref={fileInput} hidden type="file" accept={facts || cost ? costAttachmentAccept : fileAccept} multiple={!facts && !cost} onChange={(event) => {
            Array.from(event.target.files ?? []).forEach((file) => void uploadFile(file));
            event.currentTarget.value = '';
          }} />
        </div>
        {budget && session.attachments.some(item => item.preview?.status === 'parsed') && <small>试算月度表可发送「按附件试算」。</small>}
        {!cost && session.attachments.some(item => item.status === 'received' && !item.preview)
          && <small>未读取正文的附件可留作核查，请在对话中说明需采用的数据。</small>}
        <div className={unifiedStyles.footerActions} role="group" aria-label="分析记录与报告">
          <button ref={historyButton} type="button" onClick={() => setHistoryOpen(true)}>分析记录</button>
          <button type="button" className={unifiedStyles.reportPrimary}
            disabled={paired ? !sides.some(side => side.round && side.diagnosis) || session.budgetWorkspace.busy : reportDisabled}
            onClick={() => {
              if (paired) {
                const side = sides.find(item => item.round && item.diagnosis);
                if (!side?.round || !side.diagnosis) return;
                setDrawerReport(true);
                setReportScenario(selectedScenario !== 'baseline' && !session.budgetWorkspace.dirty[selectedScenario]
                  && side.diagnosis.scenarios.some(item => item.kind === selectedScenario) ? selectedScenario : 'baseline');
                setReportId(side.round.analysisId);
              } else if (availableBalanceReport) {
                setPinnedReport(availableBalanceReport);
                setReportId(availableBalanceReport.analysisId ?? '');
              } else if (latest && !balance) {
                setReportScenario(budgetResult && selectedScenario !== 'baseline' && !session.budgetWorkspace.dirty[selectedScenario]
                  && budgetResult.scenarios.some(item => item.kind === selectedScenario) ? selectedScenario : 'baseline');
                setReportId(latest.analysisId);
              }
            }}>查看完整报告</button>
        </div>
      </form>}>
      {historyOpen && <div className={styles.historyHost} hidden={confirmClose}><AssistantHistory records={historyRecords} title={title} formatSize={formatSize}
        serverOrganization={balance && (latest?.serverSaved || session.analysisError || historyRecords.some(record => record.serverSaved)) ? organization : undefined}
        onSavedReport={openSavedReport}
        current={{ kind: historyKind, period: context.period, scope, fingerprint, comparisonPeriod }}
        onSave={persistRecord}
        onUnsavedChange={setHistoryHasDraft}
        onReturn={() => {
          restoreScopeFromHistory();
          setHistoryOpen(false);
          requestAnimationFrame(() => historyButton.current?.focus());
        }}
        analysisBusy={session.busy || session.sending || Boolean(pendingSave)}
        onAnalyze={(scenario) => { historyReturnScope.current = undefined; setHistoryOpen(false); void analyze(false, scenario); }}
        onApplyScope={onApplyHistoryFilters ? (record) => {
          const filters = historyPageFilters(record);
          if (!filters || record.scope !== scope) return undefined;
          return () => {
            if (pageFilters && !historyReturnScope.current) {
              historyReturnScope.current = { filters: pageFilters, pageKind: pageBudget?.current.kind ?? historyKind, budgetKind };
            }
            if (budget) setBudgetKind(null);
            onApplyHistoryFilters(filters, record.kind);
          };
        } : undefined}
        reportIds={cost || budget ? session.rounds.map((round) => round.analysisId) : []}
        onReport={(id) => {
          const round = session.rounds.find((item) => item.analysisId === id);
          if (round) void openHistoricalReport(round);
        }}
      /></div>}
      {(!historyOpen || confirmClose) && <div className={styles.conversation} ref={activeConversation}
>
        {confirmClose ? <section className={styles.context} role="alert">
          <h3>{pendingSave || historyHasDraft ? '有尚未发送或保存的对话内容' : '有尚未发送的问题或附件'}</h3>
          <div className={styles.reportActions}>
            <Button onClick={() => setConfirmClose(false)}>继续编辑</Button>
            <Button onClick={() => { update({ draft: '', attachments: [], siteChoice: undefined, messageError: '', pendingSave: undefined }); restoreScopeFromHistory(); setConfirmClose(false); setOpen(false); }}>放弃并关闭</Button>
          </div>
        </section> : <>
          {balance && currentRecord && unreadReply === currentRecord.id && <button type="button" className={styles.jumpReply} onClick={() => {
            setUnreadReply('');
            activeConversation.current?.querySelector('[role="log"] > article:last-child')?.scrollIntoView?.({ block: 'start' });
          }}>跳到最新回答</button>}
          {!paired && session.busy && <p className={styles.autoStatus} role="status">正在分析当前期间的数据…</p>}
          {!paired && session.analysisError && <p role="alert" className={styles.warning}>{session.analysisError}</p>}
          {!paired && stale && <p role="status" className={styles.warning}>{balance
            ? '当前期间的分析依据已更新。重新分析后可继续提问或导出报告。'
            : '分析依据已更新，请重新分析后继续提问或导出报告。'}</p>}
          {balanceResult && !obsolete && <div key={latest?.analysisId} className={styles.currentAnalysis}>
            <BalanceAssistantResult diagnosis={balanceResult} facts={balance?.facts} period={context.period}
            analysisState={latest?.analysisState} cutoff={balanceCutoff && !['未记录','待数据源提供'].includes(balanceCutoff) ? balanceCutoff : undefined} version={latest?.balanceReport?.version} opening={latest?.opening} modelConfigured={latest?.conversation?.mode === 'deepseek'} disabled={session.sending || Boolean(choice?.correctsRequestId)}
            onRetry={() => { if (latest) void generateOpening(latest); }} onQuestion={prepareQuestion}
            onInvestigate={latest ? investigateOpportunity : undefined} />
          </div>}
          {!paired && latest && obsolete && <section className={styles.diagnosis} aria-label="当前分析结果">
            <small>上次分析 · {latest.generatedAt}</small><p>{latest.diagnosis.summary}</p>
          </section>}
          {latest && !obsolete && costResult && <CostAssistantResult key={latest.analysisId} diagnosis={costResult} period={context.period} scope={cost?.scope ?? context.organization ?? '全企业'}
            opening={latest.opening} configured={latest.conversation?.mode === 'deepseek'} disabled={session.sending || openingBusy}
            onJudge={() => void generateOpening(latest, true)} onQuestion={prepareQuestion} />}
          {paired && <UnifiedBudgetOverview sides={sides} judgmentSides={judgmentSides} loading={pairedJudgmentLoading}
            disabled={session.sending} onRetry={input => void analyze(false, 'baseline', input)}/>}
          {fallbackBudgetSide?.diagnosis && fallbackBudgetSide.round && <BudgetAssistantResult key={fallbackBudgetSide.round.analysisId}
            unified diagnosis={fallbackBudgetSide.diagnosis} analysisId={fallbackBudgetSide.round.analysisId} units={fallbackBudgetSide.snapshot.units}
            configured opening={fallbackBudgetSide.round.opening} locked={session.sending}
            onRetry={() => void generateOpening(fallbackBudgetSide.round!, true)}
            onQuestion={prepareQuestion}
            workspace={{ ...session.budgetWorkspace, scenarioExpanded }}
            onWorkspace={patch => {
              if (patch.scenarioExpanded !== undefined) setScenarioExpanded(patch.scenarioExpanded);
              changeSession(current => ({ budgetWorkspace: { ...current.budgetWorkspace, ...patch }, ...(patch.selected === 'baseline' && patch.editing === undefined ? { budgetChat: undefined } : {}) }));
            }}
            onScenarios={scenarios => changeSession(current => ({ rounds: current.rounds.map(round => round.analysisId === fallbackBudgetSide.round!.analysisId && 'budget' in round.diagnosis ? { ...round, diagnosis: { ...round.diagnosis, scenarios } } : round) }), budgetSessionKey(fallbackBudgetSide.snapshot))}
          />}
          {latest && !obsolete && budgetResult && <BudgetAssistantResult key={latest.analysisId} diagnosis={budgetResult} analysisId={latest.analysisId}
              unified={paired} companion={sides.find(side => side.snapshot.current.kind === 'carbon')?.diagnosis}
              companionAnalysisId={sides.find(side => side.snapshot.current.kind === 'carbon')?.round?.analysisId}
              onCompanionScenarios={scenarios => {
                const side = sides.find(item => item.snapshot.current.kind === 'carbon');
                if (!side?.round) return;
                changeSession(current => ({ rounds: current.rounds.map(round => round.analysisId === side.round!.analysisId && 'budget' in round.diagnosis ? { ...round, diagnosis: { ...round.diagnosis, scenarios } } : round) }), budgetSessionKey(side.snapshot));
              }}
              units={budget?.units ?? []}
              opening={selectedOpening} configured={latest.conversation?.mode === 'deepseek'} locked={session.sending}
              onRetry={() => void generateOpening(latest, true, selectedScenario)} onQuestion={question => { update({ budgetChat: undefined }); prepareQuestion(question); }}
              workspace={paired ? { ...session.budgetWorkspace, scenarioExpanded } : session.budgetWorkspace} onWorkspace={(patch) => {
                if (paired && patch.scenarioExpanded !== undefined) setScenarioExpanded(patch.scenarioExpanded);
                changeSession(current => current.rounds.at(-1)?.analysisId === latest.analysisId
                  ? { budgetWorkspace: { ...current.budgetWorkspace, ...patch },
                    ...(paired && patch.selected === 'baseline' && patch.editing === undefined ? { budgetChat: undefined } : {}) } : {});
              }}
              onScenarios={(scenarios) => {
                changeSession((current) => ({
                  rounds: current.rounds.map((round) => round.analysisId === latest.analysisId && 'budget' in round.diagnosis
                    ? { ...round, diagnosis: { ...round.diagnosis, scenarios } } : round),
                }));
              }} />}
          {cost && (stale || session.analysisError) && analysisActions}
          {!paired && !balance && !cost && !(budgetResult && !obsolete && latest) && (latest ? <details className={styles.balanceRecords} open={stale || Boolean(session.analysisError) ? true : undefined}>
          <summary>分析依据与使用说明</summary>
          <small>本轮分析生成于 {latest.generatedAt}</small>
          {budgetBasis}
          {budgetResult?.method && <p>{budgetResult.method}</p>}
          <p className={styles.reportFootnote}>{(latest.conversation?.mode === 'deepseek' ? '智能问答使用本轮预算分析和计算依据。' : '本地规则问答使用本轮预算数据和已有计算。') + ' 情景试算与追问均为只读分析。'}</p>
          {analysisActions}
          </details> : analysisActions)}
          {!paired && budgetResult && !obsolete && (stale || session.analysisError) && analysisActions}
          {balance && latest && !obsolete && !latest.analysisState && !availableBalanceReport &&
            <p role="status" className={styles.autoStatus}>本轮尚未形成有效分析结论</p>}
          {balance && (stale || session.analysisError) && analysisActions}
          {hiddenTurns > 0 && currentRecord && <button type="button" className={styles.historyMore} onClick={() => {
            const scroller = activeConversation.current;
            if (scroller) scrollAnchor.current = { scroller, height: scroller.scrollHeight, top: scroller.scrollTop };
            setOlderTurns({ id: currentRecord.id, count: visibleTurnCount + 20 });
          }}>加载更早消息</button>}
          <div role="log" aria-label="当前对话" className={!balance ? styles.assistantConversation : undefined}>
            {messages.slice(hiddenTurns).map((message, index) => (
              <BalanceChatTurn key={message.requestId ?? message.analysisId + (hiddenTurns + index)} message={message}
                historical={obsolete || message.analysisId !== latest?.analysisId} attachmentSize={formatSize} assistantName={title}
                corrected={Boolean(message.requestId && messages.some(turn => turn.supplement?.correctsRequestId === message.requestId))}
                onCorrect={facts && message.supplement && !message.attachments.length && message.requestId && !obsolete && !draftPresent && !session.sending
                  ? () => {
                    update({ draft: message.text, siteChoice: { objectId: '', correctsRequestId: message.requestId, periodConfirmed: true } });
                    messageInput.current?.focus();
                  } : undefined} />
            ))}
          </div>
          {!facts && attachmentCards}
          {session.messageError && <div className={styles.warning} role="alert">
            {session.messageError}
            {pendingSave ? <Button onClick={savePendingRecord}>重试保存</Button> : <> 已保留本次输入。
              {/已失效|情景已更新/.test(session.messageError) && !stale && <Button disabled={session.busy || session.sending} onClick={() => void analyze()}>重新分析</Button>}
            </>}
          </div>}
          <div ref={lastMessage} />
        </>}
      </div>}
    </Drawer>}
    {open && reportId && pinnedReport?.analysisId === reportId && hasBalanceReport(pinnedReport.diagnosis) && <BalanceReportPage {...pinnedReport} onClose={() => setReportId('')} />}
    {open && report && costReport && <BalanceReportPage key={report.analysisId} kind="cost" title="用能成本分析与优化策略报告"
      scope={costReport.analysisContext?.scope ?? cost?.scope ?? context.organization ?? '全企业'}
      period={costReport.analysisContext?.period ?? context.period} generatedAt={report.generatedAt}
      revision={report.revision} diagnosis={costReport} analysisId={report.analysisId} onClose={() => setReportId('')} />}
    {open && savedBudgetReport?.budgetVersion && <BalanceReportPage kind="budget" title={budgetReportTitle(savedBudgetReport.budgetVersion.diagnosis.kind)}
      diagnosis={savedBudgetReport.scenario?.kind === 'baseline' ? { ...savedBudgetReport.budgetVersion.diagnosis, scenarios: [] } : savedBudgetReport.budgetVersion.diagnosis} organization={savedBudgetReport.organization} period={savedBudgetReport.period}
      generatedAt={savedBudgetReport.generatedAt} revision={savedBudgetReport.revision} snapshotId={savedBudgetReport.budgetVersion.snapshotId}
      diagnosisId={savedBudgetReport.analysisId} scenarioContext={savedBudgetReport.scenario} judgmentText={savedBudgetReport.judgmentText}
      judgmentHasAi={savedBudgetReport.budgetVersion.hasAi} narrative={savedBudgetReport.budgetVersion.narrative} onClose={() => setSavedBudgetReport(undefined)} />}
    {open && report && budgetReport && <BalanceReportPage key={report.analysisId + ':' + reportScenario}
      kind="budget" title={otherSide ? '能碳预算完整分析报告' : budgetReportTitle(budgetReport.kind)}
      companion={otherSide?.round && otherSide.diagnosis ? {
        title: budgetReportTitle(otherSide.diagnosis.kind), organization: context.organization ?? '当前企业',
        diagnosis: { ...otherSide.diagnosis, scenarios: otherContext === 'baseline' ? [] : otherSide.diagnosis.scenarios.filter(item => item.kind === otherContext) },
        generatedAt: otherSide.round.generatedAt, diagnosisId: otherSide.round.analysisId, snapshotId: otherSide.round.snapshotId,
        revision: otherSide.round.revision, scenarioContext: {kind: otherContext, pending: false},
        judgmentText: otherOpening?.judgment ? otherOpening.answer : undefined,
        judgmentHasAi: otherOpening?.judgment?.items.some(item => item.origin === 'ai' || !!item.supplement),
        analysisId: otherSide.round.conversation?.mode === 'deepseek' ? otherSide.round.analysisId : undefined,
      } : undefined} organization={context.organization ?? '当前企业'}
      judgmentText={reportOpening?.judgment ? reportOpening.answer : undefined} judgmentHasAi={reportOpening?.judgment?.items.some(item => item.origin === 'ai' || !!item.supplement)}
      onNarrative={narrative => {
        const record = conversationRecord(report, { kind: reportScenario, pending: false });
        if (!record.budgetVersion) return;
        const saved = { ...record, budgetVersion: { ...record.budgetVersion, narrative } };
        try { persistRecord(saved); } catch { rememberRecord(saved); }
      }}
      revision={report.revision} snapshotId={report.snapshotId} diagnosisId={report.analysisId} period={budgetReport.year + '年度'} generatedAt={report.generatedAt}
      diagnosis={{ ...budgetReport, scenarios: reportScenario === 'baseline' ? [] : budgetReport.scenarios }}
      scenarioContext={{ kind: reportScenario, pending: false }} analysisId={report.conversation?.mode === 'deepseek' ? report.analysisId : undefined}
      onClose={() => { setDrawerReport(false); setReportId(''); }} />}
    {open && report && config && <AssetAiReportModal config={config}
      result={{ status: 'generated', generatedAt: report.generatedAt, analysisId: report.analysisId, snapshotVersion: report.analysisId }}
      onClose={() => setReportId('')} notify={notify} />}
  </>;
}

export { AnalysisAssistant as BalanceAiAssistant };
