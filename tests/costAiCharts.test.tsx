import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import CostAiCharts from '../src/pages/newPrototype/CostAiCharts';
import { diagnoseCost } from '../server/balance-ai/costDiagnosis';
import type { CostSnapshot } from '../src/modules/energy-efficiency/costAiContract';

const snapshot: CostSnapshot = { scope: '测试企业', period: '2026年10月', baseline: '2026年9月', currentStatus: 'closed', allocationGaps: [],
  rows: [
    { name: '电力', unit: 'kWh', current: { cost: 130, quantity: 1300 }, previous: { cost: 100, quantity: 1000 } },
    { name: '原煤', unit: 't', current: { cost: 110, quantity: 110 }, previous: { cost: 100, quantity: 100 } },
    { name: '蒸汽', unit: 't', current: { cost: 10, quantity: 10 }, previous: { cost: 30, quantity: 30 } },
  ] };
let root: Root; let container: HTMLDivElement;
const button = (name: string) => [...container.querySelectorAll<HTMLButtonElement>('button')].find((item) => item.textContent === name)!;
const figure = () => container.querySelector('figure')!;
const breakdownReadings = () => figure().querySelector('[role="img"]')?.getAttribute('aria-label');
const click = async (element: Element) => act(async () => element.dispatchEvent(new MouseEvent('click', { bubbles: true })));
beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement('div'); document.body.append(container); root = createRoot(container);
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(400);
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(220);
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ measureText: (text: string) => ({ width: text.length * 8 }) } as CanvasRenderingContext2D);
});
afterEach(async () => { await act(async () => root.unmount()); container.remove(); vi.restoreAllMocks(); });

describe('成本分解与贡献图联动', () => {
  it('默认综合分解，能源按钮、扇区和图例同步，贡献分母不随筛选改变', async () => {
    await act(async () => root.render(<CostAiCharts diagnosis={diagnoseCost(snapshot)} />));
    expect(button('综合成本')).toHaveAttribute('aria-pressed', 'true');
    expect(breakdownReadings()).toContain('费用净变化 +20.00 万元');
    expect(figure().querySelector('details')).toBeNull();
    expect(figure()).toHaveTextContent('计费原因需结合账单核实');
    const donut = container.querySelector('[aria-label="主要增支贡献环形图"]')!;
    expect(donut.querySelectorAll('[role="button"]')).toHaveLength(2);
    expect(donut.querySelector('[aria-label^="电力增支"]')).toHaveAttribute('aria-label', '电力增支 30.00 万元，占 75.0%');
    expect(container.textContent).toContain('减支合计 20.00 万元，整体净变化 +20.00 万元');
    await click(button('电力'));
    expect(figure().textContent).toContain('电力成本变化分解');
    expect(breakdownReadings()).toContain('费用净变化 +30.00 万元');
    expect(container.querySelector('[aria-label="电力分析结论"]')?.textContent).toContain('缺少同口径生产参照');
    await click(donut.querySelector('[aria-label^="原煤增支"]')!);
    expect(button('原煤')).toHaveAttribute('aria-pressed', 'true');
    expect(breakdownReadings()).toContain('费用净变化 +10.00 万元');
    expect(donut.querySelector('[aria-label^="电力增支"]')).toHaveAttribute('opacity', '0.35');
    expect(donut.querySelector('[aria-label^="原煤增支"]')).toHaveAttribute('aria-pressed', 'true');
    await click(container.querySelector('[aria-label="切换到电力成本分析"]')!);
    expect(button('电力')).toHaveAttribute('aria-pressed', 'true');
    await act(async () => donut.querySelector('[aria-label^="原煤增支"]')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })));
    expect(button('原煤')).toHaveAttribute('aria-pressed', 'true');
    await click(button('综合成本'));
    expect(breakdownReadings()).toContain('费用净变化 +20.00 万元');
    expect(donut.querySelector('[aria-label^="电力增支"]')).toHaveAttribute('aria-label', '电力增支 30.00 万元，占 75.0%');
  });

  it('减支、零值、缺失和单能源完整圆环均有可读结果', async () => {
    const render = async (rows: CostSnapshot['rows']) => act(async () => root.render(<CostAiCharts key={JSON.stringify(rows)} diagnosis={diagnoseCost({ ...snapshot, rows })} />));
    await render([snapshot.rows[2]]);
    expect(container.textContent).toContain('当前没有正向增支项');
    expect(breakdownReadings()).toContain('费用净变化 -20.00 万元');
    await render([{ ...snapshot.rows[0], current: { cost: 0, quantity: 0 }, previous: { cost: 0, quantity: 0 } }]);
    expect(breakdownReadings()).toContain('费用净变化 0.00 万元');
    expect(figure().querySelector('svg')).not.toBeNull();
    await render([{ ...snapshot.rows[0], current: { cost: 1, quantity: 0 }, previous: { cost: 3, quantity: 10 } }]);
    expect(breakdownReadings()).toContain('用量变化影响 -3.00 万元');
    expect(breakdownReadings()).toContain('未解释金额 +1.00 万元');
    expect(breakdownReadings()).toContain('费用净变化 -2.00 万元');
    await render([{ ...snapshot.rows[0], current: { cost: 130, quantity: null } }, { ...snapshot.rows[1], previous: null }]);
    expect(container.textContent).toContain('仅展示可比品种');
    expect(breakdownReadings()).toContain('未解释金额 +30.00 万元');
    await click(button('原煤'));
    expect(figure().textContent).toContain('缺少可比基期费用');
    await render([snapshot.rows[0]]);
    expect(container.querySelector('[aria-label="主要增支贡献环形图"] [role="button"]')).toHaveAttribute('aria-label', '电力增支 30.00 万元，占 100.0%');
    const withProduction = diagnoseCost({
      ...snapshot,
      rows: [snapshot.rows[0]],
      production: { current: 120, previous: 100, unit: 't', sourceIds: ['production'] },
      reportEvidence: { production: { comparable: true, basis: '两期同产品同单位' } },
    });
    await act(async () => root.render(<CostAiCharts diagnosis={withProduction} />));
    expect(figure().querySelector('details')).toBeNull();
    expect(figure()).toHaveTextContent('计费原因需结合账单核实');
  });
});
