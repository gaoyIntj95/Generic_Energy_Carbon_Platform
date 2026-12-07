import { act, useState, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { expect, it } from 'vitest';
import { EnergyAnalysisV4 } from '../src/pages/newPrototype/EnergyAnalysisV4';
import { PageHeaderActionsProvider } from '../src/components/PageHeaderActionsContext';
it('keeps query details in a modal and preserves selection on close', async () => {
 const host=document.createElement('div');document.body.append(host);const root=createRoot(host);
 await act(async()=>root.render(<MemoryRouter><EnergyAnalysisV4 pathname="/energy-analysis/consumption-query"/></MemoryRouter>));
 const click=async(text:string)=>act(async()=>{const b=[...host.querySelectorAll('button')].find(b=>b.textContent===text)!;b.click();});
 expect(host.querySelector('table')).toBeNull();
 expect(host.textContent).toContain('能耗增加 TOP3');
 const time=(host.querySelector('input') as HTMLInputElement).value;
 await click('查看明细');expect(host.querySelector('[role="dialog"] table tbody tr')).not.toBeNull();
 await click('关闭');expect(host.querySelector('table')).toBeNull();expect((host.querySelector('input') as HTMLInputElement).value).toBe(time);
 await click('年度');expect(host.textContent).toContain('年度统计不适用');expect(host.textContent).toContain('按同比折标增量排序');
 await act(async()=>root.unmount());host.remove();
});

it('places result actions only in the filter bar and keeps the applied scope until query', async () => {
 function Shell() {
  const [actions,setActions]=useState<ReactNode>(null);
  return <PageHeaderActionsProvider setActions={setActions}><header>{actions}</header><main><EnergyAnalysisV4 pathname="/energy-analysis/consumption-query" /></main></PageHeaderActionsProvider>;
 }
 const host=document.createElement('div');document.body.append(host);const root=createRoot(host);
 try {
  await act(async()=>root.render(<MemoryRouter><Shell /></MemoryRouter>));
  expect(host.querySelectorAll('[aria-label="查询结果操作"]')).toHaveLength(1);
  expect(host.querySelector('header button')).toBeNull();
  const filter=host.querySelector('[data-prd="REQ-QUERY-FILTER"]')!;
  expect(filter.querySelector('[aria-label="查询操作"]')?.textContent).toBe('查询重置');
  const resultActions=filter.querySelector('[aria-label="查询结果操作"]')!;
  expect(resultActions.textContent).toBe('查看明细导出明细');
  const summary=host.querySelector('[data-prd="REQ-QUERY-SUMMARY"] article p')!;
  expect(summary.textContent).toMatch(/\d{4}年\d{1,2}月 · 全厂/);
  const applied=summary.textContent;
  const select=host.querySelector('select[aria-label="用能单元"]') as HTMLSelectElement;
  const next=[...select.options].find(option=>option.value!=='all')!;
  await act(async()=>{
   Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value')!.set!.call(select,next.value);
   select.dispatchEvent(new Event('change',{bubbles:true}));
  });
  expect(summary.textContent).toBe(applied);
  await act(async()=>[...host.querySelectorAll('button')].find(button=>button.textContent==='查询')!.click());
  expect(summary.textContent).toContain(next.textContent);
  await act(async()=>[...resultActions.querySelectorAll('button')].find(button=>button.textContent==='查看明细')!.click());
  expect(host.querySelector('[role="dialog"]')?.textContent).toContain(next.textContent);
 } finally {
  await act(async()=>root.unmount());host.remove();
 }
});
