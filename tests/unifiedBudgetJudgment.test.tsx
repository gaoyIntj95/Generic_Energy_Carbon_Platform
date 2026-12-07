import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { diagnoseBudget } from '../server/balance-ai/budgetDiagnosis';
import { assistantBudgetPair, carbonBudgetDemoPair } from '../src/pages/newPrototype/budgetAiSnapshot';
import { summarizeUnifiedBudget } from '../src/pages/newPrototype/UnifiedBudgetJudgment';
import { UnifiedBudgetOverview } from '../src/pages/newPrototype/UnifiedBudgetOverview';
import { BudgetDiagnosisReport } from '../src/pages/newPrototype/BudgetDiagnosisReport';
import { BudgetAssistantResult } from '../src/pages/newPrototype/BudgetAssistantResult';
import type { BudgetDiagnosis } from '../src/modules/energy-efficiency/budgetAnalysis';

function sample(demo?: 'normal' | 'over' | 'missing') {
  const { energy, carbon } = demo ? carbonBudgetDemoPair(demo) : assistantBudgetPair(2026, new Date('2026-12-04T12:00:00+08:00'));
  if (energy.kind !== 'energy' || carbon.kind !== 'carbon') throw new Error('Invalid test pair');
  return { energy, carbon };
}

function render(pair: ReturnType<typeof sample>, energyDiagnosis?: BudgetDiagnosis) {
  return summarizeUnifiedBudget(Object.values(pair).map(input =>
    ({kind:input.kind,input,diagnosis:input.kind === 'energy' && energyDiagnosis ? energyDiagnosis : diagnoseBudget(input), onRetry:()=>{}})));
}

describe('能碳综合研判引用同源证据', () => {
  it('未试算仅展示参数，保留多月期间选择', () => {
    for (const [date, month] of [
      ['2026-07-04T12:00:00+08:00', '9'],
      ['2026-12-04T12:00:00+08:00', '12'],
    ]) {
      const { energy, carbon } = assistantBudgetPair(2026, new Date(date));
      const diagnosis = diagnoseBudget(energy);
      const companion = diagnoseBudget(carbon);
      const shell = document.createElement('div');
      shell.innerHTML = renderToStaticMarkup(<BudgetAssistantResult unified diagnosis={diagnosis} companion={companion}
        analysisId="budget" units={[]} configured={false} locked={false} onRetry={() => {}} onQuestion={() => {}}
        onScenarios={() => {}} onWorkspace={() => {}}
        workspace={{ busy: false, selected: 'baseline', editing: 'production', scenarioExpanded: true, openEditor: true,
          drafts: { production: { period: month } }, dirty: {} }} />);
      expect(shell.querySelector('[aria-label="能碳基准预测"]')).toBeNull();
      expect(shell.querySelector('[aria-label="能碳试算结果"]')).toBeNull();
      expect(shell.querySelector('form')).not.toHaveTextContent('用能优先使用 Chronos-2');
      const selector = shell.querySelector<HTMLSelectElement>('[aria-label="选择分析月份"]');
      expect(selector?.value).toBe(month === '9' ? '9' : undefined);
    }
  });

  it('说明本地规则结果的来源，不把规则结果标成 AI 输出', () => {
    const sides = Object.values(sample('normal')).map(input => ({
      kind: input.kind, input, diagnosis: diagnoseBudget(input), modelConfigured: false, onRetry: () => {},
    }));
    const shell = document.createElement('div');
    shell.innerHTML = renderToStaticMarkup(<UnifiedBudgetOverview judgmentSides={sides} sides={sides.map(side=>({
      diagnosis:side.diagnosis,snapshot:{current:side.input,units:[]},
    }))} onRetry={()=>{}} />);
    expect(shell.querySelector('[aria-label="年度能碳预算综合研判"]')).toHaveTextContent('能碳预计均在预算内');
    expect(shell.textContent).toContain('核对原煤台账');
    expect(shell.querySelector('[aria-label="碳排放 AI 研判"]')).toBeNull();
  });

  it('碳摘要保留估算和单处提示，来源清单在完整报告展示', () => {
    const pair = sample();
    const sides = Object.values(pair).map(input => ({snapshot:{current:input,units:[]},diagnosis:diagnoseBudget(input)}));
    const shell = document.createElement('div');
    shell.innerHTML = renderToStaticMarkup(<UnifiedBudgetOverview sides={sides} onRetry={()=>{}} />);
    const card = shell.querySelector('[aria-label="碳排放预算卡"]')!;
    expect(card.textContent).toContain('核对预算范围');
    expect(card.textContent).not.toContain('参考比例');
    expect(card.querySelector('[role="img"]')).toBeNull();
    expect(card.querySelector('details')).toBeNull();
    shell.innerHTML = renderToStaticMarkup(<BudgetDiagnosisReport diagnosis={sides[1].diagnosis} title="碳排放预算分析"
      organization="全企业" generatedAt="2026-12-04T12:00:00+08:00" />);
    expect(shell.textContent).toContain('纳入预测的排放来源为原煤');
    expect(shell.textContent).toContain('分品种实物量同比规则预测');
  });
  it('正常预算只给一条综合研判，说明应跟踪哪侧余量及共同核查对象', () => {
    const shell = render(sample('normal'));
    expect(shell.title).toBe('能碳预计均在预算内');
    expect(Object.values(shell).join(' ')).toContain('28,557.19 tCO₂e');
    expect(Object.values(shell).join(' ')).toContain('核对原煤台账和最新排产');
    expect(Object.values(shell).join(' ')).toContain('再复算两项预算差额');
  });

  it('预计超预算时给出超额和管控动作', () => {
    const shell = render(sample('over'));
    expect(Object.values(shell).join(' ')).toContain('预计超预算 21,442.81 tCO₂e');
    expect(Object.values(shell).join(' ')).toContain('按最新排产复核剩余月份需求');
    expect(Object.values(shell).join(' ')).toContain('若需求仍高于剩余可用预算');
  });

  it('范围未确认或缺少来源时保留估算与处理动作', () => {
    const unknown = render(sample());
    expect(Object.values(unknown).join(' ')).toContain('先核对碳预算范围');
    expect(Object.values(unknown).join(' ')).toContain('调整目标');
    const missing = render(sample('missing'));
    expect(Object.values(missing).join(' ')).toContain('全年估算为');
    expect(Object.values(missing).join(' ')).toContain('柴油');
    expect(Object.values(missing).join(' ')).not.toContain('预计超预算');
  });

  it('组织或逐月活动量错配时不据此关联能碳变化', () => {
    const other = sample('normal');
    other.carbon.scopeId = 'different';
    expect(render(other).title).toContain('先对齐能碳分析范围');
    const shifted = sample('normal');
    for (const source of shifted.carbon.monthly?.activitySources ?? []) {
      if (!source.activity) continue;
      source.activity.actual[0] = (source.activity.actual[0] ?? 0) + 1 / source.activity.rate;
    }
    const shell = render(shifted);
    expect(Object.values(shell).join(' ')).not.toContain('折标用能及同因子估算排放分别同比增加');
    expect(Object.values(shell).join(' ')).toContain('先以最新排产复算两项预算差额');
  });
});
