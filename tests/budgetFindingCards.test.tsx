import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { diagnoseBudget } from '../server/balance-ai/budgetDiagnosis';
import { carbonBudgetDemoPair } from '../src/pages/newPrototype/budgetAiSnapshot';
import { UnifiedBudgetOverview } from '../src/pages/newPrototype/UnifiedBudgetOverview';
import type { BudgetInput } from '../src/modules/energy-efficiency/budgetAnalysis';
import type { AssistantOpeningState } from '../src/pages/newPrototype/AssistantOpening';

function render(inputs: BudgetInput[], opening?: AssistantOpeningState) {
  const sides = inputs.map(input => ({snapshot:{current:input,units:[]},diagnosis:diagnoseBudget(input)}));
  const judgments = sides.map(side => ({
    input:side.snapshot.current, kind:side.diagnosis.kind, diagnosis:side.diagnosis, opening, onRetry:()=>{},
  }));
  const root = document.createElement('div');
  root.innerHTML = renderToStaticMarkup(<UnifiedBudgetOverview sides={sides} judgmentSides={judgments} onRetry={()=>{}}/>);
  return root.querySelector('[aria-label="关键发现与行动建议"]')!;
}

describe('预算关键发现与对应行动', () => {
  it('同源对象使用已核对的同比指标，月度预算缺项合并且无新操作', () => {
    const pair = carbonBudgetDemoPair('normal');
    const root = render([pair.energy,pair.carbon]);
    const linked = [...root.querySelectorAll('article')].find(card=>card.textContent?.includes('原煤用能与排放同比增加'))!;
    expect(linked).toHaveTextContent('1,802.18 tce');
    expect(linked).toHaveTextContent('6,289.84 tCO₂e');
    expect(linked).toHaveTextContent('核对原煤台账和最新排产');
    expect([...root.querySelectorAll('h5')].filter(title=>title.textContent?.includes('月度预算'))).toHaveLength(1);
    expect(root.querySelectorAll('button, details, a')).toHaveLength(0);
  });

  it('发现数量由实际条件决定，清洁的全年数据无需补卡', () => {
    const {energy} = carbonBudgetDemoPair('normal');
    const input = {...energy,monthlyTargetValues:Array(12).fill(10050)};
    expect(render([input]).querySelectorAll('article')).toHaveLength(1);
    if (input.kind!=='energy') throw new Error('energy fixture required');
    const settled = {...input,closedMonths:12,actual:Array(12).fill(10050),physical:undefined};
    const root = render([settled]);
    expect(root.querySelectorAll('article')).toHaveLength(0);
    expect(root).toHaveTextContent('暂无证据充分的新增关键发现');
  });

  it('单侧受限保留排放来源缺项，不输出整体预算结余', () => {
    const {carbon} = carbonBudgetDemoPair('missing');
    const root = render([carbon]);
    expect(root).toHaveTextContent('请补齐预算范围内缺少依据的排放来源');
    expect(root).toHaveTextContent('活动量及排放因子');
    expect(root).not.toHaveTextContent('碳排放全年预计在预算内');
  });

  it('重复的已校验 AI 编制建议合并到对应发现，保留限制及指标', () => {
    const {energy} = carbonBudgetDemoPair('normal');
    const item = {
      origin:'ai' as const,title:'复核编制底稿',analysis:'请对照计划产量和实际完成情况核对预算底稿。',
      sources:[{id:'TARGET_HISTORY',label:'同范围年度目标与上年实绩'}],limitation:'尚缺经核实的预算编制底稿。',
    };
    const root = render([energy],{status:'completed',judgment:{state:'accepted',items:[item,item],limitations:[],rejected:0}});
    const cards = [...root.querySelectorAll('article')];
    const plan = cards.find(card=>card.textContent?.includes('用能年度预算余量较大'))!;
    expect(plan).toHaveTextContent(item.analysis);
    expect(plan).toHaveTextContent(item.limitation);
    expect(plan).toHaveTextContent('28.0%');
    expect(root.querySelectorAll('article')).toHaveLength(2);
  });

  it('AI 调用失败时保留确定性卡片', () => {
    const {energy,carbon} = carbonBudgetDemoPair('normal');
    const baseline = render([energy,carbon]).textContent;
    const failed = render([energy,carbon],{status:'failed',error:'测试服务不可用'});
    expect(failed.textContent).toBe(baseline);
  });
});
