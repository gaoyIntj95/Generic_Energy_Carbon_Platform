// @vitest-environment node
import { createServer } from 'node:http';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { BalanceAiService } from '../server/balance-ai/service.ts';
import { balanceAiHandler } from '../server/balance-ai/http.ts';
import { buildFlowAnalysisDataset } from '../src/mocks/energyFlowSelector';
import { buildBalanceAiFacts } from '../src/pages/newPrototype/balanceAiFacts';
import { buildBalanceAiObjects } from '../src/pages/newPrototype/balanceAiWorkflow';
import { buildCostAiSnapshot } from '../src/pages/newPrototype/costAiSnapshot';
import { buildBudgetInput } from '../src/pages/newPrototype/budgetAiSnapshot';
import { budgetActualConclusion, budgetAnalysisStates, budgetProductionInsight, budgetScenarioAdvice, budgetScenarioConclusion, calculateBudget } from '../src/modules/energy-efficiency/budgetAnalysis';
import { diagnoseBudget, calculateBudgetScenario } from '../server/balance-ai/budgetDiagnosis.ts';
import type { BalanceFacts, BalanceIssue } from '../src/modules/energy-efficiency/balanceAiContract';

const period = { year: 2026, grain: 'month' as const, month: 6 };
const cutoff = new Date('2026-11-21T00:00:00+08:00');
const issues: BalanceIssue[] = [
  { objectId: 'enterprise', object: '全企业', issue: '能源分配异常', evidence: '分配异常', action: '核对分配', status: '待核查' },
  { objectId: 'eu-cement-grinding-line', object: '生产车间B', issue: '对标偏离', evidence: '不利对标偏差 +10.5%', action: '核对对标', status: '待核查', codes: ['BENCHMARK_DEVIATION'] },
  { objectId: 'eu-utilities', object: '动力中心', issue: '能源消费波动', evidence: '蒸汽消费偏高', action: '核对蒸汽', status: '待核查', consumptionSignal: { energyTypeName: '蒸汽', month: 6 } },
];
const snapshot = () => ({
  period: '2026 年 6 月', cutoff: '未记录', issues,
  facts: buildBalanceAiFacts(period, buildFlowAnalysisDataset(period, 'level1'), buildBalanceAiObjects(2026, 'month', 6), cutoff),
});

it('持久化能效分析及问答，重启后可分页回看并基于同一台账继续追问', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'balance-history-'));
  const db = join(dir, 'history.sqlite');
  async function start() {
    const service = new BalanceAiService(null, undefined, db);
    const server = createServer(balanceAiHandler(service)).listen(0, '127.0.0.1');
    await once(server, 'listening');
    const port = (server.address() as { port: number }).port;
    return {
      post: (path: string, body: unknown, cookie?: string) => fetch(`http://127.0.0.1:${port}/api/balance-ai/${path}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', ...(cookie ? { cookie } : {}) }, body: JSON.stringify(body),
      }),
      stop: async () => { await new Promise<void>(resolve => server.close(() => resolve())); service.close(); },
    };
  }
  let host = await start();
  try {
    const create = await host.post('diagnose', { snapshot: { ...snapshot(), organization: '验证企业' }, history: { fingerprint: '六月台账' } });
    const cookie = create.headers.get('set-cookie')!.split(';')[0];
    const { analysis } = await create.json();
    const analysisId = analysis.analysisId;
    expect(analysis.serverSaved).toBe(true);
    const ask = (sequence: number, question = '动力中心6月蒸汽用量多少？') => host.post('answer', {
      analysisId, revision: 0, fingerprint: '六月台账', question, requestId: `history-replay-${String(sequence).padStart(5, '0')}`,
    }, cookie);
    for (let index = 1; index <= 21; index++) expect((await ask(index)).ok).toBe(true);
    const duplicate = await (await ask(21)).json();
    expect(duplicate.answer).toContain('动力中心');
    expect(duplicate.answer).not.toContain('来源记录');
    expect(duplicate.sources.map((item: { label: string }) => item.label)).toEqual([
      expect.stringContaining('6 月动力中心蒸汽消费 2,950 GJ'),
      expect.stringContaining('5 月动力中心蒸汽消费 2,750 GJ'),
    ]);
    const note = { analysisId, fingerprint: '六月台账', requestId: 'history-replay-site-note', question: '查到部分设备夜间待机。',
      supplement: { objectId: 'eu-utilities', provider: '值班工程师', source: '夜班巡检记录' } };
    const recordNote = () => host.post('answer', note, cookie);
    const savedNote = await (await recordNote()).json();
    expect(savedNote.supplement).toMatchObject({ ...note.supplement, status: '待核实', object: '动力中心', period: '2026 年 6 月' });
    expect((await host.post('answer', { ...note, supplement: { ...note.supplement, source: '不同记录' } }, cookie)).ok).toBe(false);
    await host.stop();
    host = await start();
    const list = await (await host.post('history', { organization: '验证企业', object: '动力中心', period: '2026年6月' }, cookie)).json();
    expect(list.records).toHaveLength(1);
    expect(list.records[0]).toMatchObject({ id: analysisId, firstQuestion: '动力中心6月蒸汽用量多少？', messages: [], reportAvailable: true });
    expect((await host.post('history-report', { analysisId, revision: 0 }, cookie)).ok).toBe(true);
    const page = await (await host.post('history-messages', { analysisId }, cookie)).json();
    expect(page.messages).toHaveLength(20);
    expect(page.messages.at(-2)).toMatchObject({ requestId: duplicate.requestId, answer: duplicate.answer });
    expect(page.messages.at(-1)).toMatchObject({ requestId: note.requestId, supplement: savedNote.supplement });
    expect(await (await recordNote()).json()).toEqual(savedNote);
    const older = await (await host.post('history-messages', { analysisId, before: page.before }, cookie)).json();
    expect(older.messages).toHaveLength(2);
    const version = await (await host.post('diagnosis-version', { analysisId, revision: 0 }, cookie)).json();
    expect(version.result).toMatchObject({ analysisId, revision: 0, diagnosis: { summary: analysis.diagnosis.summary } });
    const nextReply = await (await ask(22, '那蒸汽怎么核查？')).json();
    expect(nextReply.answer).toContain('蒸汽');
    expect((await host.post('answer', { analysisId, requestId: 'history-replay-stale', question: '继续核查', fingerprint: '已更新' }, cookie)).ok).toBe(false);
    expect((await host.post('history-messages', { analysisId })).ok).toBe(false);
    expect((await host.post('diagnosis-version', { analysisId, revision: 0 })).ok).toBe(false);
  } finally {
    await host.stop();
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('预算助手本地后端', () => {
  it('按月度预算分配计算同期执行率和累计偏差，不用年度比例替代', () => {
    const input = {
      ...buildBudgetInput('energy', 2026, '全企业', null, cutoff),
      target: { value: 12000, version: 1 },
      monthlyTargetValues: [1200, 1200, 1200, 1400, 1500, 1500, 4000 / 6, 4000 / 6, 4000 / 6, 4000 / 6, 4000 / 6, 4000 / 6],
      closedMonths: 6,
      actual: [1100, 1100, 1100, 1300, 1200, 1200, null, null, null, null, null, null],
    };
    const result = calculateBudget(input);
    expect(result.used).toBe(7000);
    expect(result.usedRate).toBeCloseTo(7000 / 12000 * 100, 8);
    expect(result.cumulativeBudget).toBe(8000);
    expect(result.periodExecutionRate).toBeCloseTo(87.5, 8);
    expect(result.periodVariance).toBe(-1000);
    expect(result.balance).toBe(5000);
  });

  it('月度预算缺失或合计不一致时不补齐正式分配', () => {
    const base = buildBudgetInput('energy', 2026, '全企业', null, cutoff);
    expect(calculateBudget({ ...base, monthlyTargetValues: [100, 100] }).monthlyTargetState).toBe('incomplete');
    expect(calculateBudget({ ...base, target: { value: 1200, version: 1 }, monthlyTargetValues: Array(12).fill(100) }).monthlyTargetState).toBe('configured');
    expect(calculateBudget({ ...base, target: { value: 1201, version: 1 }, monthlyTargetValues: Array(12).fill(100) }).monthlyTargetState).toBe('inconsistent');
    expect(calculateBudget({ ...base, target: { value: 1200, version: 1 }, monthlyTargetValues: Array(12).fill(100) }).periodExecutionRate).not.toBeNull();
    expect(calculateBudget({ ...base, target: { value: 1201, version: 1 }, monthlyTargetValues: Array(12).fill(100) }).periodExecutionRate).toBeNull();
  });

  it('情景追问使用选中的分月结果，未重算参数不借用基准或旧结果', () => {
    const service = new BalanceAiService();
    try {
      const snapshot = { current: buildBudgetInput('energy', 2026, '全企业', null, cutoff), units: [] };
      const { analysisId } = service.diagnoseBudget(snapshot);
      service.simulateBudget(analysisId, 'production', [24000, 25000], '生产安排');
      const ask = (question: string, pending = false) => service.answer(analysisId, question, [], [], { kind: 'production', pending }).answer;
      expect(ask('12月预计用多少？')).toContain('12月试算用量 7,447.56 tce');
      expect(ask('12月预计用多少？', true)).toContain('还没有按当前参数完成试算');
      expect(ask('基准情景12月预计用多少？')).toContain('7,948.46 tce');
      expect(ask('1月用多少？')).toContain('情景不改写历史实绩');
      expect(ask('节能措施情景12月呢？')).toContain('还没有按当前参数完成试算');
      const current = snapshot.current;
      if (current.kind !== 'energy') throw new Error('energy expected');
      const missing = diagnoseBudget({ ...current, target: { value: 1, version: 1 }, actual: current.actual.map((value, index) => index === 5 ? null : value) });
      expect(missing.budget.forecast).toBeNull();
      expect(budgetActualConclusion(missing)).toContain('已超过年度目标');
      const noExcess = diagnoseBudget({ ...current, actual: current.actual.map((value, index) => index === 5 ? null : value) });
      expect(budgetActualConclusion(noExcess)).toContain('实绩覆盖不完整');
      expect(budgetActualConclusion(noExcess)).not.toContain('尚未超过');
    } finally { service.close(); }
  });
  it('区分账面强度变化、统计限制与不同经营情景的管理建议', () => {
    const current = buildBudgetInput('energy', 2026, '全企业', null, cutoff);
    const diagnosis = diagnoseBudget(current);
    if (current.kind !== 'energy') throw new Error('预期读取能源预算');
    const conditional = diagnoseBudget({ ...current, excluded: ['待核定燃料'] });
    const insight = budgetProductionInsight(diagnosis.production)!;
    expect(insight.outputRate).toBeCloseTo(4.71, 2);
    expect(insight.energyRate).toBeCloseTo(3.2, 2);
    expect(insight.intensityRate).toBeCloseTo(-1.44, 2);
    expect(insight.title).toContain('改善');
    expect(budgetProductionInsight({ ...diagnosis.production!, intensity: diagnosis.production!.previousIntensity * 1.1 })?.title).toContain('上升');
    expect(budgetProductionInsight({ ...diagnosis.production!, previous: 0 })).toBeNull();
    expect(budgetAnalysisStates(conditional)).toEqual({ calculation: '基准试算完成', coverage: '统计口径待核实' });
    const low = calculateBudgetScenario(diagnosis, 'production', [24000, 25000], '经营计划');
    const high = calculateBudgetScenario(diagnosis, 'production', [100000, 100000], '增产计划');
    expect(budgetScenarioConclusion(conditional, low)).toContain('按当前折标口径');
    expect(budgetScenarioAdvice(diagnosis, low)).toContain('余量仍较大');
    expect(budgetScenarioConclusion(diagnosis, high)).toContain('高于年度目标');
    expect(budgetScenarioAdvice(diagnosis, high)).toContain('新增生产安排');
    expect(budgetScenarioAdvice(diagnosis, high)).not.toContain('余量仍较大');
    const zero = diagnoseBudget({ ...current, target: { value: 0, version: 2 } });
    expect(budgetScenarioConclusion(zero)).toContain('年度目标为零');
    expect(budgetScenarioConclusion(zero)).not.toContain('高于年度目标');
    const missing = diagnoseBudget({ ...current, target: null });
    expect(budgetScenarioConclusion(missing)).toContain('年度目标待配置');
  });
  it('从连续月度实际预测年末，缺月时只保留可核对实绩', () => {
    const input = buildBudgetInput('energy', 2026, '全企业', null, cutoff);
    if (input.kind !== 'energy') throw new Error('预期读取能源预算');
    const base = calculateBudget(input);
    expect(input.closedMonths).toBe(10);
    expect(input.actual.slice(10)).toEqual([null, null]);
    expect(base.used).toBeCloseTo(71526.3228, 5);
    expect(base.forecast).toBeCloseTo(86830.280949, 5);
    expect(base.monthlyLimit).toBeCloseTo(24536.8386, 5);
    expect(base.baselineMonthly).toBeCloseTo(7651.97907, 5);
    expect(base.status).toBe('预计余量较大');
    expect(calculateBudget({ ...input, target: { value: 89000, version: 2 } }).status).toBe('预计接近预算');

    const lower = calculateBudget({ ...input, target: { value: 80000, version: 2 } });
    expect(lower.forecast).toBe(base.forecast);
    expect(lower.status).toBe('预计超预算');
    expect(lower.gap).toBeCloseTo(6830.28);
    expect(calculateBudget({ ...input, target: { value: 70000, version: 3 } }).status).toBe('已超预算');
    expect(calculateBudget({ ...input, target: { value: 0, version: 4 } })).toMatchObject({
      status: '零目标待核查', gapRate: null, usedRate: null, monthlyLimit: null,
    });
    expect(calculateBudget({ ...input, target: null })).toMatchObject({ forecast: base.forecast, gap: null, status: '未配置目标' });
    expect(calculateBudget({ ...input, comparable: false })).toMatchObject({ forecast: null, status: '待形成预测' });

    const actualWithGap = input.actual.map((value, index) => index === 5 ? null : value);
    const incomplete = calculateBudget({ ...input, actual: actualWithGap, target: { value: 30000, version: 2 } });
    expect(incomplete).toMatchObject({ status: '已超预算', firstMissingMonth: 6, forecast: null, monthlyLimit: null, usedRate: null });
    expect(incomplete.actual).toHaveLength(5);
    const complete = calculateBudget(buildBudgetInput('energy', 2025, '全企业', null, cutoff));
    expect(complete.actual).toHaveLength(12);
    expect(complete).toMatchObject({ complete: true, forecast: null, yearEnd: complete.used });
    expect(calculateBudget(buildBudgetInput('energy', 2035, '全企业', null, cutoff))).toMatchObject({ used: null, forecast: null });
  });

  it('碳预测只缩放能源排放，过程和逸散年度量等额分摊，缺月保留连续累计', () => {
    const carbon = buildBudgetInput('carbon', 2026, '全企业', null, cutoff, true);
    if (carbon.kind !== 'carbon' || !carbon.monthly) throw new Error('缺少能源碳估算输入');
    const basis = { ...carbon.monthly, actual: [...Array<number>(10).fill(200), null, null],
      previous: Array<number>(12).fill(100), annualSupplement: [{ name: '工艺及逸散', value: 120, reference: '年度快照' }] };
    const result = diagnoseBudget({ ...carbon, monthly: basis });
    expect(result.budget).toMatchObject({ scale: 2, used: 2100, forecastMonths: [210, 210], forecast: 2520, balance: null, gap: null });
    basis.actual[5] = null;
    const missing = diagnoseBudget({ ...carbon, monthly: basis });
    expect(missing.budget).toMatchObject({ used: 1050, firstMissingMonth: 6, forecast: null });
    expect(missing.carbonMonthly?.issues.join('')).toContain('2026年6月');
  });
  it('历史分析不采用分析时点之后才登记的碳年度分摊', () => {
    const early = buildBudgetInput('carbon', 2026, '全企业', null, new Date('2026-06-01T00:00:00+08:00'), true);
    const recent = buildBudgetInput('carbon', 2026, '全企业', null, cutoff, true);
    if (early.kind !== 'carbon' || recent.kind !== 'carbon') throw new Error('缺少碳预算输入');
    expect(early.monthly?.annualSupplement).toEqual([]);
    expect(early.monthly?.omissions.join('')).toContain('在分析时点未确认可用');
    expect(recent.monthly?.annualSupplement).toHaveLength(2);
  });

  it('通过 HTTP 按当轮数据回答预算问题，碳清单待确认时保留缺口', async () => {
    const service = new BalanceAiService();
    const server = createServer(balanceAiHandler(service));
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('测试服务未分配端口');
    const post = (endpoint: string, data: object) => fetch(`http://127.0.0.1:${address.port}/api/balance-ai/${endpoint}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data),
    });
    try {
      const current = buildBudgetInput('energy', 2026, '全企业', null, cutoff);
      const unit = buildBudgetInput('energy', 2026, '生产车间B', 'eu-cement-grinding-line', cutoff);
      const workshop = buildBudgetInput('energy', 2026, '生产车间A', 'eu-clinker-line-1', cutoff);
      vi.stubEnv('CHRONOS_URL','http://127.0.0.1:1');
      const response = await post('budget-diagnose', { snapshot: { current, units: [unit, workshop] } });
      expect(response.status).toBe(200);
      const { analysis } = await response.json() as { analysis: ReturnType<BalanceAiService['diagnoseBudget']> };
      const ask = async (question: string, history: string[] = [], attachmentIds: string[] = []) => {
        const answer = await post('answer', { analysisId: analysis.analysisId, question, history, attachmentIds });
        expect(answer.status).toBe(200);
        return (await answer.json() as { answer: string }).answer;
      };
      expect(await ask('年底预计差多少？')).toContain('33,769.72 tce');
      expect(await ask('剩余月份每月能用多少？')).toContain('24,536.84 tce');
      expect(await ask('剩余月份每月能用多少？')).toContain('基准预测下的月均用能为 7,651.98 tce');
      expect(await ask('预测依据是什么？')).toContain('2025 年同范围');
      expect(await ask('预算设得合理吗？')).toContain('目标编制依据');
      expect(analysis.diagnosis.budget.conditional).toBe(false);
      expect(JSON.stringify(analysis.diagnosis)).not.toContain('RDF');
      expect(await ask('原煤为什么增加？')).toContain('生产车间A');
      expect(analysis.diagnosis.primaryDriverUnits[0]?.production).not.toBeNull();
      const production = analysis.diagnosis.production!;
      expect(production.scaleEffect + production.intensityEffect).toBeCloseTo(analysis.diagnosis.drivers.reduce((sum, row) => sum + row.change, 0));
      expect(analysis.diagnosis.drivers).toHaveLength(4);
      expect(analysis.diagnosis.drivers.reduce((sum, row) => sum + row.change, 0)).toBeCloseTo(
        71526.3228 - 71526.3228 / analysis.diagnosis.budget.scale!,
      );
      expect(await ask('哪些能源品种贡献了同比变化？')).toContain('对比上年同期');
      expect(await ask('生产车间B的情况如何？')).toContain('生产车间B累计用能');
      expect(await ask('那12月呢？', ['车间 B 的情况如何？'])).toContain('生产车间B · 2026年。');
      const upload = await post('attachments', { fileName: '生产计划.xlsx', size: 1, contentBase64: 'YQ==' });
      expect(upload.status).toBe(201);
      const { attachment } = await upload.json() as { attachment: { id: string } };
      expect(await ask('需要补哪些数据？', [], [attachment.id])).toContain('已接收 生产计划.xlsx，文件内容待人工核对。');

      const plan = await post('budget-scenario', { analysisId: analysis.analysisId, kind: 'production', values: [24000, 25000], source: '生产计划样本' });
      expect(plan.status).toBe(400);
      const saved = await post('budget-scenario', { analysisId: analysis.analysisId, kind: 'savings', values: [100, 200], source: '节能量测算样本' });
      expect(saved.status).toBe(200);
      const { scenarios } = await saved.json();
      expect(scenarios).toHaveLength(1);
      expect(scenarios[0].delta).toBeCloseTo(-300);
      expect(await ask('节能措施情景怎么样？')).toContain('较基准变化 -300 tce');
      expect((await post('budget-scenario', { analysisId: analysis.analysisId, kind: 'savings', values: [10000, 0], source: '超出基准' })).status).toBe(400);

      const carbon = buildBudgetInput('carbon', 2026, '全企业', null, cutoff);
      const carbonResponse = await post('budget-diagnose', { snapshot: { current: carbon, units: [] } });
      expect(carbonResponse.status).toBe(200);
      const body = await carbonResponse.json() as { analysis: ReturnType<BalanceAiService['diagnoseBudget']> };
      expect(body.analysis.diagnosis.summary).toContain('碳核算尚未确认');
      expect(body.analysis.diagnosis.budget).toMatchObject({ used: null, forecast: null, gap: null, usedRate: null });
      const rolling = buildBudgetInput('carbon', 2026, '全企业', null, cutoff, true);
      const rollingResponse = await post('budget-diagnose', { snapshot: { current: rolling, units: [] } });
      expect(rollingResponse.ok).toBe(true);
      const rollingResult = await rollingResponse.json();
      expect(rollingResult.analysis.diagnosis.budget.forecast).toBeCloseTo(321802.14, 2);
      const question = await post('answer', { analysisId: rollingResult.analysis.analysisId, question: '11月预计排放多少？' });
      expect((await question.json()).answer).toContain('11月覆盖来源基准预计排放 27,270.71 tCO₂e');
      const analysisId = rollingResult.analysis.analysisId;
      const carbonScenario = await post('budget-scenario', { analysisId, kind: 'savings', values: [570.3, 285.15], source: '降碳措施估算台账' });
      expect(carbonScenario.ok).toBe(true);
      const { scenarios: carbonScenarios } = await carbonScenario.json();
      expect(carbonScenarios[0].delta).toBeCloseTo(-855.45, 2);
      const followUp = await post('answer', { analysisId, question: '11月预计排放多少？', scenarioContext: { kind: 'savings', pending: false } });
      expect((await followUp.json()).answer).toContain('降碳措施情景，11月试算排放 26,700.41 tCO₂e');
      const invalid = await post('budget-scenario', { analysisId, kind: 'savings', values: [50000, 0], source: '超过当月基准排放' });
      expect(invalid.status).toBe(400);
      const legacy = await post('budget-scenario', { analysisId, kind: 'savings', values: [1000, 0], source: '旧版请求',
        carbonParameters: { sourceId: 'v11-energy-electricity' } });
      expect(legacy.status).toBe(400);
      expect((await post('budget-diagnose', { snapshot: { current: carbon, units: [unit] } })).status).toBe(400);
      expect((await post('answer', { analysisId: analysis.analysisId, question: '12月呢', scenarioContext: { kind: 'other', pending: false } })).status).toBe(400);
      const invalidCost = buildCostAiSnapshot({ year: 2026, month: 6, period: 'month' }, '全企业', cutoff);
      invalidCost.rows[0].current.quantity = -1;
      expect((await post('cost-diagnose', { snapshot: invalidCost })).status).toBe(400);
    } finally { vi.unstubAllEnvs();
      service.close();
      await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    }
  });
});

describe('能效助手本地后端', () => {
  it('区分检查已覆盖与本期缺报，同时保留明确的零值和同口径上月值', () => {
    const service = new BalanceAiService();
    const input = snapshot();
    const enterprise = input.facts.objects.find((item) => item.id === 'enterprise')!;
    input.facts.allocations = [];
    input.facts.objects = [{ ...enterprise, consumption: [{
      energyTypeId: 'electricity', name: '电力', unit: 'kWh', sourceIds: [],
      months: [
        { month: 5, closed: true, physicalAmount: 100, standardCoalAmount: null, deviation: null },
        { month: 6, closed: true, physicalAmount: 0, standardCoalAmount: null, deviation: null },
      ],
    }] }];
    try {
      const partial = service.diagnose({ ...input, issues: [], attachmentIds: [] });
      expect(partial.diagnosis.summary).toContain('数据不足');
      expect(partial.diagnosis.review?.readings?.rows).toEqual([{ energy: '电力', unit: 'kWh', month: 6, amount: 0, previous: 100 }]);
      expect(service.answer(partial.analysisId, `${enterprise.name}：请列出当前对象在本轮已记录的能源用量`).answer).toContain('6 月电力 0 kWh');
      expect(service.answer(partial.analysisId, `${enterprise.name}：请说明当前对象有哪些分析依据不足`).answer).toContain('能耗指标变化覆盖有限');
      input.facts.objects.push({ id: 'unit', name: '装配车间', kind: '一级用能单元', parent: enterprise.name,
        consumption: [], evidence: [], gaps: [], benchmarks: [{ id: 'metric', name: '单位产品综合能耗',
          unit: 'tce/t', sourceIds: ['benchmark'], actual: 0.95, target: 1, direction: 'low' }] });
      const checked = service.diagnose({ ...input, issues: [], attachmentIds: [] }).diagnosis;
      expect(checked.summary).toContain('可检查的项目未发现规则异常');
      expect(checked.review?.checks).toEqual(['能效对标覆盖 1/1 个一级单元']);
      input.facts.objects.pop();
      input.facts.objects[0].consumption[0].months[1].physicalAmount = null;
      const missing = service.diagnose({ ...input, issues: [], attachmentIds: [] }).diagnosis;
      expect(missing.summary).toContain('数据不足');
      expect(missing.review?.readings).toBeUndefined();
    } finally {
      service.close();
    }
  });

  it('按提问期间和能源回答，企业用量不被分配差额抢占，成本生产追问能返回已有计算', () => {
    const service = new BalanceAiService();
    try {
      const result = service.diagnose({ ...snapshot(), attachmentIds: [] });
      const futurePeriod = { year: 2026, month: 12, grain: 'month' as const };
      const future = service.diagnose({ ...snapshot(), attachmentIds: [], period: '2026 年 12 月',
        facts: buildBalanceAiFacts(futurePeriod, buildFlowAnalysisDataset(futurePeriod, 'level1'), buildBalanceAiObjects(2026, 'month', 12), cutoff) });
      expect(future.diagnosis.reportContext?.dataState).toContain('本期尚未开始');
      expect(service.answer(result.analysisId, '生产车间B 5月能效怎么样？').answer).toContain('请在页面应用所需月份');
      expect(service.answer(result.analysisId, '生产车间B从5月到6月能效变化如何？').answer).not.toContain('请在页面应用所需月份');
      const electricity = service.answer(result.analysisId, '全企业6月用电量多少？').answer;
      expect(electricity).toContain('电力消费');
      expect(electricity).not.toContain('待分配');
      const cost = service.diagnoseCost(buildCostAiSnapshot({ year: 2026, month: 6, period: 'month' }, '全企业', cutoff));
      expect(service.answer(cost.analysisId, '4月电费多少？').answer).toContain('请在页面应用所需期间');
      expect(service.answer(cost.analysisId, '电力成本和产量有什么关系？').answer).toContain('暂不能分解生产因素影响');
      expect(service.answer(cost.analysisId, '单位产量用量对成本的影响呢？').answer).toContain('暂不能分解生产因素影响');
      expect(service.answer(cost.analysisId, '电价是不是上涨了？').answer).toContain('平均综合成本影响');
      expect(service.answer(cost.analysisId, '产品A产量对电费的影响？').answer).toContain('还需要对应的分表和业务量数据');
    } finally { service.close(); }
  });
  it('通过 HTTP 复算三个案例，并按问题切换查询对象和依据', async () => {
    const service = new BalanceAiService();
    const server = createServer(balanceAiHandler(service));
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('测试服务未分配端口');
    const post = (path: string, data: object) => fetch(`http://127.0.0.1:${address.port}/api/balance-ai/${path}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data),
    });
    try {
      const response = await post('diagnose', { snapshot: snapshot() });
      expect(response.status).toBe(200);
      const { analysis } = await response.json() as { analysis: ReturnType<BalanceAiService['diagnose']> };
      const { highlights, observations } = analysis.diagnosis;
      const allocation = observations!.find(e => e.finding.title === '电力待分配')!.finding;
      const production = observations!.find(e => e.object === '生产车间B' && e.finding.metrics?.some(m=>m.label === '综合能耗变化'))!.finding;
      expect(analysis.diagnosis.findingCount).toBe(1);
      expect(highlights[0].object).toBe('动力中心');
      expect(highlights[0].reportFindings?.[0].metrics?.[2].value).toBeCloseTo(15.31);
      expect(allocation.facts.join(' ')).toContain('725,020 kWh');
      expect(allocation.facts.join(' ')).toContain('15,912,000 kWh');
      expect(production.triggerBasis).toBe('prior-year');
      expect(production.analysis).toBeUndefined();
      const monthly = analysis.diagnosis.analysis?.themes.find(t=>t.id===analysis.diagnosis.analysis?.primaryThemeId);
      expect(monthly?.object).toBe('生产车间B');
      expect(monthly?.basis).toBe('previous-month');
      expect(monthly?.decomposition?.scale).toBeCloseTo(-31.52);
      expect(monthly?.decomposition?.intensity).toBeCloseTo(36.37);
      expect(monthly?.decomposition?.net).toBeCloseTo(4.85);
      expect(monthly?.comparableOutput).toBeUndefined();
      expect(analysis.diagnosis.reportContext?.boundaries.join('')).toContain('厂内转换产出 2,280,000');

      const ask = async (question: string, history: string[] = [], attachmentIds: string[] = []) => {
        const result = await post('answer', { analysisId: analysis.analysisId, question, history, attachmentIds });
        expect(result.status).toBe(200);
        return ((await result.json()) as { answer: string }).answer;
      };
      const lossQuestion = '车间B的损耗是什么情况？';
      expect(await ask(lossQuestion)).toContain('本期数据未提供可归属到该对象的损失量');
      expect(await ask('那下一步怎么查？', [lossQuestion])).toContain('按班次核对电力');
      expect(await ask('动力中心蒸汽消费是多少？', [lossQuestion])).toContain('2,950 GJ');
      expect(await ask('全企业已经登记了哪些损失？')).toContain('蒸汽 20 GJ');
      expect(await ask('车间B和动力中心的损耗？')).toContain('请指明想先核查哪个对象');
      expect(await ask('能省多少？')).toContain('无法可靠测算');
      const attachmentResponse = await post('attachments', { fileName: '现场记录.pdf', size: 1, contentBase64: 'YQ==' });
      expect(attachmentResponse.status).toBe(201);
      const { attachment } = await attachmentResponse.json() as { attachment: { id: string } };
      expect(await ask('这是现场资料', [], [attachment.id])).toContain('已接收 现场记录.pdf，文件内容待人工核对');
    } finally {
      service.close();
      await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    }
  });

  it('通过 HTTP 返回年度汇总并只使用已结束月份生成趋势和问答', async () => {
    const service = new BalanceAiService();
    const server = createServer(balanceAiHandler(service)).listen(0, '127.0.0.1');
    await once(server, 'listening');
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('测试服务未分配端口');
    const post = (path: string, data: object) => fetch(`http://127.0.0.1:${address.port}/api/balance-ai/${path}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data),
    });
    try {
      const annualPeriod = { ...period, grain: 'year' as const, month: 2 };
      const flow = buildFlowAnalysisDataset(annualPeriod, 'level1');
      const facts = buildBalanceAiFacts(annualPeriod, flow, buildBalanceAiObjects(2026, 'year', 2), cutoff);
      const response = await post('diagnose', { snapshot: { ...snapshot(), period: '2026 年度', facts,
        issues: issues.map((issue) => ({ ...issue, efficiencyMetricNames: ['单位产品综合能耗'] })) } });
      expect(response.status).toBe(200);
      const { analysis } = await response.json() as { analysis: ReturnType<BalanceAiService['diagnose']> };
      expect(analysis.diagnosis.review?.gaps.some(gap => gap.label === '电力 · 年度分配覆盖期待核对')).toBe(true);
      expect(analysis.diagnosis.observations?.some(entry => entry.finding.title === '电力待分配')).toBe(false);
      const steam = analysis.diagnosis.highlights.find(h=>h.object==='动力中心')!;
      const comparison = analysis.diagnosis.annualComparison!;
      expect(comparison).toMatchObject({
        object: '生产车间B', year: 2026, throughMonth: 10, current: { output: 78250 }, previous: { output: 78850 },
      });
      expect(comparison.decomposition.scale).toBeCloseTo(-30.676945);
      expect(comparison.decomposition.intensity).toBeCloseTo(159.650366);
      expect(comparison.decomposition.net).toBeCloseTo(128.973421);
      const incomplete = structuredClone(facts);
      const previousIntensity = incomplete.objects.find((object) => object.id === comparison.objectId)!.intensity!;
      previousIntensity.annualBaseline!.months = previousIntensity.annualBaseline!.months.filter((point) => point.month !== 6);
      const incompleteResult = service.diagnose({ ...snapshot(), period: '2026 年度', facts: incomplete, attachmentIds: [] });
      expect(incompleteResult.diagnosis.annualComparison?.objectId).not.toBe(comparison.objectId);
      const monthlyAllocation = facts.allocations.filter(entry => entry.rows.some(row => row.name === '电力'));
      expect(monthlyAllocation.length).toBeGreaterThan(2);
      expect(monthlyAllocation.every(entry => entry.month <= 10)).toBe(true);
      expect(monthlyAllocation.find(entry => entry.month === 6)?.rows.find(row => row.name === '电力')?.unallocated).toBeCloseTo(725020);
      expect(steam.reportFindings?.[0].trend?.points.some((point) => point.month === 6)).toBe(true);
      expect(analysis.diagnosis.review?.readings).toMatchObject({ basis: '1–10 月累计' });
      const interruptedFacts = structuredClone(facts);
      const periodCoverage = interruptedFacts.objects.find((object) => object.id === 'enterprise')!.consumption;
      periodCoverage[0].annual!.months = [1, 2, 4, 6, 7, 8];
      periodCoverage[1].annual!.hasAnnualEntry = true;
      const interrupted = service.diagnose({ ...snapshot(), period: '2026 年度', facts: interruptedFacts, attachmentIds: [] });
      expect(interrupted.diagnosis.review?.readings?.basis).toBeUndefined();
      expect(interrupted.diagnosis.review?.readings?.rows.slice(0, 2).map(({ basis }) => basis))
        .toEqual(['1–2、4、6–8 月累计', '年度补录']);
      const query = async (question: string) =>
        (await (await post('answer', { analysisId: analysis.analysisId, question })).json()).answer as string;
      expect(await query('全企业2026年度用电量多少？')).toContain('月累计');
      expect(await query('全企业2026年6月用电量多少？')).toContain('6 月 13,795,000 kWh');
      expect(await query('全企业2026年11月用电量多少？')).toContain('缺少所问月份');
    } finally {
      service.close();
      await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    }
  });

  it('缺少上月或分母为零时保留规则依据，跳过归因分解', () => {
    const input = snapshot();
    const facts: BalanceFacts = input.facts;
    const workshop = facts.objects.find((item) => item.id === 'eu-cement-grinding-line')!;
    workshop.intensity!.months.find((item) => item.month === 5)!.output = 0;
    const analysis = new BalanceAiService().diagnose({ ...input, attachmentIds: [] });
    expect(analysis.diagnosis.highlights.some(h=>h.object===workshop.name)).toBe(false);
    expect(analysis.diagnosis.observations?.some(e=>e.object===workshop.name && e.finding.decomposition)).toBe(false);
    expect(analysis.diagnosis.highlights[0].reportFindings?.[0].metrics?.[0].value).toBe(2950);
  });

  it('按同品种两期台账复算成本，保留账单差额及零值和缺报的区别', () => {
    const service = new BalanceAiService();
    const input = buildCostAiSnapshot({ year: 2026, month: 6, period: 'month' }, '全企业', new Date('2026-11-21T04:00:00Z'));
    const { analysisId, diagnosis } = service.diagnoseCost(input);
    expect(diagnosis.currentTotal).toBeCloseTo(460.1);
    expect(diagnosis.change).toBeCloseTo(5.7);
    const electricity = diagnosis.rows.find((row) => row.name === '电力')!;
    expect(electricity.volumeEffect).toBeCloseTo(5.27397);
    expect(electricity.averageEffect).toBeCloseTo(-1.27397);
    expect(electricity.unexplained).toBe(0);
    expect(service.answer(analysisId, '那用量影响多少？', ['电力费用为什么变了？']).answer).toContain('+5.27 万元');
    expect(service.answer(analysisId, '车间 B 的成本是多少？').answer).toContain('一级父单元未登记同品种消费');
    const zeroOrMissing = service.diagnoseCost({ ...input, rows: [{
      name: '电力', unit: 'kWh', current: { cost: 0, quantity: 10 }, previous: { cost: null, quantity: 10 },
    }] }).diagnosis;
    expect(zeroOrMissing.currentTotal).toBe(0);
    expect(zeroOrMissing.change).toBeNull();
    expect(zeroOrMissing.rows[0].volumeEffect).toBeNull();
    const missingQuantity = service.diagnoseCost({ ...input, rows: [{
      ...electricity, current: { ...electricity.current, quantity: null },
    }] }).diagnosis;
    expect(missingQuantity.rows[0].unexplained).toBeCloseTo(4);
    expect(missingQuantity.attribution.decomposed).toBe(0);
    const idleWithFees = service.diagnoseCost({ ...input, rows: [{
      name: '电力', unit: 'kWh', current: { cost: 1, quantity: 0 }, previous: { cost: 3, quantity: 10 },
    }] }).diagnosis.rows[0];
    expect(idleWithFees.volumeEffect).toBe(-3);
    expect(idleWithFees.averageEffect).toBeNull();
    expect(idleWithFees.unexplained).toBe(1);
    service.close();
  });

  it('将未来的 12 月与尚未结束的 11 月作为模拟台账分解，避免费用上涨直接触发降本策略', () => {
    const service = new BalanceAiService();
    const input = buildCostAiSnapshot({ year: 2026, month: 12, period: 'month' }, '全企业', new Date('2026-11-21T04:00:00Z'));
    const { diagnosis } = service.diagnoseCost(input);
    expect(diagnosis.dataState).toContain('模拟数据分析 · 本期尚未开始、基期尚未结束');
    expect(diagnosis.currentTotal).toBeCloseTo(482.6);
    expect(diagnosis.change).toBeCloseTo(20.6);
    expect(diagnosis.rate).toBeCloseTo(20.6 / 462 * 100);
    expect(diagnosis.attribution.decomposed).toBe(4);
    const electricity = diagnosis.rows.find((row) => row.name === '电力')!;
    expect(electricity.volumeEffect).toBeCloseTo(9.76457);
    expect(electricity.averageEffect).toBeCloseTo(0.23543);
    expect(electricity.productionEffect).toBeNull();
    diagnosis.rows.forEach((row) => {
      expect(row.volumeEffect! + row.averageEffect! + row.unexplained!).toBeCloseTo(row.change!);
      expect(row.productionEffect).toBeNull();
    });
    expect(diagnosis.strategies).toHaveLength(0);
    expect(diagnosis.checks.find((item) => item.object === '原煤')?.action).toContain('入厂煤价');
    expect(diagnosis.checks.find((item) => item.object === '天然气')?.action).toContain('单位产汽气耗');
    expect(diagnosis.allocationImpact.join('')).toContain('企业层面的费用和实物量仍可比较');
    const matchedUnits = service.diagnoseCost({ ...input, allocationIssues: [] }).diagnosis;
    expect(matchedUnits.strategies).toHaveLength(0);
    service.close();
  });
});
