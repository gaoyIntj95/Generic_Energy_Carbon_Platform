import type { IncomingMessage, ServerResponse } from 'node:http';
import { randomUUID } from 'node:crypto';
import type { AssistantHistoryCursor, AssistantPageFilters } from '../../src/pages/newPrototype/assistantConversationHistory.ts';
import type { BalanceAiService } from './service.ts';
import type { BalanceFacts, BalanceIssue } from '../../src/modules/energy-efficiency/balanceAiContract.ts';
import type { CostReportEvidence, CostSnapshot } from '../../src/modules/energy-efficiency/costAiContract.ts';
import type { BudgetEnergySeries, BudgetInput, BudgetScenarioContext, BudgetSnapshot } from '../../src/modules/energy-efficiency/budgetAnalysis.ts';
import { makeBalanceReportPdf } from './reportPdf.ts';
import { hasBalanceReport } from '../../src/modules/energy-efficiency/balanceNarrative.ts';

function validCostProduction(production: CostSnapshot['production']) {
  return !!production && Number.isFinite(production.current) && production.current > 0
    && Number.isFinite(production.previous) && production.previous > 0 && typeof production.unit === 'string' && !!production.unit.trim()
    && Array.isArray(production.sourceIds) && production.sourceIds.every((id) => typeof id === 'string');
}

function validCostReportEvidence(evidence: CostReportEvidence) {
  const optionalAmount = (amount: unknown, negative = false) =>
    amount === undefined || (typeof amount === 'number' && Number.isFinite(amount) && (negative || amount >= 0));
  const amount = (value: unknown) => value !== undefined && optionalAmount(value);
  const text = (value: unknown) => typeof value === 'string' && value.trim().length > 0 && value.length <= 600;
  return !!evidence && typeof evidence === 'object' && !Array.isArray(evidence)
    && (evidence.production === undefined || (!!evidence.production && typeof evidence.production.comparable === 'boolean' && text(evidence.production.basis)
      && (evidence.production.output === undefined || validCostProduction(evidence.production.output))))
    && (evidence.energyCosts === undefined || (evidence.energyCosts && typeof evidence.energyCosts === 'object' && !Array.isArray(evidence.energyCosts)
      && Object.values(evidence.energyCosts).every((item) => item && optionalAmount(item.avoidableUnitCost) && optionalAmount(item.variableElectricityUnitCost)
        && (item.peakShift === undefined || (item.peakShift && amount(item.peakShift.quantity) && amount(item.peakShift.fromRate) && amount(item.peakShift.toRate)))
        && (item.demand === undefined || (item.demand && amount(item.demand.reduction) && amount(item.demand.rate) && ['kW', 'kVA'].includes(item.demand.unit)))
        && (item.capacity === undefined || (item.capacity && amount(item.capacity.reduction) && amount(item.capacity.rate) && item.capacity.unit === 'kVA')))))
    && (evidence.measures === undefined || (Array.isArray(evidence.measures) && evidence.measures.every((item) => item
      && [item.id, item.name, item.energy, item.source, item.period].every(text) && ['technical', 'estimated', 'realized'].includes(item.stage)
      && (item.cycle === undefined || text(item.cycle)) && (item.impact === undefined || text(item.impact))
      && [item.quantity, item.implementationCost, item.investment].every((value) => optionalAmount(value))
      && optionalAmount(item.gross, true) && optionalAmount(item.annualNet, true))));
}

function validCostSnapshot(input?: CostSnapshot) {
  const reading = (value: CostSnapshot['rows'][number]['current']) => value
    && (value.costState === undefined || (value.costState === 'reported' ? value.cost !== null
      : ['unknown', 'unreported', 'notApplicable'].includes(value.costState) && value.cost === null))
    && ['cost', 'quantity'].every((key) => {
    const amount = value[key as 'cost' | 'quantity'];
    return amount === null || (typeof amount === 'number' && Number.isFinite(amount) && amount >= 0);
  });
  return !!input && typeof input.period === 'string' && !!input.period.trim() && typeof input.scope === 'string' && !!input.scope.trim()
    && (input.baseline === null || typeof input.baseline === 'string')
    && Array.isArray(input.rows) && input.rows.every((row) => row && typeof row.name === 'string' && !!row.name.trim()
      && typeof row.unit === 'string' && !!row.unit.trim() && reading(row.current) && (row.previous === null || reading(row.previous)))
    && new Set(input.rows.map((row) => row.name)).size === input.rows.length
    && Array.isArray(input.allocationGaps) && input.allocationGaps.every((item) => typeof item === 'string')
    && (input.allocationIssues === undefined || (Array.isArray(input.allocationIssues) && input.allocationIssues.every((item) => item
      && typeof item.energy === 'string' && typeof item.object === 'string' && typeof item.parent === 'string')))
    && [input.currentStatus, input.baselineStatus].every((status) => status === undefined || ['closed', 'open', 'future'].includes(status))
    && (input.production === undefined || validCostProduction(input.production))
    && (input.reportEvidence === undefined || validCostReportEvidence(input.reportEvidence));
}

function validBudgetInput(input?: BudgetInput) {
  if (!input || typeof input.scope !== 'string' || !input.scope.trim() || !Number.isSafeInteger(input.year) || input.year < 1) return false;
  if (input.scopeId !== undefined && (typeof input.scopeId !== 'string' || !input.scopeId.trim())) return false;
  if (input.target !== null && (!input.target || !Number.isFinite(input.target.value) || input.target.value < 0 || !Number.isSafeInteger(input.target.version)
    || (input.target.warningThreshold !== undefined && !(input.target.warningThreshold > 0 && input.target.warningThreshold <= 1)))) return false;
  if (input.monthlyTargetValues !== undefined && !Array.isArray(input.monthlyTargetValues)) return false;
  const validMonth = (value: unknown) => value === null || (typeof value === 'number' && Number.isFinite(value) && value >= 0);
  const validMonths = (values: unknown) => Array.isArray(values) && values.length === 12 && values.every(validMonth);
  const validSeries = (values: BudgetEnergySeries[]) => Array.isArray(values) && values.every((row) => row
    && typeof row.id === 'string' && typeof row.name === 'string' && Array.isArray(row.months) && row.months.length === 12 && row.months.every(validMonth));
  if (input.kind === 'energy') return Number.isInteger(input.closedMonths) && input.closedMonths >= 0 && input.closedMonths <= 12
    && Array.isArray(input.actual) && input.actual.length === 12 && input.actual.every(validMonth)
    && Array.isArray(input.previous) && input.previous.length === 12 && input.previous.every(validMonth)
    && typeof input.comparable === 'boolean' && Array.isArray(input.excluded) && input.excluded.every((item) => typeof item === 'string')
    && validSeries(input.energySeries) && validSeries(input.previousEnergySeries)
    && (input.production === undefined || (!!input.production && typeof input.production.unit === 'string' && input.production.unit.trim().length > 0
      && (input.production.basis === undefined || typeof input.production.basis === 'string')
      && Number.isSafeInteger(input.production.products) && input.production.products >= 0
      && validMonths(input.production.actual) && validMonths(input.production.previous)
      && (input.production.plan === undefined || (!!input.production.plan
        && [input.production.plan.reference, input.production.plan.unit, input.production.plan.scopeId, input.production.plan.basis]
          .every(value => typeof value === 'string' && value.trim().length > 0 && value.length <= 500)
        && Number.isSafeInteger(input.production.plan.year) && Number.isSafeInteger(input.production.plan.targetVersion)
        && validMonths(input.production.plan.output) && validMonths(input.production.plan.intensity)))));
  return input.kind === 'carbon' && typeof input.unavailable === 'string'
    && (input.annual === null || (!!input.annual && Number.isFinite(input.annual.value) && input.annual.value >= 0
      && Number.isSafeInteger(input.annual.version) && typeof input.annual.task === 'string' && typeof input.annual.boundary === 'string'))
    && (input.monthly === undefined || (!!input.monthly && input.annual === null
      && typeof input.closedMonths === 'number' && Number.isInteger(input.closedMonths) && input.closedMonths >= 1 && input.closedMonths <= 12
      && validMonths(input.monthly.actual) && validMonths(input.monthly.previous)
      && input.monthly.actual.slice(input.closedMonths).every((value) => value === null)
      && input.monthly.coverage === 'energy-related'
      && (input.monthly.activitySources === undefined || (Array.isArray(input.monthly.activitySources)
        && new Set(input.monthly.activitySources.map((row) => row?.id)).size === input.monthly.activitySources.length
        && input.monthly.activitySources.every((row) => row && typeof row.id === 'string' && !!row.id.trim()
          && typeof row.name === 'string' && !!row.name.trim() && validMonths(row.actual) && validMonths(row.previous)
          && row.actual.slice(input.closedMonths).every((value) => value === null))))
      && Array.isArray(input.monthly.omissions) && input.monthly.omissions.every((item) => typeof item === 'string')
      && (input.monthly.annualSupplement === undefined || (Array.isArray(input.monthly.annualSupplement)
        && input.monthly.annualSupplement.every((item) => item && typeof item.name === 'string' && typeof item.reference === 'string' && validMonth(item.value) && item.value !== null)))
      && typeof input.monthly.source === 'string' && !!input.monthly.source.trim() && input.monthly.source.length <= 2000
      && typeof input.monthly.historySource === 'string' && input.monthly.historySource.length <= 300
      && (input.monthly.previous.every((value) => value === null) || !!input.monthly.historySource.trim())));
}

async function readJson(req: IncomingMessage, limit: number) {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw new Error('请求数据超出大小限制。');
    chunks.push(Buffer.from(chunk));
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>;
}

export function balanceAiHandler(service: BalanceAiService) {
  return async (req: IncomingMessage, res: ServerResponse, next: () => void = () => { res.statusCode = 404; res.end(); }) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    if (!url.pathname.startsWith('/api/balance-ai')) { next(); return; }
    const owner = /(?:^|;\s*)balance_history=([a-f0-9-]{36})(?:;|$)/.exec(req.headers.cookie ?? '')?.[1];
    const send = (status: number, value: unknown) => { res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' }); res.end(JSON.stringify(value)); };
    try {
      if (req.method === 'POST') {
        const origin = req.headers.origin;
        if (origin && new URL(origin).host !== req.headers.host) {
          send(403, { code: 'FORBIDDEN', message: '助手仅接受本地平台的同源请求。' }); return;
        }
        if (!/^application\/json(?:;|$)/i.test(req.headers['content-type'] ?? '')) {
          send(415, { code: 'INVALID_CONTENT_TYPE', message: '请使用 JSON 提交助手请求。' }); return;
        }
      }
      if (url.pathname === '/api/balance-ai/health' && req.method === 'GET') { send(200, { service: 'balance-ai', ...service.conversationStatus() }); return; }
      if (req.method === 'POST' && url.pathname === '/api/balance-ai/history') {
        const input = await readJson(req, 8192);
        const cursor = input.cursor as AssistantHistoryCursor | undefined;
        if (cursor && (!Number.isSafeInteger(cursor.updated) || ![0, 1].includes(cursor.hasMessages) || typeof cursor.id !== 'string')) {
          throw new Error('分析记录的分页位置无效。');
        }
        send(200, owner && service.history ? service.history.list(owner, String(input.organization ?? ''),
          String(input.period ?? '').trim(), String(input.object ?? '').trim(), cursor) : { records: [] });
        return;
      }
      if (req.method === 'POST' && url.pathname === '/api/balance-ai/history-messages') {
        const input = await readJson(req, 4096);
        const id = String(input.analysisId ?? '');
        if (!owner || service.history?.owner(id) !== owner) throw new Error('无法查看该分析记录。');
        if (input.before !== undefined && (!Number.isSafeInteger(input.before) || Number(input.before) <= 0)) throw new Error('消息分页位置无效。');
        send(200, service.history.messages(id, input.before as number | undefined));
        return;
      }
      if (req.method === 'POST' && url.pathname === '/api/balance-ai/history-report') {
        const input = await readJson(req, 4096);
        const id = String(input.analysisId ?? '');
        if (!owner || service.history?.owner(id) !== owner) throw new Error('无法查看该分析记录。');
        const saved = service.history.read(id)!;
        const revision = input.revision;
        if (revision !== undefined && (!Number.isSafeInteger(revision) || Number(revision) < 0 || !saved.versions[Number(revision)])) {
          throw new Error('所选报告版本不存在。');
        }
        const version = revision === undefined ? saved.versions.at(-1) : saved.versions[Number(revision)];
        if (!version || !hasBalanceReport(version?.diagnosis)) throw new Error('此轮尚未形成有效分析结论。');
        send(200, { diagnosis: version.diagnosis, version, facts: saved.snapshot.facts });
        return;
      }
      if (req.method === 'POST' && url.pathname === '/api/balance-ai/opportunity-investigation') {
        const input = await readJson(req, 8192);
        if (!Number.isSafeInteger(input.revision) || Number(input.revision) < 0 || (input.themeId !== undefined && typeof input.themeId !== 'string')) {
          throw new Error('所选机会或分析版本无效。');
        }
        const id = String(input.analysisId ?? '');
        service.restoreSavedAnalysis(id, owner);
        send(200, typeof input.themeId === 'string'
          ? await service.investigateOpportunity(id, Number(input.revision), input.themeId)
          : await service.investigateFindings(id, Number(input.revision)));
        return;
      }
      if (req.method === 'POST' && ['/api/balance-ai/diagnosis-version','/api/balance-ai/diagnosis-retry'].includes(url.pathname)) {
        const input = await readJson(req, 4096);
        if (input.revision !== undefined && (!Number.isSafeInteger(input.revision) || Number(input.revision) < 0)) throw new Error('版本号无效。');
        const id = String(input.analysisId ?? '');
        service.restoreSavedAnalysis(id, owner);
        if (url.pathname.endsWith('/diagnosis-retry')) void service.runDiagnosis(id, true).catch(() => undefined);
        send(200, service.readDiagnosis(id, input.revision as number | undefined));
        return;
      }
      if (url.pathname === '/api/balance-ai/report-pdf' && req.method === 'POST') {
        const input = await readJson(req, 2 * 1024 * 1024);
        const pdf = await makeBalanceReportPdf(String(input.title ?? '能源平衡与能效诊断报告').slice(0, 100), input.report);
        res.writeHead(200, { 'Content-Type': 'application/pdf', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
        res.end(pdf);
        return;
      }
      if (['/api/balance-ai/attachments', '/api/balance-ai/cost-attachments', '/api/balance-ai/operating-log-attachments'].includes(url.pathname) && req.method === 'POST') {
        const input = await readJson(req, 28 * 1024 * 1024);
        const file = { fileName: String(input.fileName ?? ''), mediaType: String(input.mediaType ?? ''), size: Number(input.size), contentBase64: String(input.contentBase64 ?? '') };
        const attachment = url.pathname.endsWith('/operating-log-attachments')
          ? await service.receiveBalanceAttachment(file, String(input.analysisId ?? ''), owner)
          : url.pathname.endsWith('/cost-attachments') ? await service.receiveCostAttachment(file) : service.receiveAttachment(file);
        send(201, { attachment });
        return;
      }
      if (url.pathname === '/api/balance-ai/analyze' && req.method === 'POST') {
        const input = await readJson(req, 256 * 1024);
        send(200, { analysis: service.analyze({ organization: String(input.organization ?? ''), objectId: String(input.objectId ?? ''), period: String(input.period ?? ''), cutoff: String(input.cutoff ?? ''), issueCount: Number(input.issueCount ?? 0), attachmentIds: Array.isArray(input.attachmentIds) ? input.attachmentIds.map(String) : [] }) });
        return;
      }
      if (url.pathname === '/api/balance-ai/diagnose' && req.method === 'POST') {
        const input = await readJson(req, 3 * 1024 * 1024);
        const snapshot = (input.snapshot ?? {}) as Record<string, unknown>;
        const history = input.history as { scope?: string; fingerprint?: string; pageFilters?: AssistantPageFilters } | undefined;
        const browserOwner = owner ?? randomUUID();
        const saved = service.history && typeof history?.fingerprint === 'string' ? {
          owner: browserOwner, scope: typeof history.scope === 'string' ? history.scope : undefined,
          fingerprint: history.fingerprint, pageFilters: history.pageFilters,
        } : undefined;
        if (saved && !owner) res.setHeader('Set-Cookie', `balance_history=${browserOwner}; Path=/api/balance-ai; HttpOnly; SameSite=Strict; Max-Age=31536000`);
        send(200, { analysis: service.diagnose({
          organization: String(snapshot.organization ?? ''),
          period: String(snapshot.period ?? ''),
          cutoff: String(snapshot.cutoff ?? ''),
          facts: snapshot.facts as BalanceFacts | undefined,
          issues: Array.isArray(snapshot.issues) ? snapshot.issues as BalanceIssue[] : [],
          attachmentIds: Array.isArray(input.attachmentIds) ? input.attachmentIds.map(String) : [],
        }, saved) });
        return;
      }
      if (url.pathname === '/api/balance-ai/cost-diagnose' && req.method === 'POST') {
        const input = await readJson(req, 1024 * 1024);
        const snapshot = input.snapshot as CostSnapshot | undefined;
        if (!validCostSnapshot(snapshot)) {
          throw new Error('成本分析范围或台账无效，请核对费用、用量、单位及重复能源品种。');
        }
        send(200, { analysis: service.diagnoseCost(snapshot!) });
        return;
      }
      if (req.method === 'POST' && ['/api/balance-ai/cost-version', '/api/balance-ai/cost-retry'].includes(url.pathname)) {
        const input = await readJson(req, 4096);
        const id = String(input.analysisId ?? '');
        send(200, { analysis: url.pathname.endsWith('/cost-retry') ? service.retryCost(id) : service.readCostVersion(id) });
        return;
      }
      if (url.pathname === '/api/balance-ai/cost-report' && req.method === 'POST') {
        const input = await readJson(req, 4096);
        send(200, { report: await service.costReport(String(input.analysisId ?? '')) });
        return;
      }
      if (req.method === 'POST' && ['/api/balance-ai/budget-version', '/api/balance-ai/budget-retry'].includes(url.pathname)) {
        const input = await readJson(req, 4096);
        const id = String(input.analysisId ?? '');
        send(200, { analysis: url.pathname.endsWith('/budget-retry') ? await service.retryBudgetWithChronos(id) : service.readBudgetVersion(id) });
        return;
      }
      if (url.pathname === '/api/balance-ai/budget-forecast' && req.method === 'POST') {
        const payload = await readJson(req, 1024 * 1024);
        const input = payload.input as BudgetInput;
        if (!validBudgetInput(input)) throw new Error('预算范围无效。');
        send(200, await service.forecastBudgetInput(input));
        return;
      }
      if (url.pathname === '/api/balance-ai/budget-diagnose' && req.method === 'POST') {
        const input = await readJson(req, 1024 * 1024);
        const snapshot = input.snapshot as BudgetSnapshot | undefined;
        if (!snapshot || !validBudgetInput(snapshot.current) || !Array.isArray(snapshot.units)
          || snapshot.units.some((item) => !validBudgetInput(item) || item.kind !== snapshot.current.kind || item.year !== snapshot.current.year)
          || (snapshot.current.kind === 'carbon' && (snapshot.current.scope !== '全企业' || snapshot.units.length))) {
          throw new Error('缺少预算分析范围或可识别的预算数据。');
        }
        send(200, { analysis: await service.diagnoseBudgetWithChronos(snapshot) });
        return;
      }
      if (url.pathname === '/api/balance-ai/budget-scenario' && req.method === 'POST') {
        const input = await readJson(req, 16 * 1024);
        if (input.kind !== 'production' && input.kind !== 'savings') throw new Error('请选择生产计划或节能措施情景。');
        send(200, await service.simulateBudgetRequest(String(input.analysisId ?? ''), input.kind, input.values, input.source, input.carbonParameters, input.originalPlan));
        return;
      }
      if (url.pathname === '/api/balance-ai/budget-report' && req.method === 'POST') {
        const input = await readJson(req, 4096);
        const { kind, completed } = input;
        if ((kind !== 'baseline' && kind !== 'production' && kind !== 'savings')
          || !Array.isArray(completed) || completed.length > 2
          || !completed.every((item) => item === 'production' || item === 'savings')) {
          throw new Error('情景上下文无效，请重新选择情景。');
        }
        send(200, { narrative: await service.budgetReport(String(input.analysisId ?? ''), kind, completed) });
        return;
      }
      if (['/api/balance-ai/answer', '/api/balance-ai/opening', '/api/balance-ai/conversation-status'].includes(url.pathname) && req.method === 'POST') {
        const input = await readJson(req, url.pathname.endsWith('/answer') || url.pathname.endsWith('/conversation-status') ? 2 * 1024 * 1024 : 256 * 1024);
        const scenario = input.scenarioContext as BudgetScenarioContext | undefined;
        if (scenario !== undefined && (!scenario || !['baseline', 'production', 'savings'].includes(scenario.kind) || typeof scenario.pending !== 'boolean')) {
          throw new Error('情景上下文无效，请重新选择情景。');
        }
        const analysisId = String(input.analysisId ?? '');
        const saved = service.restoreSavedAnalysis(analysisId, owner);
        const basisChanged = saved && typeof input.fingerprint === 'string' && !service.history!.matchesBasis(analysisId, input.fingerprint);
        if (url.pathname.endsWith('/conversation-status')) {
          send(200, { ...service.readConversation(analysisId, scenario), ...(saved ? { basisChanged } : {}) });
          return;
        }
        if (typeof input.scenarioKey === 'string' && input.scenarioKey !== service.readConversation(analysisId, scenario).scenarioKey) {
          throw new Error('分析使用的预算情景已更新，请重新核验后继续提问。');
        }
        const controller = new AbortController();
        const cancel = () => { if (!res.writableEnded) controller.abort(); };
        res.once('close', cancel);
        try {
          if (url.pathname.endsWith('/answer') && Array.isArray(input.budgetPair)) {
            const refs = input.budgetPair as {analysisId:string; scenarioKey:string}[];
            if (!scenario || refs.some(ref => !ref || typeof ref.analysisId !== 'string' || typeof ref.scenarioKey !== 'string')) throw new Error('双侧预算依据无效。');
            const reply = await service.answerBudgetPair(String(input.question ?? ''),refs,scenario,controller.signal,
              Array.isArray(input.attachmentIds) ? input.attachmentIds.map(String) : []);
            if (!res.destroyed) send(200,reply);
            return;
          }
          if (url.pathname.endsWith('/answer') && saved) {
            if (typeof input.requestId !== 'string' || !/^[a-zA-Z0-9-]{16,80}$/.test(input.requestId)) throw new Error('缺少有效的问答请求编号。');
            if (typeof input.fingerprint !== 'string' || basisChanged) throw new Error('原分析的数据依据已更新，请重新分析。');
            if (input.revision !== undefined && (!Number.isSafeInteger(input.revision) || Number(input.revision) < 0)) throw new Error('版本号无效。');
            const result = await service.answerSaved(analysisId, input.requestId, String(input.question ?? '').trim(),
              Array.isArray(input.attachmentIds) ? input.attachmentIds.map(String) : [], input.revision as number | undefined, controller.signal, input.supplement);
            if (!res.destroyed) send(200, result);
            return;
          }
          if (url.pathname.endsWith('/answer') && input.supplement !== undefined) {
            const result = service.recordSupplement(analysisId, String(input.question ?? '').trim(), input.supplement,
              Array.isArray(input.attachmentIds) ? input.attachmentIds.map(String) : []);
            if (!res.destroyed) send(200, result);
            return;
          }
          const result = url.pathname.endsWith('/opening') ? await service.opening(analysisId, controller.signal, scenario, input.refresh === true)
            : await service.answerIntelligently(analysisId, String(input.question ?? ''),
            Array.isArray(input.history) ? input.history.slice(-12).map(String) : [],
            Array.isArray(input.attachmentIds) ? input.attachmentIds.map(String) : [], scenario, controller.signal);
          if (!res.destroyed) send(200, result);
        } finally { res.off('close', cancel); }
        return;
      }
      send(404, { code: 'NOT_FOUND', message: '接口不存在。' });
    } catch (error) {
      if (!res.destroyed) send(400, { code: url.pathname.endsWith('attachments') ? 'ATTACHMENT_INVALID' : 'INVALID_REQUEST', message: error instanceof Error ? error.message : '请求处理失败。' });
    }
  };
}
