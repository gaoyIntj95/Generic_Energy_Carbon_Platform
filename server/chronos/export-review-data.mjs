import { mkdir, writeFile } from 'node:fs/promises';
import { createServer } from 'vite';

const vite = await createServer({ configFile: false, server: { middlewareMode: true, hmr: false, watch: null }, appType: 'custom' });
try {
  const { buildBudgetInput } = await vite.ssrLoadModule('/src/pages/newPrototype/budgetAiSnapshot.ts');
  const { calculateBudget } = await vite.ssrLoadModule('/src/modules/energy-efficiency/budgetAnalysis.ts');
  const { diagnoseBudget } = await vite.ssrLoadModule('/server/balance-ai/budgetDiagnosis.ts');
  const { budgetConversationInput } = await vite.ssrLoadModule('/src/modules/energy-efficiency/budgetConversation.ts');
  const year = 2026;
  const snapshot = cutoff => buildBudgetInput('energy', year, '全企业', null, new Date(Date.UTC(year, cutoff, 2)));
  const current = snapshot(11);
  const diagnosis = diagnoseBudget(current);
  const folds = [];
  for (let cutoff = 3; cutoff <= current.closedMonths; cutoff++) {
    const input = snapshot(cutoff);
    const rule = calculateBudget(input);
    if (rule.forecast !== null) folds.push({ cutoff, rule: rule.forecastMonths, annual: rule.forecast });
  }
  // Exercise the existing rule provider independently of the model service.
  const incomplete = { ...current, actual: current.actual.map((value, i) => i === 1 ? null : value) };
  if (calculateBudget(incomplete).forecast !== null || calculateBudget(current).forecast === null) {
    throw new Error('规则备用预测的准入结果与预算页不一致');
  }
  const dir = 'outputs/chronos-2-review';
  await mkdir(dir, { recursive: true });
  await writeFile(dir + '/budget-sample.json', JSON.stringify({
    source: '预算原型企业样本', input: current, folds,
    productionPlans: ['增加10%', '下降10%'].map(change =>
      budgetConversationInput(diagnosis, '试算剩余月份产量' + change, [], 'baseline')),
    referenceIntensity: diagnosis.production?.intensity,
  }, null, 2));
} finally {
  await vite.close();
}
