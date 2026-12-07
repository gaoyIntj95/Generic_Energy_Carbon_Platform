import { baseDiagnosis, deepen, opportunityDiagnosis, type DiagnosisVersion } from './deepDiagnosis.ts';
import { evaluateBalance } from './rules.ts';
import { buildBalanceAnalysis } from './themes.ts';
import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import type { BalanceDiagnosis, BalanceFacts, BalanceIssue, BalanceOperatingLog, BalanceSupplement, BalanceSupplementInput } from '../../src/modules/energy-efficiency/balanceAiContract.ts';
import { balancePeriodKey } from '../../src/modules/energy-efficiency/balanceSupplementIntake.ts';
import { readOperatingLog } from './operatingLog.ts';
import { balanceAllocationRows } from '../../src/modules/energy-efficiency/balanceAiContract.ts';
import { answerFromFacts, answerOpportunity, buildAnnualComparison, buildBalanceReview, buildHighlights, buildReportContext } from './diagnosis.ts';
import type { CostDiagnosis, CostSnapshot } from '../../src/modules/energy-efficiency/costAiContract.ts';
import { answerCost, diagnoseCost } from './costDiagnosis.ts';
import { costWording, generateCostFullReport, validateCostInterpretation } from './costReport.ts';
import { budgetProfessionalTopic, buildBudgetProfessionalContext, parseBudgetSelections } from './budgetProfessional.ts';
import { generateBudgetInsightBrief, generateBudgetInsightNarrative } from './budgetInsights.ts';
import { generateBudgetJudgment } from './budgetJudgment.ts';
import { explicitBudgetQuestionKinds } from '../../src/modules/energy-efficiency/unifiedBudget.ts';
import { budgetQuestionPrefix, reviewAnnualBudget } from '../../src/modules/energy-efficiency/budgetReview.ts';
import { budgetModelForecast, predictBudget } from '../chronos/client.ts';
import { validateBudgetInterpretation, type BudgetReportReviewEvent } from './budgetReport.ts';
import type { CostFullReport } from '../../src/modules/energy-efficiency/costReportAnalysis.ts';
import { budgetConversationScope, type BudgetDiagnosis, type BudgetSnapshot } from '../../src/modules/energy-efficiency/budgetAnalysis.ts';
import { answerBudget, calculateBudgetScenario, diagnoseBudget } from './budgetDiagnosis.ts';
import type { BudgetScenario, BudgetScenarioContext } from '../../src/modules/energy-efficiency/budgetAnalysis.ts';
import { DeepSeekAgent, questionBudget, type ConversationTurn, type DeepSeekConfig, type ModelUsage } from './deepseek.ts';
import { buildAgentTools, type AgentData } from './agentTools.ts';
import { BalanceHistory } from './history.ts';
import { balanceReportState, hasBalanceAiReport, hasBalanceReport } from '../../src/modules/energy-efficiency/balanceNarrative.ts';
import type { AssistantConversationRecord, AssistantMessage } from '../../src/pages/newPrototype/assistantConversationHistory.ts';
import { costAttachmentAccept, costAttachmentMaxBytes, type CostAttachmentPreview } from '../../src/modules/energy-efficiency/costAttachment.ts';

export type BalanceAttachment = {
  id: string;
  fileName: string;
  mediaType: string;
  size: number;
  createdAt: string;
  status: 'received';
  preview?: CostAttachmentPreview;
  operatingLog?: BalanceOperatingLog;
  analysisId?: string;
};

type AttachmentInput = { fileName: string; mediaType: string; size: number; contentBase64: string };

type InvestigationResult = {
  status: 'accepted' | 'reused' | 'needs-data' | 'fallback' | 'no-increment';
  result: DiagnosisVersion;
  message: string;
};

export type BalanceSnapshot = { issues: BalanceIssue[]; facts?: BalanceFacts; diagnosis: BalanceDiagnosis };

const verificationRecords = [
  /班次|生产时段|停机时段|非生产时段/, /计量|分表|总表|抄表/,
  /运行时长|运行时间|启停|停机记录|设备状态/, /低负荷|负荷区间|负荷分布|负荷率/,
  /产量|业务量|供能量/, /产品结构|产品组合|产品批次|工艺质量/, /用能曲线|用电曲线/,
];
const verificationActions = [
  /待机|空转|空载|启停|停机|运行安排|运行方式|运行参数|设备组合|负荷调度|检查负荷|(?:核查|核对|检查|复核|对照).{0,24}(?:运行记录|运行时长|运行时间|运行状态|运行工况)/,
  /统计口径|计量|分表|总表|抄表|边界/,
  /产品结构|产品组合|产品批次|工艺参数|工艺质量|(?:核对|复核|重算|核实)(?:产量|业务量)分母/,
  /需求|供用匹配|供端|用端|供能可靠/,
];

function addsVerification(value: string, previous: string[]) {
  const branches = (line: string) => line.split(/若|如果/).slice(1)
    .map(branch => branch.split(/[。；]/)[0].split(/[，,](?:再|则|应|可)?/).at(-1) ?? '');
  const earlier = previous.flatMap(branches);
  const candidate = branches(value);
  const hasDistinctOutcomes = verificationActions.filter(pattern => candidate.some(branch => pattern.test(branch))).length >= 2;
  if (candidate.length < 2 || !hasDistinctOutcomes) return false;
  if (!earlier.length) return true;
  const addedDecision = verificationActions.some(pattern => candidate.some(branch => pattern.test(branch))
    && !earlier.some(branch => pattern.test(branch)));
  const addedRecord = verificationRecords.some(pattern => pattern.test(value) && !previous.some(line => pattern.test(line)));
  return addedDecision && addedRecord;
}

const allowedExtensions = new Set(['.pdf', '.xls', '.xlsx', '.doc', '.docx', '.png', '.jpg', '.jpeg', '.webp']);

export class BalanceAiService {
  private readonly model?: DeepSeekAgent;
  private readonly modelName?: string;
  private readonly conversations = new Map<string, ConversationTurn[]>();
  private readonly conversationScenarios = new Map<string, BudgetScenario[]>();
  private readonly answering = new Map<string, AbortController>();
  private readonly budgetOpening = new Map<string, AbortController>();
  private readonly openings = new Map<string, { answer: string; diagnosisId: string; mode?: 'deepseek' | 'local';
    sources?: { id: string; label: string }[] }>();
  private readonly attachments = new Map<string, BalanceAttachment>();
  private readonly snapshots = new Map<string, BalanceSnapshot>();
  private readonly costSnapshots = new Map<string, { snapshot: CostSnapshot; diagnosis: CostDiagnosis }>();
  private readonly costReports = new Map<string, Promise<CostFullReport>>();

  costReport(analysisId: string) {
    const round = this.costSnapshots.get(analysisId);
    if (!round) throw new Error('当前分析结果已失效，请重新分析。');
    const cached = this.costReports.get(analysisId);
    if (cached) return cached;
    const pending = generateCostFullReport(round.diagnosis, this.model);
    this.costReports.set(analysisId, pending);
    return pending;
  }
  private readonly productionRequests = new WeakMap<BudgetDiagnosis, symbol>();
  private readonly budgetSnapshots = new Map<string, { snapshot: BudgetSnapshot; diagnosis: BudgetDiagnosis; snapshotId: string; revision: number }>();

  readonly history?: BalanceHistory;
  private readonly savingTurns = new Set<string>();

  constructor(config: DeepSeekConfig | null = null, transport?: typeof fetch, historyPath?: string) {
    if (config) { this.model = new DeepSeekAgent(config, transport); this.modelName = config.model; }
    if (historyPath) this.history = new BalanceHistory(historyPath);
  }

  restoreSavedAnalysis(id: string, owner?: string) {
    const savedOwner = this.history?.owner(id);
    if (!savedOwner) return false;
    if (savedOwner !== owner) throw new Error('无法查看该分析记录。');
    if (!this.snapshots.has(id)) {
      const saved = this.history!.read(id)!;
      this.snapshots.set(id, saved.snapshot);
      this.versions.set(id, saved.versions);
    }
    return true;
  }

  recordSupplement(analysisId: string, text: string, input: unknown, attachmentIds: string[]) {
    const snapshot = this.snapshots.get(analysisId);
    const data = input as Partial<BalanceSupplementInput> | undefined;
    const object = snapshot?.facts?.objects.find(item => item.id === data?.objectId);
    const provider = typeof data?.provider === 'string' ? data.provider.trim() : '';
    const source = typeof data?.source === 'string' ? data.source.trim() : '';
    if (!snapshot?.facts || !object || !provider || provider.length > 100 || !source || source.length > 200 || !text.trim() || text.length > 2000) {
      throw new Error('请选择本轮分析中的对象，并填写提供者、来源和补充说明。');
    }
    const { year, grain, month } = snapshot.facts.period;
    if (data?.eventPeriod !== undefined && data.eventPeriod !== balancePeriodKey(snapshot.facts.period)) {
      throw new Error('资料发生期间与本轮不同，请切换到对应期间后补充。');
    }
    const supplement: BalanceSupplement = { objectId: object.id, object: object.name, provider, source, status: '待核实',
      period: grain === 'month' ? `${year} 年 ${month} 月` : `${year} 年度` };
    if (data?.eventPeriod) supplement.eventPeriod = data.eventPeriod;
    if (data?.correctsRequestId) supplement.correctsRequestId = data.correctsRequestId;
    const files = this.checkAttachments(attachmentIds, analysisId);
    if (files.some(file => file.analysisId) && (files.length !== 1 || !files[0].operatingLog)) {
      throw new Error('请移除未能识别的运行台账，重新上传或直接描述现场情况。');
    }
    const attachments = files.map(({ id, fileName, size }) => ({ id, fileName, size }));
    const file = files[0];
    const operatingLog = file?.operatingLog;
    if (!operatingLog) return { diagnosisId: analysisId, supplement, attachments, mode: 'local' as const,
      answer: data?.correctsRequestId ? '已更正现场说明的关联，仍待核实。' : '已记录现场说明，待核实。' };
    if (object.name !== operatingLog.object || data?.eventPeriod !== operatingLog.period || source !== file.fileName
      || snapshot.facts.objects.filter(item => item.name === object.name).length !== 1) {
      throw new Error('台账对象、发生期间或来源与本轮关联不符，请核对原文件或切换分析范围。');
    }
    const related = snapshot.diagnosis.analysis?.optimizationOpportunities?.some(opportunity =>
      opportunity.presentation?.focus === '电力单耗'
      && snapshot.diagnosis.analysis?.themes.some(theme => theme.id === opportunity.themeId && theme.objectId === object.id));
    const finding = operatingLog.stoppedPoweredRows > 0
      ? '台账 ' + operatingLog.rowCount + ' 条记录中，有 ' + operatingLog.stoppedPoweredRows + ' 条填有停机通电时长。'
        + (related ? '可核对这些时段是否与本轮电力单耗上升对应。' : '可先核对这些时段的设备用电。')
      : '所读记录未列出大于零的停机通电时长，可核对台账覆盖情况。';
    return { diagnosisId: analysisId, supplement: { ...supplement, operatingLog }, attachments, mode: 'local' as const,
      sources: operatingLog.excerpts.map(row => ({ id: file.id + ':' + row.location, label: file.fileName + ' · ' + row.location })),
      answer: finding + '\n请核对停机时段的分表电量或设备待机功率。目前只能将台账作为核查线索，原因和可节省用电量待核实。' };
  }

  async answerSaved(analysisId: string, requestId: string, question: string, attachmentIds: string[], revision?: number, signal?: AbortSignal, supplementInput?: unknown) {
    if (!question.trim() || question.length > 4000) throw new Error('请输入问题，单次最多 4000 字。');
    const history = this.history!;
    const existing = history.findTurn(analysisId, requestId);
    if (existing) {
      const data = supplementInput as Partial<BalanceSupplementInput> | undefined;
      const original = existing.supplement;
      const sameSupplement = original ? data?.objectId === original.objectId && typeof data.provider === 'string'
        && data.provider.trim() === original.provider && typeof data.source === 'string' && data.source.trim() === original.source
        && data.eventPeriod === original.eventPeriod && data.correctsRequestId === original.correctsRequestId
        : supplementInput === undefined;
      if (existing.text !== question || !sameSupplement || JSON.stringify(existing.attachments.map(item => item.id)) !== JSON.stringify(attachmentIds)) {
        throw new Error('重试的内容与原请求不一致。');
      }
      return { ...existing, diagnosisId: analysisId };
    }
    if (this.savingTurns.has(analysisId)) throw new Error('上一条问题仍在处理，请稍后重试。');
    this.savingTurns.add(analysisId);
    try {
      const attachments = this.checkAttachments(attachmentIds, analysisId).map(({ id, fileName, size }) => ({ id, fileName, size }));
      const availableVersions = this.versions.get(analysisId) ?? [];
      const activeRevision = revision ?? availableVersions.at(-1)?.revision;
      const activeVersion = activeRevision === undefined ? undefined : this.readDiagnosis(analysisId, activeRevision).result;
      if (supplementInput !== undefined) {
        const correction = (supplementInput as Partial<BalanceSupplementInput>)?.correctsRequestId;
        if (correction !== undefined) {
          const prior = typeof correction === 'string' ? history.findTurn(analysisId, correction) : undefined;
          if (typeof correction !== 'string' || !prior?.supplement || prior.attachments.length || attachmentIds.length || prior.text !== question) {
            throw new Error('只能更正本轮已有的纯文字现场说明。');
          }
          if (history.hasSupplementCorrection(analysisId, correction)) {
            throw new Error('这条现场说明已有更正，请打开分析记录查看最新关联。');
          }
        }
        const receipt = this.recordSupplement(analysisId, question, supplementInput, attachmentIds);
        const saved = history.append(analysisId, requestId, { analysisId, revision: activeRevision, requestId,
          text: question, ...receipt });
        return { ...saved, diagnosisId: analysisId };
      }
      const preview = this.recordAttachmentPreview(analysisId, attachmentIds);
      if (preview) {
        const saved = history.append(analysisId, requestId, { analysisId, revision: activeRevision, requestId, text: question, ...preview });
        return { ...saved, diagnosisId: analysisId };
      }
      const recent = history.messages(analysisId, undefined, 6);
      const recentQuestions = recent.messages.filter(turn => !turn.supplement);
      this.conversations.set(analysisId, recentQuestions.map(turn => ({ question: turn.text, answer: turn.answer })));
      const earlierPage = recent.before ? history.messages(analysisId, recent.before, 8) : undefined;
      const objects = this.snapshots.get(analysisId)?.facts?.objects ?? [];
      const terms = [...new Set(objects.flatMap(object => [object.name, ...object.consumption.map(energy => energy.name)]))]
        .filter(name => name.length > 1 && question.includes(name));
      const matches = earlierPage?.before ? history.matchingEarlierMessages(analysisId, earlierPage.before, terms) : [];
      const earlier = [...matches, ...(earlierPage?.messages ?? [])].filter(turn => !turn.supplement);
      const earlierTopics = earlier.map(turn => ({ question: turn.text.slice(0, 160), sources: turn.sources?.map(source => source.label).slice(0, 2) }));
      const reply = await this.answerIntelligently(analysisId, question, [...earlier, ...recentQuestions].map(turn => turn.text),
        attachmentIds, undefined, signal, undefined, earlierTopics, activeVersion);
      const saved = history.append(analysisId, requestId, { analysisId, revision: activeRevision, requestId,
        text: question, answer: reply.answer, mode: reply.mode, sources: reply.sources, attachments });
      return { ...saved, diagnosisId: analysisId };
    } finally { this.savingTurns.delete(analysisId); }
  }

  private readonly questionUsage = new Map<string, ModelUsage[]>();
  private readonly versions = new Map<string, DiagnosisVersion[]>();
  private readonly diagnosisAttempts = new Map<string, DiagnosisVersion>();
  private readonly investigations = new Map<string, { task: Promise<InvestigationResult>; controller: AbortController }>();
  private readonly activeDiagnosis = new Map<string, { task: Promise<void>; controller: AbortController }>();

  readDiagnosis(id: string, revision?: number) {
    const versions = this.versions.get(id);
    const version = revision === undefined ? versions?.at(-1) : versions?.[revision];
    if (!version) throw new Error('当前诊断版本已失效，请重新分析。');
    const pending = this.activeDiagnosis.has(id);
    const reportAvailable = hasBalanceReport(version.diagnosis);
    const display = { label: pending ? '智能分析进行中' : reportAvailable ? balanceReportState(version) : '数据不足',
      action: reportAvailable ? '查看完整报告' : undefined };
    const assessment = this.diagnosisAttempts.get(id);
    return { result: structuredClone(version), assessment: revision === undefined ? structuredClone(assessment) : undefined, pending, display, questionBudget, questionUsage:structuredClone(this.questionUsage.get(id) ?? []), latestRevision: versions!.length - 1 };
  }

  runDiagnosis(id: string, retry = false): Promise<void> {
    const running = this.activeDiagnosis.get(id);
    if (running) return running.task;
    const versions = this.versions.get(id);
    const snapshot = this.snapshots.get(id);
    if (!versions || !snapshot?.facts) throw new Error('当前分析已失效，请重新分析。');
    if ((versions.length > 1 || this.diagnosisAttempts.has(id)) && !retry) return Promise.resolve();
    const controller = new AbortController();
    const input = { ...snapshot, facts: snapshot.facts };
    const task = deepen(versions[0], input, versions.length, this.model, controller.signal).then(final => {
      if (controller.signal.aborted || !this.versions.has(id)) return;
      this.diagnosisAttempts.set(id, final);
      this.adoptDiagnosis(id, final, undefined, retry);
    }).finally(() => { this.activeDiagnosis.delete(id); });
    this.activeDiagnosis.set(id, { task, controller });
    return task;
  }

  private adoptDiagnosis(id: string, candidate: DiagnosisVersion, themeId?: string, regenerate = false) {
    const versions = this.versions.get(id)!;
    const latest = versions.at(-1)!;
    const targets = new Map(latest.targets.map(target => [target.key, target]));
    const items = new Map(latest.items.map(item => [item.targetKey, item]));
    let adopted = false;
    const firstEnhancement = latest.revision === 0 && !themeId;
    for (const item of candidate.items) {
      if (firstEnhancement && item.source !== 'ai') {
        items.set(item.targetKey, item);
        continue;
      }
      const previous = items.get(item.targetKey);
      if (item.source !== 'ai' || item.validation !== 'accepted') continue;
      const target = candidate.targets.find(target => target.key === item.targetKey)!;
      if (!themeId && previous?.source === 'ai') {
        if (!regenerate || (target.kind === 'theme' && target.ids.some(id => latest.investigatedThemeIds?.includes(id)))) continue;
        if (previous.text === item.text && isDeepStrictEqual(previous.details, item.details)) continue;
        targets.set(item.targetKey, target);
        items.set(item.targetKey, item);
        adopted = true;
        continue;
      }
      targets.set(item.targetKey, target);
      items.set(item.targetKey, { ...item,
        text: item.text || previous?.text || '',
        details: { ...previous?.details, ...Object.fromEntries(Object.entries(item.details).filter(([, value]) => value !== undefined)) },
        refs: [...new Map([...(previous?.refs ?? []), ...item.refs].map(ref => [JSON.stringify(ref), ref])).values()],
      });
      adopted = true;
    }
    if (!adopted) return latest;
    const revision: DiagnosisVersion = { ...latest, revision: versions.length, createdAt: candidate.createdAt,
      promptVersion: candidate.promptVersion, status: latest.status === 'complete' ? 'complete' : themeId ? 'partial' : candidate.status,
      targets: [...targets.values()], items: [...items.values()],
      evidence: [...latest.evidence, ...candidate.evidence], audit: [...latest.audit, ...candidate.audit], usage: candidate.usage,
      investigatedThemeIds: [...(latest.investigatedThemeIds ?? []), ...(themeId ? [themeId] : [])] };
    const updated = [...versions, revision];
    if (this.history?.owner(id)) this.history.updateVersions(id, updated);
    this.versions.set(id, updated);
    return revision;
  }

  investigateOpportunity(id: string, revision: number, themeId: string): Promise<InvestigationResult> {
    const requested = this.readDiagnosis(id, revision).result;
    const snapshot = this.snapshots.get(id);
    const item = requested.diagnosis.analysis?.optimizationOpportunities?.find(entry => entry.themeId === themeId);
    if (!snapshot?.facts || !item) throw new Error('当前分析版本中没有这项机会。');
    const key = JSON.stringify([id, themeId]);
    const pending = this.investigations.get(key);
    if (pending) return pending.task;
    const input = { ...snapshot, facts: snapshot.facts };
    const scoped = opportunityDiagnosis(requested, input, themeId);
    const controller = new AbortController();
    const task = (async (): Promise<InvestigationResult> => {
      await this.activeDiagnosis.get(id)?.task;
      const latest = this.readDiagnosis(id).result;
      if (latest.investigatedThemeIds?.includes(themeId)) return {
        status: 'reused', result: latest, message: '已引用本轮通过校验的深入研判。',
      };
      if (!scoped?.targets[0]) return { status: 'needs-data', result: latest,
        message: '请补齐本期和比较期的用能、业务量及计量范围，再重新分析。' };
      const targetKey = scoped.targets[0].key;
      const prior = latest.items.find(entry => entry.targetKey === targetKey);
      const priorReferences = new Set(prior?.refs.map(ref => ref.evidenceId));
      const usedEvidence = latest.evidence.filter(evidence => priorReferences.has(evidence.id));
      const hasComparison = scoped.targets[0].evidenceThemes?.some(theme => theme.comparison || theme.kind === 'benchmark');
      if (!hasComparison) return { status: 'needs-data', result: latest,
        message: '请补齐同口径的用能、业务量和计量记录，再研判原因。' };
      if (prior?.source === 'ai' && usedEvidence.length && prior.details.evidenceReading
        && prior.details.verification && prior.details.trialCondition && prior.details.trialEvaluation) {
        return { status: 'reused', result: latest, message: '本轮已给出可执行的核查和复测路径。可补取现场记录后再判断原因。' };
      }
      if (!this.model) return { status: 'fallback', result: latest, message: '模型暂不可用。可按卡片上的核查建议先检查现场记录。' };
      const existing = [item.check, item.condition, item.measure, item.evaluation, prior?.text,
        ...Object.values(prior?.details ?? {})].filter((value): value is string => typeof value === 'string' && Boolean(value));
      const candidate = await deepen(scoped, input, latest.revision + 1, this.model, controller.signal, { runId: randomUUID(), existing });
      const entry = candidate.items[0];
      const newVerification = entry.source === 'ai' && typeof entry.details.verification === 'string'
        && addsVerification(entry.details.verification, typeof prior?.details.verification === 'string'
          ? [prior.details.verification, String(prior.details.evidenceReading ?? '')] : []);
      if (!newVerification || controller.signal.aborted) {
        const unfinished = controller.signal.aborted || Boolean(candidate.usage.failure && !entry.details.verification);
        return {
          status: unfinished ? 'fallback' : 'no-increment', result: this.readDiagnosis(id).result,
          message: unfinished ? '本次 AI 研判未完成，请重试。' : '本次未形成可采用的新核查方法，已保留已有分析。',
        };
      }
      const result = this.adoptDiagnosis(id, candidate, themeId);
      return { status: 'accepted', result, message: '已补充现场判别方法和后续行动。' };
    })().finally(() => this.investigations.delete(key));
    this.investigations.set(key, { task, controller });
    return task;
  }

  async investigateFindings(id: string, revision: number): Promise<InvestigationResult> {
    const requested = this.readDiagnosis(id, revision).result;
    if (requested.diagnosis.analysis?.optimizationOpportunities?.length) throw new Error('请选择本轮需要研判的优化机会。');
    const current = this.readDiagnosis(id).result;
    if (hasBalanceAiReport(current)) return { status: 'reused', result: current, message: '已引用本轮通过校验的研判。' };
    if (!this.model) return { status: 'fallback', result: current, message: 'AI 模型暂不可用，请稍后重试。' };
    await this.runDiagnosis(id, true);
    const { result, assessment } = this.readDiagnosis(id);
    if (hasBalanceAiReport(result)) return { status: 'accepted', result, message: '已补充本轮 AI 研判。' };
    if (assessment?.usage.failure) return { status: 'fallback', result, message: '本次 AI 研判未完成，请重试。' };
    return { status: 'no-increment', result, message: '本轮暂无可采用的 AI 补充，请继续查看已有分析。' };
  }

  conversationStatus() {
    return { mode: this.model ? 'deepseek' as const : 'local' as const, model: this.modelName ?? 'deterministic-preview' };
  }

  readConversation(analysisId: string, context?: BudgetScenarioContext) {
    const budget = this.budgetSnapshots.get(analysisId);
    const available = this.snapshots.has(analysisId) || this.costSnapshots.has(analysisId) || Boolean(budget);
    return { available, scenarioKey: budget && budgetConversationScope(budget.diagnosis, context) };
  }

  async opening(analysisId: string, signal?: AbortSignal, context?: BudgetScenarioContext, refresh = false) {
    const balance = this.snapshots.has(analysisId);
    const cost = this.costSnapshots.has(analysisId);
    const budget = this.budgetSnapshots.get(analysisId);
    if (!balance && !cost && !budget) throw new Error('当前分析已失效，请重新分析。');
    const scenario = budget && context && context.kind !== 'baseline' ? context : undefined;
    if (scenario && (scenario.pending || !budget?.diagnosis.scenarios.some((item) => item.kind === scenario.kind))) {
      throw new Error('当前情景尚未完成试算，请先计算情景。');
    }
    const cached = scenario || ((budget || cost) && refresh) ? undefined : this.openings.get(analysisId);
    if (cached) return cached;
    if (budget) {
      const current = scenario ?? { kind: 'baseline', pending: false } as const;

      if (this.budgetOpening.has(analysisId)) throw new Error('本轮预算研判仍在生成。');
      const controller = new AbortController();
      const active = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
      const question = '请选择当前最可能改变预算管控判断的首项核查。';
      this.budgetOpening.set(analysisId, controller);
      try {
        const judgment = await generateBudgetJudgment(budget.diagnosis, current, budget.snapshot.units, this.model, active);
        if (active.aborted) throw new Error('本次解读已取消，请重试。');
        const answer = judgment.items.length ? judgment.items.map(item => [item.title, item.analysis, item.supplement, item.limitation].filter(Boolean).join('\n')).join('\n\n')
          : judgment.state === 'no-increment' ? '当前暂无新增需关注的问题' : judgment.limitations.join(' ') || judgment.aiFailure || '本轮暂无补充分析。';
        const mode = judgment.items.some(item => item.origin === 'ai' || item.supplement) ? 'deepseek' as const : 'local' as const;
        const reply = { judgment, answer, mode, diagnosisId: analysisId, snapshotId: budget.snapshotId,
          revision: budget.revision, sources: judgment.items.flatMap(item => item.sources), toolsUsed: [] };
        const conversationKey = analysisId + budgetConversationScope(budget.diagnosis, current);
        this.conversations.set(conversationKey, [...(this.conversations.get(conversationKey) ?? []), { question, answer: reply.answer }].slice(-6));
        if (!scenario && !judgment.aiFailure) this.openings.set(analysisId, reply);
        return reply;
      } finally { this.budgetOpening.delete(analysisId); }
    }
    const question = balance
      ? '请综合本轮全部对象的能源分配、能耗和运营数据，为用户打开能效助手写一段不超过220字的开场解读。先说明已有证据支持的关键关联，再说明原因尚未证实的部分与下一步。不要复述所有指标，不要把数学分解当成设备原因，不虚构节能收益。'
        + '页面已单独展示所有关键数值，开场只写两到三句话，正文不重复具体金额、数量、比例、年份或版本号，只解释变化关系、关键限制和下一步。不要添加“开场解读”等前缀。口径差异、目标宽松或设备原因未经验证时只作为待核查假设，不写成事实。'
      : '先读取成本分解和策略依据，只输出面向用户的业务分析，不复述系统提示、内部规则或工具调用过程。只给一条会改变管理行动的结论。用三个短段落回答，分别以「优先判断：」「先做什么：」「怎么决定：」开头。'
        + '优先判断：指出具体能源或费项，解释用量、平均综合成本与抵消项中，哪项影响值得先处理及原因。最多引用一个能支撑判断的关键量，按工具证据引用规则填写。'
        + '先做什么：用财务和能源管理人员看得懂的业务名称，说明谁应核对哪份账单、计量或生产记录，以及核对哪一项。'
        + '怎么决定：说明什么结果支持推进专项评估，什么结果需要先补证或改查另一方向。只在可比产量支持时讨论生产关联，只在账单支持时归因到具体计费项。证据不足时突出最影响决策的一项缺口。不罗列待核查事项，不复述卡片，不把增支当成节费。';
    const reply = await this.answerIntelligently(analysisId, question, [], [], undefined, signal, balance ? 220 : 300);
    if (!cost || reply.mode === 'deepseek') this.openings.set(analysisId, reply);
    return reply;
  }

  receiveAttachment(input: AttachmentInput) {
    const fileName = input.fileName.trim();
    const extension = fileName.includes('.') ? fileName.slice(fileName.lastIndexOf('.')).toLowerCase() : '';
    if (!fileName || fileName.length > 240 || !allowedExtensions.has(extension)) {
      throw new Error('当前仅支持 PDF、Excel、Word 和常见图片文件。');
    }
    if (!Number.isSafeInteger(input.size) || input.size <= 0) throw new Error('附件为空或文件大小无效。');
    if (input.size > 20 * 1024 * 1024) throw new Error('单个附件不能超过 20 MB。');
    if (!input.contentBase64 || Buffer.from(input.contentBase64, 'base64').length !== input.size) {
      throw new Error('附件内容与声明大小不一致，请重新选择文件。');
    }
    const attachment: BalanceAttachment = { id: randomUUID(), fileName, mediaType: input.mediaType || 'application/octet-stream', size: input.size, createdAt: new Date().toISOString(), status: 'received' };
    this.attachments.set(attachment.id, attachment);
    return attachment;
  }

  private parsingCostAttachment = false;

  async receiveBalanceAttachment(input: AttachmentInput, analysisId: string, owner?: string) {
    this.restoreSavedAnalysis(analysisId, owner);
    if (!this.snapshots.get(analysisId)?.facts) throw new Error('请先完成本轮能效分析。');
    if (input.fileName.trim().length > 200) throw new Error('文件名超过 200 字，请缩短后重试。');
    const isWorkbook = /\.xlsx$/i.test(input.fileName.trim());
    const file = await this.receiveCostAttachment(input, isWorkbook);
    file.analysisId = analysisId;
    if (isWorkbook && file.preview) file.operatingLog = readOperatingLog(file.preview);
    return file;
  }

  private recordAttachmentPreview(analysisId: string, attachmentIds: string[]): (Pick<AssistantMessage, 'answer' | 'attachments' | 'mode' | 'sources'> & { diagnosisId: string }) | undefined {
    if (!attachmentIds.some(id => this.attachments.get(id)?.analysisId)) return;
    const files = this.checkAttachments(attachmentIds, analysisId);
    const [file] = files;
    if (files.length !== 1 || !file.preview?.excerpts.length || file.preview.status === 'failed') {
      throw new Error('请移除未能读取的附件，重传文件或直接说明要核查的内容。');
    }
    if (file.operatingLog) throw new Error('请先核对运行台账的对象及期间。');
    return {
      diagnosisId: analysisId, mode: 'local',
      attachments: [{ id: file.id, fileName: file.fileName, size: file.size, preview: file.preview }],
      answer: '已随本轮消息保存附件预览，待核实。请核对资料对应的对象、期间和原始记录，再判断它能支持哪项核查。',
    };
  }

  async receiveCostAttachment(input: AttachmentInput, isoDates = false) {
    const extension = /\.[^.]+$/.exec(input.fileName.trim().toLowerCase())?.[0] ?? '';
    if (!costAttachmentAccept.split(',').includes(extension)) throw new Error('请选择 PDF、PNG、JPEG 或 XLSX 文件。');
    if (input.size > costAttachmentMaxBytes) throw new Error('单个补证附件不能超过 10 MB。');
    if (this.parsingCostAttachment) throw new Error('正在解析另一份附件，请稍后重试。');
    const attachment = this.receiveAttachment(input);
    this.parsingCostAttachment = true;
    try {
      const { parseCostAttachment } = await import('./costAttachmentParser.ts');
      attachment.preview = await parseCostAttachment(extension, Buffer.from(input.contentBase64, 'base64'), isoDates);
      return attachment;
    } catch (error) {
      this.attachments.delete(attachment.id);
      throw error;
    } finally {
      this.parsingCostAttachment = false;
    }
  }

  analyze(input: { organization?: string; objectId: string; period: string; cutoff: string; issueCount: number; attachmentIds: string[] }) {
    if (!input.objectId || !input.period) throw new Error('缺少分析对象或分析期间。');
    const unavailable = input.attachmentIds.filter((id) => !this.attachments.has(id));
    if (unavailable.length) throw new Error('部分附件尚未完成接收，请上传完成后重试。');
    return { analysisId: randomUUID(), status: 'completed' as const, mode: 'deterministic-preview' as const, organization: input.organization ?? '当前原型企业', objectId: input.objectId, period: input.period, cutoff: input.cutoff, issueCount: input.issueCount, attachmentIds: input.attachmentIds, message: '服务端已完成输入校验，前端将依据同一范围展示程序事实。' };
  }

  diagnose(input: { organization?: string; period: string; cutoff: string; facts?: BalanceFacts; issues: BalanceIssue[]; attachmentIds: string[] },
    saved?: { owner: string; scope?: string; fingerprint: string; pageFilters?: AssistantConversationRecord['pageFilters'] }) {
    if (!input.period) throw new Error('缺少分析期间。');
    this.checkAttachments(input.attachmentIds);
    const analysisId = randomUUID();
    const { facts } = input;
    const requestIssues = facts?.period.grain === 'year' && facts.periodState === 'future' ? [] : input.issues;
    const evaluated = facts ? evaluateBalance(facts) : undefined;
    const highlights = evaluated?.highlights ?? buildHighlights(requestIssues, facts);
    const issues: BalanceIssue[] = evaluated ? evaluated.highlights.map(h => {
      const signal = h.reportFindings?.find(f=>f.category === 'consumption');
      const object = facts?.objects.find(o=>o.id===h.objectId);
      const profile = object?.consumption.find(e=>signal?.findingId === JSON.stringify([h.objectId,'consumption',e.energyTypeId,'偏高'])
        || signal?.findingId === JSON.stringify([h.objectId,'consumption',e.energyTypeId,'偏低']));
      return {objectId:h.objectId,object:h.object,issue:h.issue,evidence:h.evidence,action:h.action,status:'待核查',
        codes:h.reportFindings?.map(f=>f.category==='benchmark'?'BENCHMARK_DEVIATION':f.category==='intensity'?'INTENSITY_TREND_DEVIATION':f.category==='consumption'?'ENERGY_CONSUMPTION_FLUCTUATION':'REVIEW_FLOW'),
        consumptionSignal:profile && signal?.affectedMonths?.length ? {energyTypeName:profile.name,month:signal.affectedMonths[0]} : undefined};
    }) : requestIssues;
    const recommendations = [...new Set(highlights.map((item) => item.action).filter(Boolean))];
    const limitations = [...new Set(highlights.filter((item) => item.limitation).map((item) => item.limitation))];
    const findings = highlights.filter((item) => item.summary);
    const review = buildBalanceReview(facts);
    for (const object of facts?.objects ?? []) {
      for (const gap of object.gaps.filter(g => g.includes('统一业务量口径'))) {
        review.gaps.push({label:object.name,action:gap});
      }
    }
    const summary = findings.length ? findings.slice(0, 3).map((item) => item.summary.replace(/。?$/, '。')).join('')
      : !evaluated && issues.length ? '现有数据支持核查规则提示的异常。进一步判断需要同口径的期间数据或现场记录。'
        : review.status === 'checked' ? '本轮可检查的项目未发现规则异常。判断范围以已覆盖的项目和对象为准。'
          : '本轮数据不足，暂无法判断是否存在规则异常。';
    const relationships = findings.map((item) => `${item.object}：${item.conclusion}`);
    if (findings.some((item) => item.object === '全企业') && findings.some((item) => item.object !== '全企业')) {
      relationships.push('企业分配差额归属核查和单元能效核查可以并行，两项各用对应计量边界。');
    }
    const diagnosis: BalanceDiagnosis = { ...evaluated, summary, highlights, relationships, recommendations, limitations, review,
      annualComparison: buildAnnualComparison(facts), reportContext: facts && buildReportContext(facts, issues) };
    if (facts) diagnosis.analysis = buildBalanceAnalysis(facts, diagnosis);
    const snapshot = structuredClone({ issues, facts, diagnosis });
    const organization = input.organization || '当前原型企业';
    const versions = snapshot.facts ? [baseDiagnosis(analysisId, organization, { ...snapshot, facts: snapshot.facts })] : [];
    if (saved && this.history) {
      this.history.create({ owner: saved.owner, snapshot, versions, record: {
        id: analysisId, analysisId, kind: 'balance', organization, scope: saved.scope ?? organization, period: input.period,
        generatedAt: new Date().toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai' }), updatedAt: Date.now(),
        pageFilters: saved.pageFilters, fingerprint: saved.fingerprint, cutoff: input.cutoff, summary: diagnosis.summary, messages: [], serverSaved: true,
      } });
    }
    this.snapshots.set(analysisId, snapshot);
    if (snapshot.facts) this.versions.set(analysisId, versions);
    return { analysisId, status: 'completed' as const, mode: 'deterministic-diagnosis' as const, organization, period: input.period, cutoff: input.cutoff, attachmentIds: input.attachmentIds, diagnosis, conversation: this.conversationStatus(), serverSaved: Boolean(saved && this.history) };
  }

  private readonly costVersions = new Map<string, { snapshotId: string; revision: number; analysisId: string }>();

  readCostVersion(id: string) {
    const version = this.costVersions.get(id);
    const entry = this.costSnapshots.get(id);
    if (!entry || !version) throw new Error('成本分析版本已失效，请重新分析。');
    return { ...version, diagnosis: structuredClone(entry.diagnosis), conversation: this.conversationStatus() };
  }

  retryCost(id: string) {
    const prior = this.readCostVersion(id);
    const revision = 1 + Math.max(...[...this.costVersions.values()].filter(v => v.snapshotId === prior.snapshotId).map(v => v.revision));
    return this.saveCost(this.costSnapshots.get(id)!.snapshot, prior.snapshotId, revision);
  }

  diagnoseCost(snapshot: CostSnapshot) {
    return this.saveCost(structuredClone(snapshot), randomUUID(), 1);
  }

  private saveCost(snapshot: CostSnapshot, snapshotId: string, revision: number) {
    const analysisId = randomUUID();
    const diagnosis = diagnoseCost(snapshot);
    const version = { analysisId, revision, snapshotId };
    this.costVersions.set(analysisId, version);
    this.costSnapshots.set(analysisId, { snapshot, diagnosis });
    return this.readCostVersion(analysisId);
  }

  readBudgetVersion(analysisId: string) {
    const entry = this.budgetSnapshots.get(analysisId);
    if (!entry) throw new Error('预算诊断版本已失效，请重新分析。');
    return { analysisId, snapshotId: entry.snapshotId, revision: entry.revision, diagnosis: structuredClone(entry.diagnosis), conversation: this.conversationStatus() };
  }

  retryBudget(id: string) {
    const prior = this.readBudgetVersion(id);
    const versions = [...this.budgetSnapshots.values()].filter(item => item.snapshotId === prior.snapshotId);
    return this.saveBudget(this.budgetSnapshots.get(id)!.snapshot, prior.snapshotId, Math.max(...versions.map(item => item.revision)) + 1);
  }

  async answerBudgetPair(question: string, refs: {analysisId: string; scenarioKey: string}[], context: BudgetScenarioContext,
    signal?: AbortSignal, attachmentIds: string[] = []) {
    if (!question.trim() || question.length > 4000 || refs.length !== 2 || context.pending) throw new Error('请核对双侧预算问题与情景。');
    const entries = refs.map(ref => {
      const entry = this.budgetSnapshots.get(ref.analysisId);
      if (!entry || ref.scenarioKey !== budgetConversationScope(entry.diagnosis, context)
        || context.kind !== 'baseline' && !entry.diagnosis.scenarios.some(s => s.kind === context.kind)) throw new Error('预算版本或情景已更新，请重新查询。');
      return entry;
    });
    const [energy, carbon] = entries;
    const a = energy.snapshot.current, b = carbon.snapshot.current;
    if (a.kind !== 'energy' || b.kind !== 'carbon' || (a.scopeId ?? a.scope) !== (b.scopeId ?? b.scope) || a.year !== b.year
      || energy.diagnosis.cutoff !== carbon.diagnosis.cutoff) throw new Error('请取得同一组织和期间的用能与碳预算依据。');
    const plans = entries.map(entry => entry.diagnosis.scenarios.find(s => s.kind === context.kind));
    if (context.kind !== 'baseline' && (!isDeepStrictEqual(plans[0]?.months.map(m => [m.month,m.input]), plans[1]?.months.map(m => [m.month,m.input]))
      || plans[0]?.physicalUnit !== plans[1]?.physicalUnit || context.kind === 'savings' && plans[0]?.presentation?.basis !== plans[1]?.presentation?.basis
      || !isDeepStrictEqual(plans[0]?.presentation?.original ?? plans[0]?.reference?.plan,
        plans[1]?.presentation?.original ?? plans[1]?.reference?.plan))) throw new Error('两侧情景输入不一致，请重新试算。');
    const attachments = this.checkAttachments(attachmentIds);
    const sources = entries.map((entry,i) => {
      const d = entry.diagnosis;
      const review = reviewAnnualBudget(d, context);
      return {id:refs[i].analysisId, label:(i ? '碳排放预算' : '用能预算') + ' · ' + d.year + '年 ' + d.scope + ' ' + d.cutoff
        + ' · 目标版本 ' + (d.targetVersion ?? '待核') + ' · ' + review.label + '。' + review.summary};
    });
    let answer = sources.map(source => source.label).join('\n\n');
    if (attachments.length) answer += '\n附件已接收，需另行核对附件内容。';
    const local = {answer, sources, mode:'local' as const};
    if (!this.model || attachments.length) return local;
    let suggestion: string | undefined;
    try {
      const facts = entries.map(entry => {
        const evidence = buildBudgetProfessionalContext(entry.diagnosis, context).facts;
        return Object.fromEntries(Object.entries(evidence).filter(([key]) =>
          ['TARGET','BASELINE','CARBON_LIMIT','CARBON_COMPARISON','ACTIVITY','ACTIVITY_BASIS','SCENARIO','SCENARIO_DRIVER','SOURCE_CHANGE'].includes(key)));
      });
      const raw = await this.model.writeReport('回答用户的双侧预算追问。两侧已核对的结论会原样展示。结合两侧证据提出具体核查动作和转向条件，返回 {"sources":["energy","carbon"],"action":"若……，建议……"} 或 null。行动中只写有条件的核查建议，不重述预算状态、数量或认定因果。', {
        question, energy:{identity:sources[0].label,facts:facts[0]}, carbon:{identity:sources[1].label,facts:facts[1]},
      }, AbortSignal.any([signal ?? new AbortController().signal, AbortSignal.timeout(28_000)]));
      const proposal = parseBudgetSelections(raw);
      const action = proposal.action;
      if (isDeepStrictEqual(proposal.sources,['energy','carbon']) && typeof action === 'string' && action.length <= 200
        && /若|如果|如发现|当/.test(action) && /核对|检查|复核|核实|复算|比对/.test(action)
        && !/[\d{}<>]|已超|未超|达标|超支|超额|证明|说明了|造成|导致了|必然/.test(action)) suggestion=action;
    } catch {
      if (signal?.aborted) throw new Error('本次问答已取消。');
    }
    if (refs.some((ref,i) => ref.scenarioKey !== budgetConversationScope(entries[i].diagnosis, context))) throw new Error('情景已更新，请按最新结果重新提问。');
    return suggestion ? {answer:answer + '\n\n核查建议：' + suggestion, sources, mode:'deepseek' as const} : local;
  }

  diagnoseBudget(snapshot: BudgetSnapshot) {
    return this.saveBudget(structuredClone(snapshot), randomUUID(), 1);
  }

  async forecastBudgetInput(input: BudgetSnapshot['current']) {
    let forecast: BudgetDiagnosis['modelForecast'];
    let notice: string | undefined;
    if (!input.physical && input.closedMonths && input.closedMonths < 12 && !(input.kind === 'carbon' && input.annual)) {
      try {
        forecast = await budgetModelForecast(input);
      } catch (error) {
        const reason = error instanceof Error ? error.message : '预测服务不可用';
        notice = 'Chronos-2 未生成预测。' + (reason === 'fetch failed' ? '请检查本机预测服务。' : reason + '。');
      }
    }
    return {forecast, notice};
  }

  async diagnoseBudgetWithChronos(snapshot: BudgetSnapshot, priorId?: string) {
    const copy = structuredClone(snapshot);
    const input = copy.current;
    const {forecast, notice} = await this.forecastBudgetInput(input);
    const diagnosis = diagnoseBudget(input, copy.units, forecast);
    if (notice) {
      diagnosis.forecastNotice = notice + (diagnosis.budget.forecast === null ? '保留已记录实绩。' : '当前采用历史同比降级预测。');
      diagnosis.limitations.unshift(diagnosis.forecastNotice);
    }
    const prior = priorId && this.readBudgetVersion(priorId);
    const revision = prior ? 1 + Math.max(...[...this.budgetSnapshots.values()].filter(item=>item.snapshotId===prior.snapshotId).map(item=>item.revision)) : 1;
    return this.saveBudget(copy, prior ? prior.snapshotId : randomUUID(), revision, forecast, diagnosis);
  }

  async retryBudgetWithChronos(id: string) {
    const entry = this.budgetSnapshots.get(id);
    if (!entry) throw new Error('原分析已失效。');
    return this.diagnoseBudgetWithChronos(entry.snapshot,id);
  }

  async predictProduction(id: string, reference: unknown, adjusted: unknown, source: unknown, request = Symbol()) {
    const entry = this.budgetSnapshots.get(id);
    if (!entry || entry.snapshot.current.kind !== 'energy' || !entry.snapshot.current.comparable) throw new Error('缺少可比用能依据。');
    if (!Array.isArray(reference) || !Array.isArray(adjusted) || !entry.snapshot.current.production) throw new Error('请确认各月原计划及调整后计划，并核对历史产量。');
    if (typeof source !== 'string' || !source.trim() || source.length > 300) throw new Error('请核对计划依据。');
    const input = entry.snapshot.current;
    this.productionRequests.set(entry.diagnosis, request);
    const before = await predictBudget(input,'综合能耗',reference);
    const after = await predictBudget(input,'综合能耗',adjusted);
    if (before.revision !== after.revision || before.data_version !== after.data_version) throw new Error('两组预测版本不一致。');
    const used = entry.diagnosis.budget.used;
    if (used === null) throw new Error('缺少累计实际。');
    const sum = (arr: number[]) => arr.reduce((a,b)=>a+b,used);
    const yearEnd = sum(after.forecast.p50);
    const referenceEnd = sum(before.forecast.p50);
    const scenario: BudgetScenario = {kind:'production', source, yearEnd, delta:yearEnd-referenceEnd,
      gap: entry.diagnosis.budget.gap === null || entry.diagnosis.budget.target === null ? null : yearEnd-entry.diagnosis.budget.target,
      months: after.forecast.p50.map((forecast,i)=>({month:input.closedMonths+i+1,input:adjusted[i],forecast})),
      quantiles: { original: before.forecast, adjusted: after.forecast },
      reference:{plan:reference, months:before.forecast.p50,yearEnd:referenceEnd,referenceRun:before.run_id,adjustedRun:after.run_id,revision:after.revision}};
    if (this.productionRequests.get(entry.diagnosis) !== request) throw new Error('已有更新的生产计划请求。');
    entry.diagnosis.scenarios = [...entry.diagnosis.scenarios.filter(s=>s.kind!=='production'),scenario];
    return {scenarios:entry.diagnosis.scenarios};
  }

  async simulateBudgetRequest(id: string, kind: BudgetScenario['kind'], values: unknown, source: unknown, carbon: unknown, original: unknown) {
    const entry = this.budgetSnapshots.get(id);
    if (entry?.diagnosis.physical) {
      if (this.answering.has(id)) throw new Error('请在当前回答完成后更新试算。');
      const diagnosis = entry.diagnosis;
      const {budget} = diagnosis;
      const physical = entry.diagnosis.physical;
      const scenarioRows = diagnosis.kind === 'carbon' ? (budget.physicalRows ?? physical.rows)
        .filter(row => (budget.coveredSourceIds ?? []).includes(row.id)) : physical.rows;
      const row = scenarioRows.find(item => item.id === carbon);
      const rate = diagnosis.kind === 'energy' ? row?.energyRate : row?.carbonRate;
      if (budget.forecast === null || budget.used === null || !Array.isArray(values)
        || values.length !== budget.forecastMonths.length || !values.every(n => typeof n === 'number' && Number.isFinite(n) && n >= 0))
        throw new Error('请核对基准和逐月实物量。');
      if (kind === 'savings' && (!row?.forecast || rate == null || !values.some(n => n > 0)
        || values.some((n,i) => n > row.forecast![i]))) throw new Error('所选品种缺少有效基准或系数，或节约量超过当月预测。');
      if (kind === 'production' && (!physical.productionUnit || !Array.isArray(original) || original.length !== values.length
        || !original.every(n => typeof n === 'number' && Number.isFinite(n) && n > 0) || !values.every(n => n > 0)))
        throw new Error('请补齐相同单位的原计划和调整后产量。');
      const months = values.map((input, i) => {
        const baseline = budget.forecastMonths[i];
        const forecast = kind === 'savings' ? baseline - input * rate! : scenarioRows.reduce((sum,item) => {
          const coefficient = diagnosis.kind === 'energy' ? item.energyRate : item.carbonRate;
          return coefficient == null || !item.forecast ? sum : sum + item.forecast[i] * (input / (original as number[])[i]) * coefficient;
        }, 0);
        const extra = kind === 'production' ? (budget.sources ?? []).reduce((sum,r) => {
          if (r.intensity != null && r.plan?.every((q,j) => q === (original as number[])[j])) return sum + input * r.intensity;
          return sum + (r.months[i] ?? 0);
        },0) : 0;
        return {month: budget.actual.length + i + 1, input, forecast: forecast + extra};
      });
      const yearEnd = months.reduce((sum,m) => sum + m.forecast,budget.used) + (budget.referenceTotal ?? 0);
      if (!Number.isFinite(yearEnd)) throw new Error('结果超出可计算范围。');
      const description = kind === 'savings' ? row!.name + '节约实物量按本侧系数折算' : '各品种单位产量消耗不变，按调整后产量与原计划产量之比逐品种推演';
      let processDelta:number|null = null;
      let unassessed = false;
      const processNote = (budget.sources ?? []).map(r => {
        if (r.status === '经确认不涉及') return '';
        if (kind === 'production' && r.intensity != null && r.plan?.every((q,i) => q === (original as number[])[i])) {
          const delta = values.reduce((sum,q,i) => sum + (q - r.plan![i])*r.intensity!,0);
          processDelta = (processDelta ?? 0) + delta;
          return r.name + '随计划变化 ' + delta.toFixed(2) + ' tCO₂e';
        }
        unassessed = true;
        return r.name + (kind === 'production' ? '的产量影响未评估' : '未关联本项节能措施');
      }).filter(Boolean).join('。');
      const scenario: BudgetScenario = {kind, months, yearEnd, physicalUnit: kind === 'savings' ? row!.unit : physical.productionUnit,
        presentation:{assumption:description, reason:String(source ?? ''), basis:kind === 'production' ? '本轮分品种实物量预测和同单位生产计划' : row!.name + '实物量、折标系数及适用排放因子',processDelta,unassessed,original:kind==='production' ? original as number[] : undefined},
        source: [description,processNote,String(source ?? '')].filter(Boolean).join('。'), delta: yearEnd - budget.forecast,
        gap: budget.gap === null || budget.target === null ? null : yearEnd - budget.target,
        ...(diagnosis.kind === 'carbon' && {carbon:{inputUnit:kind === 'savings' ? row!.unit : physical.productionUnit!,description}})};
      entry.diagnosis.scenarios = [...entry.diagnosis.scenarios.filter(item => item.kind !== kind), scenario];
      return {scenarios:entry.diagnosis.scenarios};
    }
    if (kind === 'production' && this.budgetSnapshots.get(id)?.snapshot.current.kind === 'energy') return this.predictProduction(id,original,values,source);
    if (kind === 'production' && original !== undefined) {
      if (this.answering.has(id)) throw new Error('问答正在使用当前情景，请完成后再更新试算。');
      const entry = this.budgetSnapshots.get(id);
      if (!entry || entry.diagnosis.kind !== 'carbon') throw new Error('缺少碳侧分析版本。');
      // Reuse the existing carbon rule twice before committing either result.
      const before = calculateBudgetScenario(entry.diagnosis, kind, original, source, carbon);
      const after = calculateBudgetScenario(entry.diagnosis, kind, values, source, carbon);
      const scenario: BudgetScenario = { ...after, delta: after.yearEnd - before.yearEnd,
        reference: { plan: before.months.map(m => m.input), months: before.months.map(m => m.forecast), yearEnd: before.yearEnd,
          referenceRun: 'carbon-rule-original', adjustedRun: 'carbon-rule-adjusted', revision: String(entry.revision) } };
      entry.diagnosis.scenarios = [...entry.diagnosis.scenarios.filter(s => s.kind !== kind), scenario];
      return { scenarios: entry.diagnosis.scenarios };
    }
    return this.simulateBudget(id,kind,values,source,carbon);
  }

  private saveBudget(snapshot: BudgetSnapshot, snapshotId: string, revision: number, modelForecast?: import('../../src/modules/energy-efficiency/budgetAnalysis.ts').BudgetModelForecast, existingDiagnosis?: ReturnType<typeof diagnoseBudget>) {
    const analysisId = randomUUID();
    const diagnosis = existingDiagnosis ?? diagnoseBudget(snapshot.current, snapshot.units, modelForecast);
    this.budgetSnapshots.set(analysisId, { snapshot, diagnosis, snapshotId, revision });
    return this.readBudgetVersion(analysisId);
  }

  private readonly budgetReports = new Map<string, ReturnType<typeof generateBudgetInsightNarrative>>();

  budgetReport(analysisId: string, kind: BudgetScenarioContext['kind'], completed: BudgetScenario['kind'][],
    onReview?: (event: BudgetReportReviewEvent) => void) {
    const entry = this.budgetSnapshots.get(analysisId);
    if (!entry) throw new Error('当前分析结果已失效，请重新分析。');
    const scenarios = entry.diagnosis.scenarios.filter((scenario) => completed.includes(scenario.kind));
    if (kind !== 'baseline' && !scenarios.some((scenario) => scenario.kind === kind)) throw new Error('当前情景尚未完成试算。');
    if (!this.model || entry.diagnosis.kind === 'carbon') return {};
    const key = JSON.stringify([analysisId, kind, scenarios]);
    const cached = this.budgetReports.get(key);
    if (cached) return cached;
    const report = generateBudgetInsightNarrative(structuredClone({ ...entry.diagnosis, scenarios }), { kind, pending: false }, this.model, onReview);
    this.budgetReports.set(key, report);
    return report;
  }

  simulateBudget(analysisId: string, kind: BudgetScenario['kind'], values: unknown, source: unknown, carbonParameters?: unknown) {
    if (this.answering.has(analysisId)) throw new Error('问答正在使用当前情景，请完成后再更新试算。');
    const entry = this.budgetSnapshots.get(analysisId);
    if (!entry) throw new Error('分析结果已失效，请重新分析后试算。');
    const scenario = calculateBudgetScenario(entry.diagnosis, kind, values, source, carbonParameters);
    entry.diagnosis.scenarios = [...entry.diagnosis.scenarios.filter((item) => item.kind !== kind), scenario];
    return { scenarios: entry.diagnosis.scenarios };
  }

  answer(analysisId: string, question: string, history: string[] = [], attachmentIds: string[] = [], scenarioContext?: BudgetScenarioContext) {
    const snapshot = this.snapshots.get(analysisId);
    const cost = this.costSnapshots.get(analysisId);
    const budget = this.budgetSnapshots.get(analysisId);
    if (!snapshot && !cost && !budget) throw new Error('当前分析结果已失效，请重新分析。');
    if (!question.trim()) throw new Error('请输入需要核对的问题。');
    if (budget) {
      const sides = explicitBudgetQuestionKinds(question.replace(budgetQuestionPrefix(budget.diagnosis), ''));
      if (sides.length && (!sides.includes(budget.diagnosis.kind) || sides.length === 2)) {
        const other = budget.diagnosis.kind === 'energy' ? '碳排放预算' : '用能预算';
        return { answer: (sides.length === 2 ? reviewAnnualBudget(budget.diagnosis, scenarioContext ?? {kind:'baseline',pending:false}).summary + '\n' : '')
          + '本条对话没有配对的' + other + '诊断依据。请从能碳预算统一助手查询。', diagnosisId:analysisId, mode:'local' as const, sources:[] };
      }
    }
    const attachments = this.checkAttachments(attachmentIds);
    const opportunity = answerOpportunity(question.trim(), snapshot?.diagnosis.analysis);
    const evidence: NonNullable<AssistantMessage['sources']> = [];
    let answer = opportunity?.answer ?? (budget ? answerBudget(budget.snapshot, budget.diagnosis, question.trim(), history, scenarioContext)
      : cost ? answerCost(cost.snapshot, cost.diagnosis, question.trim(), history)
      : snapshot?.facts ? answerFromFacts(snapshot.facts, question.trim(), history, snapshot.issues, snapshot.diagnosis, evidence)
        : snapshot?.diagnosis.summary ?? '');
    if (snapshot?.facts && !opportunity) {
      const facts = snapshot.facts;
      const ids = new Set([...answer.matchAll(/来源记录 ([\w.:-]+(?:、[\w.:-]+)*)。|；记录 ([\w.:-]+)；/g)]
        .flatMap(match => (match[1] ?? match[2]).split('、')));
      if (ids.size) {
        const period = facts.period.grain === 'month' ? `${facts.period.year} 年 ${facts.period.month} 月` : `${facts.period.year} 年度`;
        for (const object of facts.objects) {
          for (const energy of object.consumption) if (energy.sourceIds.some(id => ids.has(id))) {
            evidence.push({ id: `${object.id}:${energy.energyTypeId}`, label: `${object.name} · ${energy.name}消费台账 · ${period}` });
          }
          for (const metric of object.intensityMetrics ?? (object.intensity ? [object.intensity] : [])) {
            if (metric.sourceIds.some(id => ids.has(id))) evidence.push({ id: `${object.id}:${metric.metricId ?? metric.name}`,
              label: `${object.name} · ${metric.name}用能与运营台账 · ${period}` });
          }
        }
        for (const row of balanceAllocationRows(facts)) if (row.sourceIds.some(id => ids.has(id))) {
          evidence.push({ id: row.energyTypeId, label: `${row.name}能流台账 · ${period}` });
        }
        answer = answer.replace(/来源记录 [\w.:-]+(?:、[\w.:-]+)*。|；记录 [\w.:-]+(?=；)/g, '').trim();
      }
    }
    const scenario = budget && scenarioContext && !scenarioContext.pending && budget.diagnosis.scenarios.find(row => row.kind === scenarioContext.kind);
    if (scenario) {
      const assumptions = scenario.presentation ? [scenario.presentation.assumption, scenario.presentation.basis, scenario.presentation.reason]
        : [scenario.source];
      const label = [...new Set(assumptions.filter(Boolean))].join('。');
      if (label) evidence.push({id: analysisId + ':scenario', label});
    }
    const receipt = attachments.length ? `已接收 ${attachments.map((item) => item.fileName).join('、')}，文件内容待人工核对。\n` : '';
    return { answer: receipt + answer, diagnosisId: analysisId, mode: 'local' as const,
      sources: opportunity?.sources ?? (evidence.length ? evidence : undefined) };
  }

  async answerIntelligently(analysisId: string, question: string, history: string[] = [], attachmentIds: string[] = [], scenarioContext?: BudgetScenarioContext, signal?: AbortSignal, maxAnswerCharacters?: number,
    earlierTopics?: Array<{ question: string; sources?: string[] }>, balanceVersion?: DiagnosisVersion) {
    if (!question.trim() || question.length > 4000) throw new Error('请输入问题，单次最多 4000 字。');
    const preview = this.recordAttachmentPreview(analysisId, attachmentIds);
    if (preview) return preview;
    if (!this.model) return this.answer(analysisId, question, history, attachmentIds, scenarioContext);
    if (this.answering.has(analysisId)) throw new Error('当前问题仍在分析，请等待回答完成。');
    const balance = this.snapshots.get(analysisId);
    const cost = this.costSnapshots.get(analysisId);
    const budget = this.budgetSnapshots.get(analysisId);
    const requestedSides = budget && explicitBudgetQuestionKinds(question.replace(budgetQuestionPrefix(budget.diagnosis), ''));
    if (budget && requestedSides?.length && (requestedSides.length === 2 || !requestedSides.includes(budget.diagnosis.kind))) {
      return this.answer(analysisId, question, history, attachmentIds, scenarioContext);
    }
    const judgment = budget && (!scenarioContext || (scenarioContext.kind === 'baseline' && !scenarioContext.pending))
      ? this.openings.get(analysisId) : undefined;
    if (judgment && !attachmentIds.length && /^(?:请)?(?:查看|回顾|复述|说明)?(?:本轮|上次|刚才)(?:AI|智能|预算)?研判(?:结果|的?依据|是什么|说了什么)?[？?。]?$/.test(question.trim())) {
      return { diagnosisId: analysisId, answer: judgment.answer, sources: judgment.sources, mode: 'local' as const };
    }
    const sourceQuestion = budget?.diagnosis.kind === 'carbon' && /排放源|排放来源|活动量|变化贡献/.test(question)
      && /先查|优先|核查|为什么|原因|如何核对/.test(question);
    if ((budget?.diagnosis.kind === 'carbon' && !sourceQuestion) || (budget && scenarioContext?.pending)) {
      return this.answer(analysisId, question, history, attachmentIds, scenarioContext);
    }
    const data: AgentData | undefined = balance ? { kind: 'balance', ...balance, diagnosis: balanceVersion?.diagnosis ?? balance.diagnosis }
      : cost ? { kind: 'cost', ...cost } : budget ? { kind: 'budget', ...budget, scenarioContext } : undefined;
    if (!data) throw new Error('当前分析结果已失效，请重新分析。');
    const attachments = this.checkAttachments(attachmentIds);
    const controller = new AbortController();
    const abort = () => controller.abort();
    signal?.addEventListener('abort', abort, { once: true });
    if (signal?.aborted) controller.abort();
    this.answering.set(analysisId, controller);
    try {
      const conversationKey = budget ? analysisId + budgetConversationScope(budget.diagnosis, scenarioContext) : analysisId;
      const turnData = structuredClone(data);
      if (turnData.kind === 'budget' && !attachments.length) {
        const topic = sourceQuestion ? 'execution' : budgetProfessionalTopic(turnData.diagnosis, question);
        if (topic) {
          const context = scenarioContext ?? { kind: 'baseline', pending: false };
          let reply;
          try {
            reply = await generateBudgetInsightBrief(turnData.diagnosis, context, this.model, topic, question.trim(), controller.signal);
          } catch {
            if (controller.signal.aborted) throw new Error('本次问答已取消，请重试。');
          }
          if (controller.signal.aborted) throw new Error('本次问答已取消，请重试。');
          const result = reply ? { ...reply, diagnosisId: analysisId } : this.answer(analysisId, question, history, [], context);
          this.conversations.set(conversationKey, [...(this.conversations.get(conversationKey) ?? []),
            { question: question.trim(), answer: result.answer }].slice(-6));
          return result;
        }
      }
      const scenarios = structuredClone(this.conversationScenarios.get(conversationKey) ?? []);
      const newScenarios: BudgetScenario[] = [];
      const tools = buildAgentTools(turnData, question.trim(), { scenarios, remember: scenario => {
        scenarios.push(scenario);
        newScenarios.push(scenario);
      } });
      const reply = await this.model.answer({ question: question.trim(), tools, balanceQuestion: Boolean(balance?.facts),
        context: { scope: tools[0].run({}), adoptedInvestigation: balanceVersion?.investigatedThemeIds?.length
          ? balanceVersion.items.filter(item => item.source === 'ai' && balanceVersion.targets.some(target =>
            item.targetKey === target.key && balanceVersion.investigatedThemeIds.includes(target.ids[0])))
            .map(item => ({ target: item.targetKey, text: item.text, details: item.details })) : undefined,
          attachments: attachments.map((item) => ({ name: item.fileName, status: item.preview?.excerpts.length ? '已提取预览，待人工核对' : '未取得可用正文' })), earlierTopics },
        validateAnswer: cost ? answer => validateCostInterpretation(answer,cost.diagnosis) : budget ? answer => validateBudgetInterpretation(answer, budget.diagnosis, scenarioContext) : undefined,
        history: this.conversations.get(conversationKey) ?? [], onUsage: balance ? usage => {
          this.questionUsage.set(analysisId,[...(this.questionUsage.get(analysisId) ?? []),usage]);
        } : undefined, signal: controller.signal, maxAnswerCharacters,
      });
      if (controller.signal.aborted) throw new Error('本次问答已取消，请重试。');
      const answer = (attachments.length ? (attachments.some(item => item.preview?.excerpts.length)
        ? '附件提取结果待核对。以下依据台账和你提供的文字。\n'
        : '本次附件正文尚未解析，以下仅依据台账和你提供的文字。\n') : '') + (cost ? costWording(reply.answer, cost.diagnosis) : reply.answer);
      this.conversations.set(conversationKey, [...(this.conversations.get(conversationKey) ?? []), { question: question.trim(), answer }].slice(-6));
      this.conversationScenarios.set(conversationKey, scenarios.slice(-6));
      // Only return parameters verified by this turn's calculation tool.
      const trial = newScenarios.length === 1 ? newScenarios[0] : undefined;
      return { ...reply, answer, diagnosisId: analysisId, ...(trial && {
        trialInput: { kind: trial.kind, values: trial.months.map(month => month.input), source: trial.source },
      }) };
    } catch (error) {
      if (!budget || controller.signal.aborted || /试算|模拟/.test(question)) throw error;
      return this.answer(analysisId, question, history, attachmentIds, scenarioContext);
    } finally {
      this.answering.delete(analysisId);
      signal?.removeEventListener('abort', abort);
    }
  }

  private checkAttachments(ids: string[], analysisId?: string) {
    return ids.map((id) => {
      const attachment = this.attachments.get(id);
      if (!attachment) throw new Error('部分附件尚未完成接收，请上传完成后重试。');
      if (attachment.analysisId && attachment.analysisId !== analysisId) throw new Error('附件不属于本轮分析，请重新上传。');
      return attachment;
    });
  }

  getAttachment(id: string) {
    return this.attachments.get(id);
  }

  close() {
    for (const controller of this.answering.values()) controller.abort();
    this.answering.clear();
    for (const controller of this.budgetOpening.values()) controller.abort();
    this.budgetOpening.clear();
    this.conversations.clear();
    this.conversationScenarios.clear();
    this.openings.clear();
    this.attachments.clear();
    for (const { controller } of this.activeDiagnosis.values()) controller.abort();
    this.activeDiagnosis.clear();
    for (const { controller } of this.investigations.values()) controller.abort();
    this.investigations.clear();
    this.diagnosisAttempts.clear();
    this.versions.clear();
    this.questionUsage.clear();
    this.snapshots.clear();
    this.costSnapshots.clear();
    this.costVersions.clear();
    this.costReports.clear();
    this.budgetReports.clear();
    this.budgetSnapshots.clear();
    this.history?.close();
  }
}
