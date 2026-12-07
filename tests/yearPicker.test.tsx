import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { YearInput } from '../src/pages/newPrototype/YearInput';

let container: HTMLDivElement, root: Root;
const onChange = vi.fn();
function Field({ all = false }: { all?: boolean }) {
  const [year, setYear] = useState('2026');
  return <form><YearInput aria-label="年度" name="year" value={year} allowAll={all} onChange={(value) => { setYear(value); onChange(value); }} /><button type="submit">保存</button></form>;
}
function button(label: string) {
  const result = [...document.querySelectorAll<HTMLButtonElement>('button')].find((x) => x.getAttribute('aria-label') === label || x.textContent === label);
  expect(result, label).toBeTruthy(); return result!;
}
async function click(label: string) { await act(async () => button(label).click()); }
async function input(value: string) {
  const field = document.querySelector<HTMLInputElement>('[data-year-input]')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, value);
    field.dispatchEvent(new Event('input', { bubbles: true }));
  });
}
async function key(element: Element, value: string) { await act(async () => element.dispatchEvent(new KeyboardEvent('keydown', { key: value, bubbles: true }))); }
beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true); onChange.mockClear();
  container = document.createElement('div'); document.body.append(container); root = createRoot(container);
  await act(async () => root.render(<Field />));
});
afterEach(async () => { await act(async () => root.unmount()); container.remove(); vi.unstubAllGlobals(); });

describe('unified year picker', () => {
  it('matches the approved twelve-year grid and supports paging without applying a year', async () => {
    await click('选择年度');
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain('2017—2028');
    expect(document.querySelectorAll('[data-year]')).toHaveLength(12);
    expect(document.activeElement?.textContent).toBe('2026');
    await click('下一组年份'); expect(document.querySelector('[role="dialog"]')?.textContent).toContain('2029—2040');
    await click('上一组年份'); expect(document.querySelector('[role="dialog"]')?.textContent).toContain('2017—2028');
    expect(onChange).not.toHaveBeenCalled();
    await click('2025'); expect(new FormData(container.querySelector('form')!).get('year')).toBe('2025');
  });
  it.each(['1', '1899', '2035', '10000'])('accepts positive year %s without a business range', async (year) => {
    await click('选择年度'); await input(year); await key(document.querySelector('[data-year-input]')!, 'Enter');
    expect(onChange).toHaveBeenLastCalledWith(year);
    expect(button('选择年度').textContent).toContain(year);
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(new FormData(container.querySelector('form')!).get('year')).toBe(year);
  });
  it.each(['', '0', '-1', '2.5', '2e3', '20abc'])('rejects invalid year %s and preserves the selection', async (year) => {
    await click('选择年度'); await input(year); await click('跳转年度');
    expect(onChange).not.toHaveBeenCalled();
    expect(button('选择年度').textContent).toContain('2026');
    expect(document.querySelector('[role="alert"]')?.textContent).toContain('当前年度未改变');
    expect(document.activeElement).toBe(document.querySelector('[data-year-input]'));
  });
  it('cancels draft changes with Escape and returns focus to the trigger', async () => {
    await click('选择年度'); await input('2035'); await key(document.querySelector('[data-year-input]')!, 'Escape');
    expect(document.querySelector('[role="dialog"]')).toBeNull(); expect(onChange).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(button('选择年度'));
  });
  it('supports keyboard grid navigation across groups and stops before year one', async () => {
    await click('选择年度'); await key(document.activeElement!, 'ArrowRight');
    expect(document.activeElement?.textContent).toBe('2027');
    await key(document.activeElement!, 'ArrowDown'); expect(document.activeElement?.textContent).toBe('2030');
    await input('1'); await click('跳转年度'); await click('选择年度');
    expect(button('上一组年份').disabled).toBe(true);
    await key(document.activeElement!, 'ArrowLeft'); expect(document.activeElement?.textContent).toBe('1');
  });
  it('retains optional all-years selection', async () => {
    await act(async () => root.render(<Field all />)); await click('选择年度'); await click('全部年度');
    expect(onChange).toHaveBeenLastCalledWith(''); expect(button('选择年度').textContent).toBe('全部年度');
  });
  it('keeps inherited years read only', async () => {
    await act(async () => root.render(<YearInput value="1899" readOnly />));
    expect(button('选择年度').disabled).toBe(true); await click('选择年度'); expect(document.querySelector('[role="dialog"]')).toBeNull();
  });
  it('preserves required form validation and focuses the picker on invalid submission', async () => {
    await act(async () => root.render(<form><YearInput name="year" required /></form>));
    let valid = true; await act(async () => { valid = container.querySelector('form')!.checkValidity(); });
    expect(valid).toBe(false); expect(document.querySelector('[role="dialog"]')).not.toBeNull();
    await input('2035'); await click('跳转年度'); expect(container.querySelector('form')!.checkValidity()).toBe(true);
  });
  it('dismisses an outside click without applying a draft', async () => {
    await click('选择年度'); await input('2035');
    await act(async () => document.body.dispatchEvent(new Event('pointerdown', { bubbles: true })));
    expect(document.querySelector('[role="dialog"]')).toBeNull(); expect(onChange).not.toHaveBeenCalled();
  });
});
