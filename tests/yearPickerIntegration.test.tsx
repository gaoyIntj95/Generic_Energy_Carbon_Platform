import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AssetOperationsV2 } from '../src/pages/newPrototype/AssetOperationsV2';
import { CarbonAccountingV4 } from '../src/pages/newPrototype/CarbonAccountingV4';
import { SupplierCarbonManagement } from '../src/pages/newPrototype/SupplierCarbonManagement';
import { getBudgetTarget, resetPlatformMockStore } from '../src/mocks/platformMockStore';
import { resetDataManagementV11Store } from '../src/mocks/dataManagementV11Store';
import { resetCarbonReportMocks } from '../src/mocks/carbonReportMock';

let container: HTMLDivElement, root: Root;
async function render(element: React.ReactNode, path = '/') { await act(async () => root.render(<MemoryRouter initialEntries={[path]}>{element}</MemoryRouter>)); }
function button(text: string, scope: ParentNode = document) {
  const result = [...scope.querySelectorAll<HTMLButtonElement>('button')].find(x => x.textContent?.includes(text));
  expect(result, text).toBeTruthy(); return result!;
}
async function click(element: HTMLElement) { await act(async () => element.click()); }
async function input(field: HTMLInputElement, value: string) {
  await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, value); field.dispatchEvent(new Event('input', { bubbles: true })); });
}
async function year(label: string, value: string) {
  await click(container.querySelector<HTMLButtonElement>(`button[aria-label="选择${label}"]`)!);
  await input(document.querySelector<HTMLInputElement>('[data-year-input]')!, value); await click(button('跳转年度'));
}
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true); resetPlatformMockStore(); resetDataManagementV11Store(); resetCarbonReportMocks();
  container = document.createElement('div'); document.body.append(container); root = createRoot(container);
});
afterEach(async () => { await act(async () => root.unmount()); container.remove(); vi.unstubAllGlobals(); });

describe('year selection and business context', () => {
  it('saves a future-year budget without changing the existing annual target or inventing actual data', async () => {
    const original = getBudgetTarget('energy', 2026)?.targetValue;
    await render(<AssetOperationsV2 pathname="/asset-strategy/budget" />);
    await year('分析年份', '2035'); await click(button('查询'));
    expect(container.textContent).toContain('暂无2035年度数据'); expect(container.querySelector('[aria-label="年度预算累计趋势图"]')).toBeNull();
    await click(button('配置目标'));
    expect(container.querySelector('[aria-label="选择目标年度"]')?.textContent).toContain('2035');
    await input(container.querySelector<HTMLInputElement>('[aria-label="年度目标"]')!, '200'); await click(button('保存配置'));
    expect(getBudgetTarget('energy', 2035)?.targetValue).toBe(200); expect(getBudgetTarget('energy', 2026)?.targetValue).toBe(original);
    expect(container.textContent).toContain('暂无2035年度数据');
  });
  it('clears a report preview and disables download when the selected year has no report', async () => {
    await render(<CarbonAccountingV4 pathname="/carbon-accounting/reports" />);
    expect(container.querySelector('article')).not.toBeNull();
    await year('报告年度', '2035');
    expect(container.querySelector('article')).toBeNull(); expect(button('下载报告').disabled).toBe(true);
    await year('报告年度', '2026'); expect(container.querySelector('article')).not.toBeNull(); expect(button('下载报告').disabled).toBe(false);
  });
  it('does not substitute or create an accounting task when an arbitrary year is selected', async () => {
    await render(<CarbonAccountingV4 pathname="/carbon-accounting/inventory" />);
    await year('核算年度', '1899'); expect(container.textContent).toContain('暂无该年度核算任务'); expect(container.querySelector('tbody')).toBeNull();
    await year('核算年度', '2025'); expect(container.textContent).toContain('已确认'); expect(container.querySelector('tbody')).not.toBeNull();
  });
  it('filters supplier disclosures by the arbitrary year instead of retaining all years', async () => {
    await render(<SupplierCarbonManagement />, '/supplier-carbon/delivery');
    expect(container.querySelectorAll('tbody tr').length).toBeGreaterThan(0);
    await year('年度', '2035'); expect(container.querySelectorAll('tbody tr')).toHaveLength(0);
    await click(container.querySelector<HTMLButtonElement>('button[aria-label="选择年度"]')!); await click(button('全部年度'));
    expect(container.querySelectorAll('tbody tr').length).toBeGreaterThan(0);
  });
});
