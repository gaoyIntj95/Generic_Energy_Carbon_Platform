// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { DeepSeekAgent, renderGroundedAnswer, type AgentTool } from '../server/balance-ai/deepseek';
import { BalanceAiService } from '../server/balance-ai/service';
import { balanceAiHandler } from '../server/balance-ai/http';
import { buildAgentTools } from '../server/balance-ai/agentTools';
import { diagnoseBudget } from '../server/balance-ai/budgetDiagnosis';
import { diagnoseCost } from '../server/balance-ai/costDiagnosis';
import { buildBudgetInput } from '../src/pages/newPrototype/budgetAiSnapshot';
import { buildFlowAnalysisDataset } from '../src/mocks/energyFlowSelector';
import { buildBalanceAiFacts } from '../src/pages/newPrototype/balanceAiFacts';
import { buildBalanceAiObjects } from '../src/pages/newPrototype/balanceAiWorkflow';
import type { CostSnapshot } from '../src/modules/energy-efficiency/costAiContract';

const config = { apiKey: 'test-key-not-real', model: 'deepseek-flash' };
const response = (answer: string, evidenceIds = ['E1']) => Response.json({ choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: JSON.stringify({ answer, evidenceIds }) } }] });
const budgetInsight = (request: RequestInit | undefined, analysis: string) => {
  const body = JSON.parse(String(request?.body));
  const { tasks, catalog, scenario } = JSON.parse(body.messages.at(-1).content);
  const key = tasks && Object.keys(tasks)[0];
  const evidenceIds = key === 'boundary' && tasks[key].evidence.includes('CARBON_SOURCES')
    ? ['CARBON_LIMIT', 'CARBON_SOURCES'] : key && tasks[key].evidence.slice(0, 2);
  const content = catalog ? { read: [scenario === 'savings' && catalog.remaining ? 'remaining' : Object.keys(catalog)[0]] }
    : { [key]: { evidenceIds, analysis } };
  return Response.json({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(content) } }] });
};
const call = (name: string, args = {}) => Response.json({ choices: [{ finish_reason: 'tool_calls', message: { role: 'assistant', content: null,
  tool_calls: [{ id: 'tool-1', type: 'function', function: { name, arguments: JSON.stringify(args) } }] } }] });
const scope: AgentTool = { name: 'get_analysis_scope', description: '测试台账', parameters: { type: 'object', properties: {} }, run: () => ({ used: 123.456 }) };
const run = (transport: typeof fetch, tools = [scope], signal?: AbortSignal) => new DeepSeekAgent(config, transport).answer({ question: '用量多少？', context: {}, history: [], tools, signal });
const cutoff = new Date('2026-11-21T00:00:00+08:00');
const budgetSnapshot = () => ({ current: buildBudgetInput('energy', 2026, '全企业', null, cutoff), units: [] });
const costSnapshot: CostSnapshot = { scope: '全企业', period: '2026年6月', baseline: '2026年5月', allocationGaps: [],
  rows: [{ name: '电力', unit: 'kWh', current: { cost: 120, quantity: 1500000 }, previous: { cost: 100, quantity: 1400000 } }] };
afterEach(() => vi.useRealTimers());

describe('DeepSeek 有限工具问答', () => {
  it('问答和报告共用配置的模型网关，并保留版本路径', async () => {
    const transport = vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(call('get_analysis_scope'))
      .mockResolvedValueOnce(response('本期用量为 {{E1.used}}。'))
      .mockResolvedValueOnce(response('报告已生成。'));
    const agent = new DeepSeekAgent({ ...config, baseUrl: 'http://gateway.example:18901/v1/' }, transport);
    await agent.answer({ question: '用量多少？', context: {}, history: [], tools: [scope] });
    await agent.writeReport('生成报告', {}, AbortSignal.timeout(1000));
    expect(transport.mock.calls.map(([url]) => url)).toEqual(Array(3).fill('http://gateway.example:18901/v1/chat/completions'));
    const requests = transport.mock.calls.map(([, request]) => JSON.parse(String(request?.body)));
    expect(requests.every((request) => request.model === config.model)).toBe(true);
    expect(requests[0].response_format).toBeUndefined();
    expect(requests[1].response_format).toBeUndefined();
    expect(requests.map((request) => request.tool_choice)).toEqual(['required', undefined, undefined]);
    expect(requests[2].response_format).toEqual({ type: 'json_object' });
    expect(requests[2].chat_template_kwargs).toEqual({ thinking: false });
  });

  it('开场超长时要求模型精简，保留证据引用，不直接截断原文', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValueOnce(call('get_analysis_scope'))
      .mockResolvedValueOnce(response('需要反复核对依据。'.repeat(40))).mockResolvedValueOnce(response('依据已核对，原因仍需验证。'));
    const result = await new DeepSeekAgent(config, fetch).answer({ question: '请简短开场', context: {}, history: [], tools: [scope], maxAnswerCharacters: 220 });
    expect(result.answer).toBe('依据已核对，原因仍需验证。');
    expect(String(fetch.mock.calls[2][1]?.body)).toContain('回答超过220字符');
    expect(result.sources).toHaveLength(1);
  });
  it('自动开场成功后缓存，后续追问承接开场，新快照不继承，无效分析被拒绝', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(call('get_analysis_scope')).mockResolvedValueOnce(response('开场解读，原因待验证。'))
      .mockResolvedValueOnce(call('get_analysis_scope')).mockResolvedValueOnce(response('承接开场继续分析。'))
      .mockResolvedValueOnce(call('get_analysis_scope')).mockResolvedValueOnce(response('新的开场解读。'));
    const service = new BalanceAiService(config, fetch);
    const input = { period: '2026年6月', cutoff: '', issues: [], attachmentIds: [] };
    const first = service.diagnose(input);
    try {
      const pending = service.opening(first.analysisId);
      await expect(service.opening(first.analysisId)).rejects.toThrow('仍在分析');
      const reply = await pending;
      expect(await service.opening(first.analysisId)).toEqual(reply);
      expect(fetch).toHaveBeenCalledTimes(2);
      await service.answerIntelligently(first.analysisId, '那么下一步呢？');
      expect(JSON.parse(String(fetch.mock.calls[2][1]?.body)).messages).toContainEqual({ role: 'assistant', content: reply.answer });
      await service.opening(service.diagnose(input).analysisId);
      expect(JSON.parse(String(fetch.mock.calls[4][1]?.body)).messages.filter((message: { role: string }) => message.role === 'assistant')).toEqual([]);
      await expect(service.opening('missing')).rejects.toThrow('当前分析已失效');
    } finally { service.close(); }
  });

  it('成本和能源开场独立，碳预算受限研判与原报告和追问分别取数', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValueOnce(call('get_analysis_scope'))
      .mockResolvedValueOnce(response('已读取当前专业依据。'))
      .mockImplementation(async (_, request) => budgetInsight(request, '先对照目标底稿与台账中的来源清单，复核两边分别纳入哪些项目。若复核改变可比范围，再按一致边界更新比较结果。'));
    const service = new BalanceAiService(config, fetch);
    const cost = service.diagnoseCost(costSnapshot);
    const budget = service.diagnoseBudget(budgetSnapshot());
    const carbon = service.diagnoseBudget({ current: buildBudgetInput('carbon', 2026, '全企业', null, cutoff, true), units: [] });
    try {
      for (const analysis of [cost, budget, carbon]) {
        const result = await service.opening(analysis.analysisId);
        expect(await service.opening(analysis.analysisId)).toEqual(result);
      }
      expect(await service.opening(carbon.analysisId)).toMatchObject({ judgment: { state: 'limited' } });
      expect(await service.budgetReport(carbon.analysisId, 'baseline', [])).toEqual({});
      const answer = await service.answerIntelligently(carbon.analysisId, '同因子同比与排放源分项如何？');
      expect(answer.mode).toBe('local');
      expect(answer.answer).toContain('原煤');
      expect(fetch).toHaveBeenCalledTimes(5);
      const requests = [0, 2].map((index) => String(fetch.mock.calls[index][1]?.body));
      expect(requests[0]).toContain('平均综合成本');
      expect(requests[1]).toContain('catalog');
      const prompts = requests.map((body) => JSON.parse(body).messages);
      for (const messages of prompts) expect(messages.filter((message: { role: string }) => message.role === 'assistant')).toHaveLength(0);
    } finally { service.close(); }
  });

  it('预算情景解读使用当前已算结果，拒绝未重算参数并与基准解读独立', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>()
      .mockImplementation(async (_, request) => budgetInsight(request, String(request?.body).includes('savings')
        ? '措施情景的变化须结合有效的计量基线核实。可先锁定预计实施的负荷，确认可调整窗口后再比较方案。'
        : '先复核折标范围及目标编制假设，确认可比后再判断执行差异。若后续计划变化，应更新本轮基准。'));
    const service = new BalanceAiService(config, fetch);
    const { analysisId } = service.diagnoseBudget(budgetSnapshot());
    try {
      const baseline = await service.opening(analysisId);
      expect(baseline.answer).toContain('折标');
      await expect(service.opening(analysisId, undefined, { kind: 'savings', pending: false })).rejects.toThrow('尚未完成试算');
      const { scenarios } = service.simulateBudget(analysisId, 'savings', [100, 200], '已提供的节能计划');
      const scenario = await service.opening(analysisId, undefined, { kind: 'savings', pending: false });
      expect(scenario.answer).toContain('措施情景的变化');
      expect(String(fetch.mock.calls.at(-1)?.[1]?.body)).toContain(scenarios[0].yearEnd.toLocaleString('zh-CN', { maximumFractionDigits: 2 }));
      await expect(service.opening(analysisId, undefined, { kind: 'savings', pending: true })).rejects.toThrow('尚未完成试算');
      await expect(service.opening(analysisId)).resolves.toEqual(baseline);
      expect(fetch).toHaveBeenCalledTimes(3);
    } finally { service.close(); }
  });

  it('自动开场失败不缓存，可重试且不污染对话历史', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValueOnce(new Response('unavailable', { status: 503 }))
      .mockResolvedValueOnce(call('get_analysis_scope')).mockResolvedValueOnce(response('重试完成。'));
    const service = new BalanceAiService(config, fetch);
    const { analysisId } = service.diagnose({ period: '2026年6月', cutoff: '', issues: [], attachmentIds: [] });
    try {
      await expect(service.opening(analysisId)).rejects.toThrow();
      expect(await service.opening(analysisId)).toMatchObject({ answer: '重试完成。', mode: 'deepseek' });
      expect(JSON.parse(String(fetch.mock.calls[1][1]?.body)).messages.filter((message: { role: string }) => message.role === 'assistant')).toEqual([]);
    } finally { service.close(); }
  });

  it('执行模型选择的工具，再用程序证据填入数字，密钥不在业务上下文中', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValueOnce(call('get_analysis_scope')).mockResolvedValueOnce(response('本期用量 {{E1.used}} tce。'));
    const reply = await run(fetch);
    expect(reply).toMatchObject({ answer: '本期用量 123.46 tce。', mode: 'deepseek', toolsUsed: ['get_analysis_scope'] });
    const request = JSON.parse(String(fetch.mock.calls[1][1]?.body));
    expect(request.messages.at(-1)).toMatchObject({ role: 'tool', tool_call_id: 'tool-1' });
    expect(request.messages.at(-1).content).toContain('123.456');
    expect(JSON.stringify(request)).not.toContain(config.apiKey);
    expect(request.thinking.type).toBe('disabled');
  });

  it('拒绝虚构数字、无效证据、空值和原型路径', () => {
    const evidence = new Map([['E1', { label: '台账', data: { used: 0, missing: null, averageEffect: -1.273973, currentAverage: 0.242117 } }]]);
    expect(renderGroundedAnswer(JSON.stringify({ answer: '{{E1.used}}', evidenceIds: ['E1'] }), evidence).answer).toBe('0');
    expect(() => renderGroundedAnswer(JSON.stringify({ answer: '{{E1.budget.used}}', evidenceIds: ['E1'] }), evidence)).toThrow('实际存在的同名字段：{{E1.used}}');
    for (const answer of ['本期节能999吨', '{{E2.used}}', '{{E1.missing}}', '{{E1.__proto__.x}}', '{{E1.unknown}}']) {
      expect(() => renderGroundedAnswer(JSON.stringify({ answer, evidenceIds: ['E1'] }), evidence)).toThrow();
    }
    expect(renderGroundedAnswer(JSON.stringify({ answer: '用量 {{E1.data.used}}。' }), evidence)).toMatchObject({ answer: '用量 0。', sources: [{ id: 'E1', label: '台账' }] });
    expect(() => renderGroundedAnswer(JSON.stringify({ answer: '没有数据也随意判断。' }), evidence)).toThrow();
    expect(renderGroundedAnswer(JSON.stringify({ answer: '{{E1.averageEffect}}万元，{{E1.currentAverage}}元/千瓦时。' }), evidence).answer).toBe('-1.27万元，0.242117元/千瓦时。');
  });

  it('未查证据就回答时要求修正，仍不合格则明确失败', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockImplementation(async () => response('直接节能99吨。'));
    await expect(run(fetch)).rejects.toThrow('证据与数值引用校验');
    expect(fetch).toHaveBeenCalledTimes(2);
    for (const [, init] of fetch.mock.calls) {
      const request = JSON.parse(String(init?.body));
      expect(request.tool_choice).toBe('required');
      expect(request.response_format).toBeUndefined();
    }
  });

  it('能效发现追问由模型撰写，引用失败后只用已取得的证据重写并保存', async () => {
    const transport = vi.fn<typeof globalThis.fetch>().mockResolvedValue(new Response(null, { status: 503 }));
    const service = new BalanceAiService(config, transport, ':memory:');
    const period = { year: 2026, grain: 'month' as const, month: 6 };
    const facts = buildBalanceAiFacts(period, buildFlowAnalysisDataset(period, 'level1'), buildBalanceAiObjects(2026, 'month', 6), cutoff);
    const { analysisId } = service.diagnose({ period: '2026 年 6 月', cutoff: '', facts, issues: [], attachmentIds: [] },
      { owner: 'test-owner', fingerprint: 'june-ledger' });
    try {
      await service.runDiagnosis(analysisId);
      transport.mockClear();
      const question = '动力中心，蒸汽消费偏高如何核查？';
      transport.mockResolvedValueOnce(call('read_balance_diagnosis', { object: '动力中心' }))
        .mockResolvedValueOnce(response('蒸汽消费为 {{E1.highlights.0.metrics.2.value}} GJ。'))
        .mockImplementationOnce(async (_, init) => {
          const request = JSON.parse(String(init?.body));
          expect(request.tools).toBeUndefined();
          expect(request.response_format).toEqual({ type: 'json_object' });
          expect(request.messages.at(-1).content).toContain('证据编号不存在');
          const { data } = JSON.parse(request.messages.find((message: { role: string }) => message.role === 'tool').content);
          const metric = data.highlights[0].reportFindings[0].metrics.find((item: { unit: string }) => item.unit === 'GJ');
          expect(metric.value.value).toBe(2950);
          return response(`本月蒸汽消费 ${metric.value.citation} GJ。先核对供用计量点，再补查相近负荷下的分班次台账。`);
        });
      const ask = () => service.answerSaved(analysisId, 'finding-question-01', question, [], 0);
      const reply = await ask();
      expect(reply.mode).toBe('deepseek');
      expect(reply.revision).toBe(0);
      expect(reply.answer).toContain('2,950 GJ');
      expect(reply.answer).toContain('相近负荷下的分班次台账');
      expect(reply.sources).toEqual([{ id: 'E1', label: '综合能效分析依据 · 动力中心 · 2026年6月' }]);
      expect(await ask()).toEqual(reply);
      expect(service.history?.messages(analysisId).messages).toHaveLength(1);
      expect(transport).toHaveBeenCalledTimes(3);

      transport.mockResolvedValueOnce(call('get_analysis_scope')).mockResolvedValueOnce(response('可先补取分班次计量记录。'));
      const edited = await service.answerSaved(analysisId, 'finding-question-02', `${question}夜班要查哪些记录？`, [], 0);
      expect(edited.mode).toBe('deepseek');
      const request = JSON.parse(String(transport.mock.calls[3][1]?.body));
      expect(request.messages).toContainEqual({ role: 'assistant', content: reply.answer });
    } finally { service.close(); }
  });

  it.each([true, false])('能效引用重写仍失败时只接受有依据的定性模型回答（有效=%s）', async (valid) => {
    const transport = vi.fn<typeof globalThis.fetch>().mockResolvedValueOnce(call('get_analysis_scope'))
      .mockResolvedValueOnce(response('用量为999吨。')).mockResolvedValueOnce(response('用量 {{E1.v99}}。'))
      .mockResolvedValueOnce(response(valid ? '应先核对计量范围。' : '用量 {{E1.v1}}。'));
    const result = new DeepSeekAgent(config, transport).answer({ question: '怎么核查？', context: {}, history: [], tools: [scope], balanceQuestion: true });
    if (valid) await expect(result).resolves.toMatchObject({ answer: '应先核对计量范围。', mode: 'deepseek', sources: [{ id: 'E1', label: '测试台账' }] });
    else await expect(result).rejects.toThrow('模型本次未能生成可核对的回答，请直接重试');
    expect(transport).toHaveBeenCalledTimes(4);
    const request = JSON.parse(String(transport.mock.calls[3][1]?.body));
    expect(request.messages.at(-1).content).toContain('省略具体数值');
    expect(request.tools).toBeUndefined();
  });

  it('未知工具不执行，给模型可恢复错误，后续正确查询可继续', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValueOnce(call('execute_sql', { sql: 'delete' }))
      .mockResolvedValueOnce(call('get_analysis_scope')).mockResolvedValueOnce(response('用量 {{E1.used}} tce。'));
    await expect(run(fetch)).resolves.toMatchObject({ toolsUsed: ['get_analysis_scope'] });
    expect(String(fetch.mock.calls[1][1]?.body)).toContain('工具不可用');
  });

  it('工具循环达到上限时停止，不无限请求', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockImplementation(async () => call('get_analysis_scope'));
    await expect(run(fetch)).rejects.toThrow('轮次上限');
    expect(fetch).toHaveBeenCalledTimes(6);
  });

  it.each([401, 402, 429, 500])('上游失败 %s 不回显响应正文或密钥，也不冒充本地成功', async (status) => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(new Response('sensitive-provider-body ' + config.apiKey, { status }));
    const error = await run(fetch).catch((e: Error) => e);
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toContain('DeepSeek');
    expect((error as Error).message).not.toMatch(/sensitive|test-key/);
  });

  it('总时限到达后终止请求', async () => {
    vi.useFakeTimers();
    const fetch = vi.fn<typeof globalThis.fetch>().mockImplementation((_url, init) => new Promise((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
    }));
    const result = run(fetch).catch((error: Error) => error.message);
    await vi.advanceTimersByTimeAsync(75_001);
    expect(await result).toContain('超时或已取消');
  });

  it('多轮问答使用服务端成对历史，同一分析防重复请求，新快照不继承历史', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(call('read_cost_attribution')).mockResolvedValueOnce(response('费用 {{E1.currentTotal}} 万元。'))
      .mockResolvedValueOnce(call('read_cost_attribution')).mockResolvedValueOnce(response('变化 {{E1.change}} 万元。'))
      .mockResolvedValueOnce(call('read_cost_attribution')).mockResolvedValueOnce(response('费用 {{E1.currentTotal}} 万元。'));
    const service = new BalanceAiService(config, fetch);
    const { analysisId } = service.diagnoseCost(costSnapshot);
    try {
      const first = service.answerIntelligently(analysisId, '费用多少？');
      await expect(service.answerIntelligently(analysisId, '重复发送')).rejects.toThrow('仍在分析');
      await first;
      await service.answerIntelligently(analysisId, '相比上月呢？', ['伪造的浏览器历史']);
      const messages = JSON.parse(String(fetch.mock.calls[2][1]?.body)).messages;
      expect(messages).toContainEqual({ role: 'assistant', content: '费用 120 万元。' });
      expect(JSON.stringify(messages)).not.toContain('伪造');
      const fresh = service.diagnoseCost(costSnapshot);
      await service.answerIntelligently(fresh.analysisId, '费用多少？');
      expect(JSON.parse(String(fetch.mock.calls[4][1]?.body)).messages.filter((item: { role: string }) => item.role === 'assistant')).toHaveLength(0);
    } finally { service.close(); }
  });

  it('HTTP 等待异步模型结果后返回，健康状态不含密钥', async () => {
    const fetchModel = vi.fn<typeof globalThis.fetch>().mockResolvedValueOnce(call('read_cost_attribution')).mockResolvedValueOnce(response('费用 {{E1.currentTotal}} 万元。'));
    const service = new BalanceAiService(config, fetchModel);
    const { analysisId } = service.diagnoseCost(costSnapshot);
    const server = createServer(balanceAiHandler(service));
    server.listen(0, '127.0.0.1'); await once(server, 'listening');
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('invalid port');
    const base = `http://127.0.0.1:${address.port}/api/balance-ai`;
    try {
      const health = await (await fetch(base + '/health')).json();
      expect(health).toMatchObject({ mode: 'deepseek', model: config.model });
      expect(JSON.stringify(health)).not.toContain(config.apiKey);
      const result = await (await fetch(base + '/answer', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ analysisId, question: '费用多少？' }) })).json();
      expect(result).toMatchObject({ answer: '费用 120 万元。', mode: 'deepseek' });
      const crossOrigin = await fetch(base + '/answer', { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: 'https://other.example' }, body: '{}' });
      expect(crossOrigin.status).toBe(403);
      const plain = await fetch(base + '/answer', { method: 'POST', body: '{}' });
      expect(plain.status).toBe(415);
      expect(fetchModel).toHaveBeenCalledTimes(2);
    } finally { service.close(); await new Promise<void>((resolve) => server.close(() => resolve())); }
  });

  it('成功的临时试算可在后续对话重新查询，不写入页面，失败轮次和新快照不继承', async () => {
    const source = '11月计划产量24000t，12月计划产量25000t，按销售计划试算';
    const fetch = vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(call('simulate_budget_scenario', { kind: 'production', months: [11, 12], values: [24000, 25000], source }))
      .mockResolvedValueOnce(response('全年 {{E1.yearEnd}} tce。'))
      .mockResolvedValueOnce(call('read_conversation_scenario'))
      .mockResolvedValueOnce(response('十二月 {{E1.months.1.forecast}} tce。'));
    const service = new BalanceAiService(config, fetch);
    const { analysisId, diagnosis } = service.diagnoseBudget(budgetSnapshot());
    try {
      const trial = await service.answerIntelligently(analysisId, source);
      expect(trial).toMatchObject({ trialInput: { kind: 'production', values: [24000, 25000], source } });
      expect(diagnosis.scenarios).toEqual([]);
      const answer = await service.answerIntelligently(analysisId, '刚才试算的12月用多少？');
      expect(answer.answer).toContain('7,447.56');
      const fresh = service.diagnoseBudget(budgetSnapshot());
      fetch.mockResolvedValueOnce(call('read_conversation_scenario')).mockResolvedValueOnce(call('get_analysis_scope'))
        .mockResolvedValueOnce(response('本会话还没有临时试算。', ['E1']));
      await service.answerIntelligently(fresh.analysisId, '刚才试算呢？');
      expect(String(fetch.mock.calls[5][1]?.body)).toContain('没有已成功回答');
      fetch.mockResolvedValueOnce(call('simulate_budget_scenario', { kind: 'production', months: [11, 12], values: [24000, 25000], source }))
        .mockResolvedValueOnce(new Response('unavailable', { status: 500 }));
      await expect(service.answerIntelligently(fresh.analysisId, source)).rejects.toThrow();
      fetch.mockResolvedValueOnce(call('read_conversation_scenario')).mockResolvedValueOnce(call('get_analysis_scope'))
        .mockResolvedValueOnce(response('上一轮没有完成试算回答。', ['E1']));
      await service.answerIntelligently(fresh.analysisId, '刚才试算呢？');
      expect(String(fetch.mock.calls[10][1]?.body)).toContain('没有已成功回答');
    } finally { service.close(); }
  });
});

describe('工具业务范围和确定性计算', () => {
  it('能效比较从原始月份读取数据，不依赖已有异常，限制未知对象', () => {
    const period = { year: 2026, grain: 'month' as const, month: 6 };
    const facts = buildBalanceAiFacts(period, buildFlowAnalysisDataset(period, 'level1'), buildBalanceAiObjects(2026, 'month', 6), cutoff);
    const service = new BalanceAiService();
    const { diagnosis } = service.diagnose({ period: '2026年6月', cutoff: '', facts, issues: [], attachmentIds: [] });
    const tools = buildAgentTools({ kind: 'balance', facts, issues: [], diagnosis }, '比较');
    const compare = tools.find((item) => item.name === 'compare_balance_months')!;
    const result = compare.run({ objectId: 'eu-cement-grinding-line', baseMonth: 5, month: 6 }) as { decomposition: { scale: number; intensity: number; net: number } };
    expect(result.decomposition.scale + result.decomposition.intensity).toBeCloseTo(result.decomposition.net, 8);
    expect(result.decomposition.scale).toBeCloseTo(-31.52, 2);
    const object = tools.find((item) => item.name === 'read_balance_object')!.run({ objectId: 'eu-cement-grinding-line' }) as {
      intensity?: unknown; operatingMetrics: { months: { totalEnergyTce: number; specificEnergyTcePerOutput: number }[] };
    };
    expect(object.intensity).toBeUndefined();
    expect(object.operatingMetrics.months[5].totalEnergyTce).toBeCloseTo(425.13, 2);
    expect(object.operatingMetrics.months[5].specificEnergyTcePerOutput).toBeCloseTo(0.05745, 5);
    expect(compare.run({ objectId: 'eu-cement-grinding-line', baseMonth: 5, month: 6, energy: '电力' })).toHaveProperty('decomposition.scope', '该单元全部能源的综合能耗分解，不是所筛选单一能源的分解');
    expect(() => compare.run({ objectId: 'other-company', baseMonth: 5, month: 6 })).toThrow('对象');
    expect(() => compare.run({ objectId: 'eu-cement-grinding-line', baseMonth: 5, month: 6, year: 2030 })).toThrow('范围');
    const metric = facts.objects.find((item) => item.id === 'eu-cement-grinding-line')!.intensity!;
    metric.months.find((point) => point.month === 6)!.basisVersion = '更新后的统计边界';
    expect(compare.run({ objectId: 'eu-cement-grinding-line', baseMonth: 5, month: 6 })).toHaveProperty('decomposition', null);
    service.close();
  });

  it('成本综合单价使用元，费用与贡献使用万元，分解闭合', () => {
    const diagnosis = diagnoseCost(costSnapshot);
    const tools = buildAgentTools({ kind: 'cost', snapshot: costSnapshot, diagnosis }, '电费');
    const result = tools.find((item) => item.name === 'read_cost_attribution')!.run({ energy: '电力' }) as { averageUnit: string; costUnit: string; rows: typeof diagnosis.rows };
    expect(result.averageUnit.startsWith('元/')).toBe(true);
    expect(result.costUnit).toBe('万元');
    expect(result.rows[0].currentAverage).toBeCloseTo(0.8);
    expect(result.rows[0].volumeEffect! + result.rows[0].averageEffect! + result.rows[0].unexplained!).toBeCloseTo(20);
  });

  it('预算对话试算来自明确逐月假设，不改写原方案；拒绝伪造、交换参数与错误单位', () => {
    const snapshot = budgetSnapshot();
    const diagnosis = diagnoseBudget(snapshot.current);
    const source = '11月计划产量24000t，12月计划产量25000t，按销售计划试算';
    const tools = buildAgentTools({ kind: 'budget', snapshot, diagnosis }, source);
    const simulate = tools.find((item) => item.name === 'simulate_budget_scenario')!;
    const args = { kind: 'production', months: [11, 12], values: [24000, 25000], source };
    expect(simulate.run(args)).toMatchObject({ saved: false, kind: 'production' });
    expect((simulate.run(args) as { yearEnd: number }).yearEnd).toBeCloseTo(86123.53, 2);
    expect(diagnosis.scenarios).toEqual([]);
    expect(() => simulate.run({ ...args, values: [25000, 24000] })).toThrow('对应不清楚');
    expect(() => simulate.run({ ...args, values: [999, 999] })).toThrow('明确填写');
    expect(() => simulate.run({ ...args, source: '模型编造参数' })).toThrow('不得自行补造');
    const wrongUnit = source.replaceAll('t，', 'tce，');
    const bad = buildAgentTools({ kind: 'budget', snapshot, diagnosis }, wrongUnit).find((item) => item.name === simulate.name)!;
    expect(() => bad.run({ ...args, source: wrongUnit })).toThrow('标注单位');
  });

  it('未重算情景不得返回旧结果，碳预算不能套用能源情景', () => {
    const snapshot = budgetSnapshot();
    const diagnosis = diagnoseBudget(snapshot.current);
    const tools = buildAgentTools({ kind: 'budget', snapshot, diagnosis, scenarioContext: { kind: 'production', pending: true } }, '12月呢');
    expect(() => tools.find((item) => item.name === 'read_budget_scenario')!.run({})).toThrow('未重算');
    expect(tools.find((item) => item.name === 'read_budget_scenario')!.run({ kind: 'baseline' })).toMatchObject({ kind: 'baseline', yearEnd: diagnosis.budget.forecast });
    const carbon = { current: buildBudgetInput('carbon', 2026, '全企业', null, cutoff), units: [] };
    const text = '11月节能100tce，12月节能200tce，按措施试算';
    const carbonTools = buildAgentTools({ kind: 'budget', snapshot: carbon, diagnosis: diagnoseBudget(carbon.current) }, text);
    expect(() => carbonTools.find((item) => item.name === 'simulate_budget_scenario')!.run({ kind: 'savings', months: [11, 12], values: [100, 200], source: text })).toThrow();
  });
});
