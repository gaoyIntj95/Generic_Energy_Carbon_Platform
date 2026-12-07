import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { calculateBudget, type BudgetInput } from '../src/modules/energy-efficiency/budgetAnalysis';
import { EnergyBudgetProgress } from '../src/pages/newPrototype/EnergyBudgetOverview';

const energy = {
  kind: 'energy', scope: '全企业', year: 2026, closedMonths: 6,
  target: { value: 1200, version: 1 }, actual: Array(12).fill(80), previous: Array(12).fill(100),
  comparable: true, excluded: [], energySeries: [], previousEnergySeries: [],
} satisfies BudgetInput;

function renderProgress(input: BudgetInput) {
  const host = document.createElement('div');
  host.innerHTML = renderToStaticMarkup(<EnergyBudgetProgress metrics={calculateBudget(input)} />);
  return host;
}

describe('预算执行进度卡片', () => {
  it('图例展示按年度预算计算的占比，环图 Tooltip 保留实物量和单位', () => {
    const host = renderProgress(energy);
    expect(host.querySelector('section')).toHaveTextContent('预计全年预算余量较大');
    expect([...host.querySelectorAll('dd')].map(node => node.textContent)).toEqual(['40.0%', '40.0%', '20.0%']);
    expect(host.querySelector('dl')).not.toHaveTextContent('tce');
    expect(host.querySelector('circle[data-color="forecast"] title')).toHaveTextContent('剩余月份预测 480 tce');
    expect(host.querySelector('button')?.getAttribute('popovertarget')).toBe(host.querySelector('[popover]')?.id);
  });

  it('保留预警、超额、缺少目标及预测不可用的展示', () => {
    const near = renderProgress({ ...energy, target: { value: 1000, version: 1 } });
    expect(near.querySelector('[data-tone="warning"] > div > strong')).toHaveTextContent('预计接近预算');
    const over = renderProgress({ ...energy, target: { value: 900, version: 1 } });
    expect(over).toHaveTextContent('预计超预算');
    expect([...over.querySelectorAll('dd')].at(-1)).toHaveTextContent('0.0%');
    expect(over.querySelector('circle[data-color="balance"]')).toBeNull();
    const noForecast = renderProgress({ ...energy, comparable: false });
    expect(noForecast.querySelector('dl')).not.toHaveTextContent('剩余月份预测');
    expect(noForecast).toHaveTextContent('年度目标已用比例');
    const noTarget = renderProgress({ ...energy, target: null });
    expect(noTarget.querySelector('dl')).toBeNull();
    expect(noTarget).toHaveTextContent('未配置目标');
  });

  it('碳排放月度估算复用环图并保留范围提示', () => {
    const host = renderProgress({
      kind: 'carbon', scope: energy.scope, year: energy.year, closedMonths: energy.closedMonths,
      target: { value: 900, version: 1 }, annual: null, unavailable: '',
      monthly: { actual: energy.actual, previous: energy.previous, source: '能源活动', historySource: '同口径历史', coverage: 'energy-related', omissions: [] },
    });
    expect(host).toHaveTextContent('估算高于预算');
    expect(host).toHaveTextContent('请核对排放源与年度预算边界');
    expect(host.querySelector('circle[data-color="actual"] title')).toHaveTextContent('480 tCO₂e');
    expect([...host.querySelectorAll('dd')].at(-1)).toHaveTextContent('0.0%');
  });
});
