import { describe, expect, it } from 'vitest';
import { budgetCollaborationLimit, budgetQuestionKinds, combinedBudgetFindings, carbonScenarioLimitation } from '../src/modules/energy-efficiency/unifiedBudget';
import { diagnoseBudget } from '../server/balance-ai/budgetDiagnosis';
import { buildBudgetInput } from '../src/pages/newPrototype/budgetAiSnapshot';

const now = new Date('2026-12-04T12:00:00+08:00');
const sides = (['energy', 'carbon'] as const).map(kind => {
  const current = buildBudgetInput(kind, 2026, '全企业', null, now);
  return { snapshot: { current, units: [] }, diagnosis: diagnoseBudget(current) };
});

describe('unified budget presentation without merging calculation boundaries', () => {
  it.each([
    ['用能预算余量', ['energy']], ['碳排放预算差额', ['carbon']],
    ['能碳综合情况', ['energy', 'carbon']], ['电力排放因子', ['carbon']],
    ['节能措施对排放有什么影响', ['energy', 'carbon']], ['预算可靠吗', ['energy', 'carbon']],
  ])('routes %s to the evidence scopes', (question, expected) => {
    expect(budgetQuestionKinds(question as string)).toEqual(expected);
  });
  it('only merges missing monthly targets with identical conditions and retains both identities', () => {
    const risks = combinedBudgetFindings(sides).risks;
    const shared = risks.find(item => item.title === '能碳月度预算尚未配置')!;
    expect(shared.refs.map(ref => ref.kind)).toEqual(['energy', 'carbon']);
    expect(new Set(shared.refs.map(ref => ref.id)).size).toBe(2);
    const changed = structuredClone(sides);
    changed[1].diagnosis.budget.monthlyTargetState = 'configured';
    expect(combinedBudgetFindings(changed).risks.some(item => item.refs.length === 2)).toBe(false);
  });
  it('retains explicit comparability limits instead of inferring a common budget surplus', () => {
    expect(budgetCollaborationLimit(sides.map(side => side.diagnosis))).toContain('不判断整体预算是否充足');
    expect(budgetCollaborationLimit([sides[0].diagnosis])).toContain('一侧分析暂不可用');
    expect(budgetCollaborationLimit([sides[0].diagnosis, { ...sides[1].diagnosis, year: 2025 }])).toContain('期间或组织范围不一致');
  });
  it('does not imply that total energy savings yield proportionate carbon reductions', () => {
    expect(carbonScenarioLimitation('savings')).toContain('不按综合能耗比例');
    expect(carbonScenarioLimitation('production')).toContain('已确认');
  });
});
