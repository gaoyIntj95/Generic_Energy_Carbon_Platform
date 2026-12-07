/* global console, fetch, process, Response */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { BalanceAiService } from '../server/balance-ai/service.ts';
import { readDeepSeekConfig } from '../server/balance-ai/deepseek.ts';
import { budgetInsightContext, validateBudgetInsight } from '../server/balance-ai/budgetInsights.ts';
import { adoptBudgetCheck, parseBudgetSelections } from '../server/balance-ai/budgetProfessional.ts';
import { budgetQuestionPrefix } from '../src/modules/energy-efficiency/budgetReview.ts';

const stage32 = 'outputs/budget-stage32';
const args = process.argv.slice(2);
if (args.length > 1 || (args.length && !['--offline', '--replay', '--adaptation', '--final'].includes(args[0]))) throw new Error('仅支持首批、离线复核、回放和两个适配场景。');
const offline = args[0] === '--offline';
const finalReview = args[0] === '--final';
const directory = finalReview ? 'outputs/budget-final' : stage32;
const replay = finalReview || args[0] === '--replay';
const adaptation = args[0] === '--adaptation';
mkdirSync(directory, { recursive: true });
const read = path => JSON.parse(readFileSync(path, 'utf8'));
const prior = scene => read('outputs/budget-stage31/live/' + scene + '-1.json');
const questions = {
  B02: '年度目标能否达成？',
  B03: '同期预算偏差集中在哪些月份？',
  B05: '当前还缺哪些预算判断依据？',
  B07: '当前还缺哪些预算判断依据？',
};

async function makeSnapshot(scene, archive) {
  if (scene !== 'B07') return archive.snapshot;
  const { createServer } = await import('vite');
  const vite = await createServer({ configFile: false, server: { middlewareMode: true, watch: null, hmr: false } });
  try {
    const { buildBudgetInput } = await vite.ssrLoadModule('/src/pages/newPrototype/budgetAiSnapshot.ts');
    const current = buildBudgetInput('carbon', 2026, '全企业', null, new Date('2026-11-25T12:00:00+08:00'), true);
    const { activitySources, ...oldMonthly } = current.monthly;
    if (!activitySources?.length || !isDeepStrictEqual(JSON.parse(JSON.stringify({ ...current, monthly: oldMonthly })), archive.snapshot.current)) {
      throw new Error('碳源证据与历史页面快照不可比。');
    }
    return { current, units: archive.snapshot.units };
  } finally { await vite.close(); }
}

async function run(scene, config) {
  const liveFile = join(directory, scene + '.json');
  const file = replay ? join(directory, scene + '-replay.json') : liveFile;
  if (!replay && !offline && existsSync(file) && read(file).report !== undefined) return;
  const archive = prior(scene);
  const archiveFile = join(stage32, scene + '.json');
  const captured = replay || (offline && existsSync(archiveFile)) ? read(archiveFile) : null;
  const snapshot = captured?.snapshot ?? await makeSnapshot(scene, archive);
  const calls = [], reportReview = [];
  let saved = [];
  let step;
  const service = new BalanceAiService(config, async (url, init) => {
    const record = { step, request: JSON.parse(init.body), startedAt: new Date().toISOString() };
    calls.push(record);
    try {
      const raw = saved.shift();
      if (replay && !raw?.choices) throw new Error('没有可回放的后续真实响应。');
      const response = replay ? Response.json(raw) : await fetch(url, init);
      const body = await response.clone().json().catch(() => ({}));
      Object.assign(record, { status: response.status, model: body.model, choices: body.choices, usage: body.usage });
      return response;
    } catch (error) {
      record.error = error.cause?.code ?? error.name;
      throw error;
    }
  });
  try {
    const { analysisId } = service.diagnoseBudget(snapshot);
    for (const scenario of archive.final.diagnosis.scenarios) {
      service.simulateBudget(analysisId, scenario.kind, scenario.months.map(month => month.input), scenario.source);
    }
    const final = service.readBudgetVersion(analysisId);
    const context = archive.context;
    const data = budgetInsightContext(final.diagnosis, context);
    const question = questions[scene];
    const result = { scene, snapshot, final, context, question, calls, reportReview, mode: replay ? 'archive-replay' : offline ? 'audit' : 'live',
      A: data.baseNarrative, B: archive.report, BSource: 'outputs/budget-stage31/live/' + scene + '-1.json' };
    if (offline) {
      const chapter = scene === 'B02' ? 'control' : scene === 'B07' ? 'strategy' : 'execution';
      const task = data.tasks[chapter];
      const legacy = scene === 'B02' ? 'live/B02-1.json' : scene === 'B07' ? 'targeted/B07-1.json' : 'live/' + scene + (scene === 'B05' ? '-2' : '-1') + '.json';
      const raw = read('outputs/budget-stage3/' + legacy);
      const old = (raw.report.forecast ?? raw.report.control ?? [raw.followup.answer ?? raw.opening.answer])[0];
      try {
        validateBudgetInsight(old, task, data, final.diagnosis, context);
        throw new Error('未拒绝旧报告自由段落');
      } catch (error) {
        if (error.message === '未拒绝旧报告自由段落') throw error;
        result.stage3 = { source: legacy, text: old, rejection: error.message };
      }
      const legacyReply = archive.calls.find(call => call.step === 'opening').choices[0].message.content;
      const legacyChoices = data.professional.candidates[data.professional.focus];
      const adopted = adoptBudgetCheck(parseBudgetSelections(legacyReply).check, legacyChoices);
      result.stage31 = { response: legacyReply, recognized: adopted?.id };
      result.facts = data.facts;
      writeFileSync(join(directory, scene + '-offline.json'), JSON.stringify(result, null, 2));
      console.log(scene, '离线核对完成');
      return;
    }
    for (const [name, invoke] of [
      ['opening', () => service.opening(analysisId, undefined, context)],
      ['followup', () => service.answerIntelligently(analysisId, budgetQuestionPrefix(final.diagnosis) + question, [], [], context)],
      ['report', () => service.budgetReport(analysisId, context.kind, final.diagnosis.scenarios.map(row => row.kind), event => reportReview.push(event))],
    ]) {
      step = name;
      saved = captured?.calls.filter(call => call.step === name) ?? [];
      try { result[name] = await invoke(); }
      catch (error) {
        result[name] = name === 'report' ? {} : { error: error.message, fallback: service.answer(analysisId, question, [], [], context).answer };
      }
      writeFileSync(file, JSON.stringify(result, null, 2));
    }
    if (finalReview) {
      if (scene === 'B07' && (calls.length || result.opening.mode !== 'local' || result.followup.mode !== 'local' || Object.keys(result.report).length)) {
        throw new Error('碳预算首版应完全使用程序分析。');
      }
      if (scene === 'B02' && (!result.report.control?.length || result.followup.mode !== 'local')) throw new Error('能源归档结果与首版预期不符。');
    }
    console.log(scene, calls.length, result.opening.mode, result.followup.mode, Object.keys(result.report).join(','));
  } finally { service.close(); }
}

const config = offline ? null : replay ? { apiKey: 'offline', model: 'archive' } : readDeepSeekConfig();
if (!offline && !config) throw new Error('缺少既有真实模型配置。');
if (adaptation) {
  const reviewPath = join(directory, 'quality-review.json');
  const review = existsSync(reviewPath) ? read(reviewPath) : {};
  if (!['B02', 'B07'].every(scene => review[scene]?.factSafety && review[scene]?.professionalValue)) {
    throw new Error('首批两轮须同时满足事实安全及专业价值。');
  }
}
const scenes = offline ? ['B02', 'B03', 'B05', 'B07'] : adaptation ? ['B03', 'B05'] : ['B02', 'B07'];
for (const scene of scenes) await run(scene, config);
