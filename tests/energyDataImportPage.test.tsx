import { act, useState, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { createMemoryRouter, Link, RouterProvider } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EnergyDataImportPage } from '../src/pages/newPrototype/EnergyDataImportPage';
import { PageHeaderActionsProvider } from '../src/components/PageHeaderActionsContext';
import { energyImportApi, ImportApiError, type ImportBatch, type ImportItem } from '../src/modules/data-management/energyImport';
import { buildImportReport, withCheckScope } from '../server/energy-import/report';

vi.mock('../src/modules/data-management/energyImport', async (original) => {
  const actual = await original<typeof import('../src/modules/data-management/energyImport')>();
  return { ...actual, energyImportApi: { upload: vi.fn(), preview: vi.fn(), review: vi.fn(), commit: vi.fn(), saved: vi.fn() } };
});
let container: HTMLDivElement; let root: Root; let router: ReturnType<typeof createMemoryRouter>;
function HeaderHarness() {
  const [actions, setActions] = useState<ReactNode>(null);
  return <PageHeaderActionsProvider setActions={setActions}><header data-testid="page-header">{actions}</header><EnergyDataImportPage /></PageHeaderActionsProvider>;
}
function button(label: string, scope: ParentNode = container) {
  const found = [...scope.querySelectorAll<HTMLButtonElement>('button')].find((x) => x.textContent === label);
  if (!found) throw new Error('未找到按钮：' + label); return found;
}
function categoryButton(name: string) { return [...container.querySelectorAll<HTMLButtonElement>('[aria-label="数据类型"] button')].find(button => button.textContent?.startsWith(name))!; }
async function click(element: HTMLElement) { await act(async () => element.click()); }
async function openProblems() {
  const panel=container.querySelector<HTMLDetailsElement>('details:has(> summary)')!;
  expect(panel.querySelector('summary')?.textContent).toMatch(/有 \d+ 项需要处理/);
  if (!panel.open) await click(panel.querySelector('summary')!);expect(panel.open).toBe(true);
}
async function change(input: HTMLInputElement | HTMLSelectElement, value: string) {
  await act(async () => { const prototype = input instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype; Object.getOwnPropertyDescriptor(prototype, 'value')!.set!.call(input, value); input.dispatchEvent(new Event('input', { bubbles: true })); input.dispatchEvent(new Event('change', { bubbles: true })); });
}
function fixture(): ImportBatch {
  const items: ImportItem[] = [
    { id: 'energy', key: 'energy-key', kind: 'energy', category: '能源品种', source: '能源品种 · 第8行', object: '电力', detail: '计量单位：kWh', quantity: '—', action: 'add', status: 'ready', fields: [['名称','电力']], attributes: {名称:'电力'}, refs: [], errors: [] },
    { id: 'consumption', key: 'consumption-key', kind: 'consumption', category: '能源消费', source: '能源消费 · 第6行', object: '企业 / 电力', detail: '企业外部购入', quantity: '2个月 · 合计100 kWh', action: 'add', status: 'ready', fields: [], attributes: {}, refs: [{ label: '能源品种：电力', key: 'energy-key' }], errors: [], data: { unit: 'kWh', months: [100,0,...Array(10).fill(null)] } },
  ];
  return { id: 'batch-1', fileName: '真实收资.xlsx', year: 2026, revision: 1, company: '本地验证企业', state: 'preview', items, original: structuredClone(items), decisions: { excluded: [], resolutions: {} }, requirements: [], counts: { add:2,update:0,skipped:0,pending:0,blocked:0,verify:0 }, canCommit:true,createdAt:'2026-11-13T00:00:00Z' };
}
async function chooseFile(name='真实收资.xlsx') {
  const file=new File(['actual bytes'],name); const input=container.querySelector<HTMLInputElement>('[aria-label="选择Excel文件"]')!;
  Object.defineProperty(input,'files',{configurable:true,value:[file]}); await act(async()=>input.dispatchEvent(new Event('change',{bubbles:true}))); return file;
}
async function preview(batch=fixture()) { vi.mocked(energyImportApi.upload).mockResolvedValueOnce(batch); await chooseFile(); }
beforeEach(async()=>{
  vi.resetAllMocks();vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT',true);container=document.createElement('div');document.body.append(container);root=createRoot(container);
  router=createMemoryRouter([{path:'/',element:<EnergyDataImportPage/>}]);await act(async()=>root.render(<RouterProvider router={router}/>));
});
afterEach(async()=>{await act(async()=>root.unmount());router.dispose();container.remove();vi.unstubAllGlobals();});

describe('energy import connected UI',()=>{
  it('shows saved master fields by category and reveals multi-file sources only on request',async()=>{
    const base={year:2026,batchId:'old-batch',savedAt:'2026-11-01T00:00:00Z',actor:'本机验证用户'};
    const energy={...fixture().items[0],...base,fileName:'能源档案.xlsx'};
    const unit={...energy,id:'unit',key:'unit',kind:'unit',category:'用能单元' as const,fileName:'单元档案.xlsx',object:'办公楼',attributes:{名称:'办公楼',层级:'一级用能单元',类别:'非生产类用能单元',类型:'建筑/区域'}};
    vi.mocked(energyImportApi.saved).mockResolvedValue({items:[energy,unit]});
    const trigger=button('查看2026年已导入数据');trigger.focus();await click(trigger);
    let dialog=container.querySelector('[role=dialog]')!;
    expect(dialog.querySelectorAll('[aria-label="已导入数据类型"] button')).toHaveLength(8);
    expect(dialog.textContent).not.toMatch(/查看保存详情|能源档案.xlsx|单元档案.xlsx/);
    await click(button('用能单元1',dialog));
    expect([...dialog.querySelectorAll('thead th')].map(cell=>cell.textContent)).toEqual(['单元名称','层级','用能类别','单元类型']);
    expect(dialog.querySelector('tbody tr')?.textContent).toBe('办公楼一级用能单元非生产类用能单元建筑/区域');
    expect(dialog.querySelector('tbody button')).toBeNull();
    await click(dialog.querySelector<HTMLInputElement>('input[type=checkbox]')!);
    expect(dialog.textContent).toContain('单元档案.xlsx');expect(dialog.querySelector('thead')?.textContent).toContain('原表位置保存时间操作者');
    await click(button('能源品种1',dialog));expect(dialog.textContent).toContain('能源档案.xlsx');expect(dialog.textContent).not.toContain('单元档案.xlsx');
    await click(button('重点设备0',dialog));expect(dialog.textContent).toContain('该年度尚未导入重点设备');
    await act(async()=>dialog.querySelector('button')!.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true})));
    expect(container.querySelector('[role=dialog]')).toBeNull();expect(document.activeElement).toBe(trigger);
    await click(trigger);dialog=container.querySelector('[role=dialog]')!;expect(dialog.querySelector<HTMLInputElement>('input[type=checkbox]')!.checked).toBe(false);
  });
  it('expands saved months next to their record and keeps zeros, missing values and annual totals distinct',async()=>{
    const fact={...fixture().items[1],year:2026,batchId:'batch',fileName:'数据.xlsx',savedAt:'2026-11-01T00:00:00Z',actor:'用户',attributes:{层级:'企业',对象:'企业',能源:'电力',业务属性:'能源消费'},data:{unit:'kWh',months:[0,...Array(11).fill(null)]}};
    vi.mocked(energyImportApi.saved).mockResolvedValueOnce({items:[fact]});await click(button('查看2026年已导入数据'));
    const dialog=container.querySelector('[role=dialog]')!;const row=dialog.querySelector('tbody tr')!;
    expect([...row.querySelectorAll('td')].map(cell=>cell.textContent)).toEqual(['企业','企业','电力','能源消费','kWh','1','0','0','查看']);
    const expand=button('查看',row);expand.focus();await click(expand);
    expect(container.querySelectorAll('[role=dialog]')).toHaveLength(1);expect(expand.getAttribute('aria-expanded')).toBe('true');
    const detail=row.nextElementSibling!;expect(detail.querySelector('td')?.colSpan).toBe(9);
    expect(detail.querySelector('table')!.querySelectorAll('tbody td')).toHaveLength(12);expect(detail.querySelector('table')!.querySelector('tbody td')?.textContent).toBe('0');expect(detail.querySelector('table')!.querySelectorAll('tbody td')[1].textContent).toBe('未填写');
    expect(detail.textContent).toContain('不代表已填齐全年');expect(detail.textContent).not.toContain('只有确认采用后');expect(document.activeElement).toBe(expand);
    await click(expand);expect(row.nextElementSibling).toBeNull();expect(expand.getAttribute('aria-expanded')).toBe('false');
  });
  it('shows saved annual-only values without month actions and handles an empty year',async()=>{
    const area={...fixture().items[1],year:2026,batchId:'batch',fileName:'面积.xlsx',savedAt:'2026-11-01T00:00:00Z',actor:'用户',kind:'metric',category:'运营数据' as const,attributes:{指标:'办公建筑面积',层级:'企业',对象:'企业'},data:{unit:'m²',months:Array(12).fill(null),annual:0,annualOnly:true}};
    vi.mocked(energyImportApi.saved).mockResolvedValueOnce({items:[area]}).mockResolvedValueOnce({items:[]});await click(button('查看2026年已导入数据'));
    let dialog=container.querySelector('[role=dialog]')!;expect(dialog.querySelector('thead')?.textContent).toContain('单位年度值');expect(dialog.querySelector('thead')?.textContent).not.toMatch(/月份|月度/);expect(dialog.querySelector('tbody td:last-child')?.textContent).toBe('0');
    await click(button('关闭',dialog));await click(button('查看2026年已导入数据'));dialog=container.querySelector('[role=dialog]')!;
    expect(dialog.textContent).toContain('该年度尚无已保存的导入数据');expect(dialog.querySelector('table')).toBeNull();
  });
  it('shows both annual values with one unresolved processing entry and preserves later reselection',async()=>{
    const batch=fixture();const row=batch.items[1];row.kind='metric';row.category='运营数据';row.object='企业 / 办公建筑面积';row.attributes={指标:'办公建筑面积',层级:'企业',对象:'企业'};row.conflict=true;row.status='pending';row.issueKind='direct';row.issue='年度面积存在差异';row.data={unit:'m²',months:Array(12).fill(null),annual:3300,annualOnly:true,systemMonths:Array(12).fill(null),systemAnnual:3200};batch.original=structuredClone(batch.items);batch.counts.pending=1;batch.canCommit=false;
    await preview(batch);await click(categoryButton('运营数据'));
    expect([...container.querySelectorAll('button')].filter(x=>x.textContent==='处理数据差异')).toHaveLength(1);expect(container.textContent).not.toContain('查看并处理差异');
    await click(button('查看数据'));let dialog=container.querySelector('[role=dialog]')!;expect(dialog.textContent).toContain('系统年度面积3,200 m²');expect(dialog.textContent).toContain('文件年度面积3,300 m²');expect(dialog.querySelector('table')).toBeNull();await click(button('关闭',dialog));
    await click(button('处理数据差异'));dialog=container.querySelector('[role=dialog]')!;expect(dialog.textContent).toContain('系统年度面积3,200 m²');
    await click(dialog.querySelectorAll<HTMLInputElement>('input[type=radio]')[1]);const next=structuredClone(batch);next.revision++;next.decisions.resolutions[row.id]='system';next.items[1].status='skipped';next.items[1].action='skip';next.items[1].data!.annual=3200;next.counts={add:1,update:0,skipped:1,pending:0,blocked:0,verify:0};next.canCommit=true;vi.mocked(energyImportApi.review).mockResolvedValueOnce(next);await click(button('保存并重新核对'));
    expect(container.textContent).not.toContain('有 1 项需要处理');expect([...container.querySelectorAll('button')].filter(x=>x.textContent==='查看并处理差异')).toHaveLength(1);await click(button('查看并处理差异'));expect(container.querySelectorAll<HTMLInputElement>('input[type=radio]')[1].checked).toBe(true);
  });
  it('distinguishes a zero system annual supplement from an unfilled one',async()=>{
    const batch=fixture();batch.items[1].data={unit:'kWh',months:[100,...Array(11).fill(null)],annual:400,systemMonths:Array(12).fill(null),systemAnnual:0};batch.original=structuredClone(batch.items);await preview(batch);await click(categoryButton('能源消费'));await click(button('查看数据'));
    expect(container.querySelector('[role=dialog]')?.textContent).toContain('系统年度补录值0 kWh');expect(container.querySelector('[role=dialog]')?.textContent).toContain('文件年度补录值400 kWh');
  });
  it('reopens a resolved skipped conflict and permits changing the existing decision',async()=>{
    const batch=fixture();const row=batch.items[1];row.conflict=true;row.action='skip';row.status='skipped';row.systemFields=[['能源','电力']];batch.decisions.resolutions={consumption:'system'};batch.counts={...batch.counts,add:1,skipped:1};
    await preview(batch);await click(categoryButton('能源消费'));await click(button('查看并处理差异'));
    expect(container.querySelectorAll<HTMLInputElement>('input[type=radio]')[1].checked).toBe(true);
    await click(container.querySelectorAll<HTMLInputElement>('input[type=radio]')[0]);vi.mocked(energyImportApi.review).mockResolvedValueOnce(fixture());await click(button('保存并重新核对'));
    expect(energyImportApi.review).toHaveBeenCalledWith('batch-1',1,{excluded:[],resolutions:{consumption:'file'}});
  });
  it('cancels an exclusion preview without applying decisions and retains the page on preview failure',async()=>{
    const batch=fixture();await preview(batch);vi.mocked(energyImportApi.preview).mockResolvedValueOnce(batch);
    const trigger=button('本次不导入');trigger.focus();
    await click(button('本次不导入'));expect(container.querySelector('[role=dialog]')?.textContent).toContain('可继续导入');await click(button('保留导入'));
    expect(document.activeElement).toBe(trigger);
    expect(energyImportApi.review).not.toHaveBeenCalled();expect(container.querySelectorAll('tbody tr')).toHaveLength(1);expect(button('确认并导入').disabled).toBe(false);
    vi.mocked(energyImportApi.preview).mockRejectedValueOnce(new ImportApiError('影响核对失败'));await click(button('本次不导入'));
    expect(container.querySelector('[role=dialog]')).toBeNull();expect(container.textContent).toContain('影响核对失败');expect(energyImportApi.review).not.toHaveBeenCalled();
  });
  it('locates an issue in another category and focuses the affected row',async()=>{
    const batch=fixture();batch.items[1].status='blocked';batch.items[1].issueKind='direct';batch.items[1].issue='数量需修改';batch.counts.blocked=1;batch.canCommit=false;
    const scroll=vi.fn();const previous=HTMLElement.prototype.scrollIntoView;HTMLElement.prototype.scrollIntoView=scroll;
    try { await preview(batch);await click(button('定位记录'));expect(categoryButton('能源消费').getAttribute('aria-pressed')).toBe('true');expect(document.activeElement?.id).toBe('import-row-consumption');expect(scroll).toHaveBeenCalled(); }
    finally { HTMLElement.prototype.scrollIntoView=previous; }
  });
  it('passes the selected file and year to the backend and renders returned records',async()=>{
    await click(container.querySelector<HTMLButtonElement>('[aria-label="选择目标年度"]')!);
    await change(document.querySelector('[data-year-input]')!,'2035');await click(button('跳转年度',document.body));
    const batch=fixture();batch.year=2035;vi.mocked(energyImportApi.upload).mockResolvedValueOnce(batch);const file=await chooseFile();
    expect(energyImportApi.upload).toHaveBeenCalledWith(file,'2035',false);expect(container.textContent).toContain('2035年度');expect(container.querySelectorAll('tbody tr')).toHaveLength(1);expect(container.querySelector('[aria-label="数据类型"]')?.textContent).not.toContain('全部');expect(categoryButton('能源品种').getAttribute('aria-pressed')).toBe('true');
    expect(container.textContent).toContain('本地验证企业 / 2035年度');expect(energyImportApi.commit).not.toHaveBeenCalled();
  });
  it('keeps one template download with and without the common header',async()=>{
    expect(container.querySelectorAll('a[download]')).toHaveLength(1);router.dispose();router=createMemoryRouter([{path:'/',element:<HeaderHarness/>}]);await act(async()=>root.render(<RouterProvider router={router}/>));
    expect(container.querySelectorAll('a[download]')).toHaveLength(1);expect(container.querySelector('[data-testid="page-header"] a[download]')).not.toBeNull();expect(container.textContent).not.toContain('使用示例预览');
  });
  it('requires explicit confirmation for a missing workbook year',async()=>{
    vi.mocked(energyImportApi.upload).mockRejectedValueOnce(new ImportApiError('年度缺失','YEAR_CONFIRM_REQUIRED')).mockResolvedValueOnce(fixture());const file=await chooseFile();
    expect(container.querySelector('[role="dialog"]')?.textContent).toContain('按页面选择的2026年');
    await click(button('按2026年识别'));expect(energyImportApi.upload).toHaveBeenLastCalledWith(file,'2026',true);expect(container.querySelector('[role="dialog"]')).toBeNull();
  });
  it('does not enter review after parsing errors or invalid replacement files',async()=>{
    vi.mocked(energyImportApi.upload).mockRejectedValueOnce(new ImportApiError('能源消费 I6无法读取'));
    await chooseFile();expect(container.querySelector('[role="alert"]')?.textContent).toContain('I6');expect(container.querySelector('tbody')).toBeNull();
    await chooseFile('无效.csv');expect(container.textContent).not.toContain('重新识别');expect(energyImportApi.upload).toHaveBeenCalledTimes(1);
  });
  it('shows twelve months with zero distinct from missing values',async()=>{
    await preview();await click(categoryButton('能源消费'));await click(button('查看数据'));const region=container.querySelector('[aria-label="企业 / 电力各月数值"]')!;
    expect(region.querySelectorAll('thead th')).toHaveLength(13);expect(region.textContent).toContain('1000未填写');expect(container.textContent).toContain('不代表已填齐全年');
  });
  it('separates direct issues from records affected by the same cause',async()=>{
    const batch=fixture();batch.items[0].status='blocked';batch.items[0].issueKind='direct';batch.items[0].issue='计量单位缺失';batch.items[0].errors=['计量单位缺失'];
    batch.items[1].status='blocked';batch.items[1].issueKind='dependency';batch.items[1].issue='受以下资料影响：能源品种：电力';batch.items[1].blockedBy=[{label:'能源品种：电力',key:'energy-key'}];
    batch.counts.blocked=2;batch.canCommit=false;await preview(batch);
    expect(container.textContent).toContain('有 1 项需要处理');expect(container.querySelector('details')?.open).toBe(true);await openProblems();
    expect(container.textContent).toContain('能源品种 · 第8行');expect(container.textContent).toContain('影响 1 条关联记录');expect(button('查看修改要求')).toBeDefined();
    expect(container.querySelector('[aria-label="问题筛选"]')).toBeNull();expect(button('确认并导入').disabled).toBe(true);
    await click(categoryButton('能源消费'));expect([...container.querySelectorAll('tbody tr')].some(row=>row.textContent?.includes('受影响'))).toBe(true);
  });
  it('uses server validation for exclusion dependency changes without a batch completeness rule',async()=>{
    const batch=fixture();await preview(batch);const next=structuredClone(batch);next.revision=2;next.decisions.excluded=['energy'];next.items[0].action='skip';next.items[0].status='skipped';next.items[1].status='blocked';next.items[1].issueKind='direct';next.items[1].issue='缺少能源品种：电力';next.counts={add:1,update:0,skipped:1,pending:0,blocked:1,verify:0};next.canCommit=false;next.requirements=[];
    vi.mocked(energyImportApi.preview).mockResolvedValueOnce(next);vi.mocked(energyImportApi.review).mockResolvedValueOnce(next);await click(button('本次不导入',container.querySelectorAll('tbody tr')[0]));expect(container.querySelector('[role="dialog"]')?.textContent).toContain('不能继续导入');expect(energyImportApi.review).not.toHaveBeenCalled();await click(button('仍设为不导入'));
    expect(energyImportApi.review).toHaveBeenCalledWith('batch-1',1,{excluded:['energy'],resolutions:{}});expect(container.textContent).toContain('有 1 项需要处理');expect(container.textContent).not.toContain('企业级能源成本');expect(button('确认并导入').disabled).toBe(true);await openProblems();expect(button('恢复所需资料')).toBeDefined();
  });
  it('passes explicit conflict decisions and restores dialog focus',async()=>{
    const batch=fixture();batch.items[1].status='pending';batch.items[1].issueKind='direct';batch.items[1].conflict=true;batch.items[1].issue='已有月份存在差异';batch.items[1].data!.systemMonths=[100,200,...Array(10).fill(null)];batch.counts.pending=1;batch.canCommit=false;
    await preview(batch);await openProblems();const trigger=button('处理数据差异');trigger.focus();await click(trigger);expect(document.activeElement?.getAttribute('aria-label')).toBe('关闭处理数据差异');
    await click(button('保存并重新核对'));expect(container.textContent).toContain('请选择本条记录');
    await click(container.querySelectorAll<HTMLInputElement>('input[type="radio"]')[0]);const next=fixture();next.revision=2;vi.mocked(energyImportApi.review).mockResolvedValueOnce(next);await click(button('保存并重新核对'));
    expect(energyImportApi.review).toHaveBeenCalledWith('batch-1',1,{excluded:[],resolutions:{consumption:'file'}});expect(container.querySelector('[role="dialog"]')).toBeNull();
  });
  it('keeps preview on failed saves and allows idempotent retry, then reads persisted results',async()=>{
    const batch=fixture();await preview(batch);vi.mocked(energyImportApi.commit).mockRejectedValueOnce(new ImportApiError('连接中断，结果未知')).mockResolvedValueOnce({...batch,state:'committed',committedAt:'2026-11-13T01:00:00Z'});
    await click(button('确认并导入'));expect(container.textContent).toContain('结果未知');expect(button('确认并导入').disabled).toBe(false);
    await click(button('确认并导入'));expect(container.textContent).toContain('导入完成');expect(container.textContent).toContain('已新增1项基础资料、1条业务数据');expect(container.textContent).not.toContain('前往能源消费');
    vi.mocked(energyImportApi.saved).mockResolvedValueOnce({items:[{...batch.items[1],year:2026,fileName:'真实收资.xlsx',batchId:'batch-1',savedAt:'2026-11-13T01:00:00Z',actor:'本机验证用户'}]});
    await click(button('查看2026年已导入数据'));expect(energyImportApi.saved).toHaveBeenCalledWith('2026');await click(container.querySelector<HTMLInputElement>('[role=dialog] input[type=checkbox]')!);expect(container.querySelector('[role=dialog]')?.textContent).toContain('本机验证用户');
  });
  it('returns to review with fresh server differences when data changes before saving',async()=>{
    const batch=fixture();await preview(batch);const fresh=fixture();fresh.canCommit=false;fresh.counts.pending=1;fresh.items[1].status='pending';
    vi.mocked(energyImportApi.commit).mockRejectedValueOnce(new ImportApiError('该年度数据发生变化','DATA_CHANGED',fresh));await click(button('确认并导入'));
    expect(container.textContent).toContain('发生变化');expect(button('确认并导入').disabled).toBe(true);
  });
  it('blocks duplicate upload clicks while the request is pending',async()=>{
    let finish!:(batch:ImportBatch)=>void;vi.mocked(energyImportApi.upload).mockImplementationOnce(()=>new Promise(resolve=>{finish=resolve;}));await chooseFile();
    expect(container.querySelector<HTMLInputElement>('input[type=file]')!.disabled).toBe(true);expect(container.textContent).toContain('正在识别并检查文件');await chooseFile();expect(energyImportApi.upload).toHaveBeenCalledTimes(1);await act(async()=>finish(fixture()));
  });
  it('guards navigation until the user explicitly abandons the preview',async()=>{
    router.dispose();router=createMemoryRouter([{path:'/',element:<><Link to="/other">离开导入</Link><EnergyDataImportPage/></>},{path:'/other',element:<p>其他页面</p>}]);await act(async()=>root.render(<RouterProvider router={router}/>));await preview();
    await click(container.querySelector<HTMLAnchorElement>('a[href="/other"]')!);expect(container.querySelector('[role="dialog"]')?.textContent).toContain('放弃本次导入');await click(button('继续核对'));expect(button('确认并导入').disabled).toBe(false);
    await click(container.querySelector<HTMLAnchorElement>('a[href="/other"]')!);await click(button('放弃并离开'));expect(container.textContent).toBe('其他页面');
  });
  it('retries recognition of the retained file without saving it',async()=>{
    vi.mocked(energyImportApi.upload).mockRejectedValueOnce(new ImportApiError('连接中断')).mockResolvedValueOnce(fixture());
    const file=await chooseFile();await click(button('重新识别'));
    expect(energyImportApi.upload).toHaveBeenLastCalledWith(file,'2026',false);expect(energyImportApi.commit).not.toHaveBeenCalled();
    expect([...container.querySelectorAll('button')].filter(x=>x.textContent==='确认并导入')).toHaveLength(1);expect(container.textContent).not.toContain('下一步：确认导入');
  });
  it('keeps nonblocking verification visible above the category table',async()=>{
    const batch=fixture();batch.items[1].status='verify';batch.items[1].issue='缺少计量依据';batch.counts.verify=1;
    await preview(batch);expect(container.textContent).toContain('1 条数据可先导入');expect(button('确认并导入').disabled).toBe(false);expect(container.querySelectorAll('tbody tr')).toHaveLength(1);
    expect(container.querySelector('details')?.open).toBe(false);await click(container.querySelector('summary')!);expect(container.textContent).toContain('缺少计量依据');
  });
  it('prevents an unchanged batch from being committed',async()=>{
    const batch=fixture();batch.items.forEach(item=>{item.action='skip';item.status='skipped';});batch.counts={add:0,update:0,skipped:2,pending:0,blocked:0,verify:0};batch.canCommit=false;
    await preview(batch);expect(container.textContent).toContain('本次数据与系统一致，无需更新');expect(container.textContent).not.toContain('拟更新0');
    expect(button('确认并导入').disabled).toBe(true);expect(energyImportApi.commit).not.toHaveBeenCalled();
  });
  it('keeps category tables addressable in the workbench',async()=>{
    await preview();
    for(const suffix of ['MATCH','VALIDATE','REVIEW','CONFIRM']) expect(container.querySelector(`[data-prd="REQ-DATA-IMPORT-${suffix}"]`)).not.toBeNull();
    expect(container.querySelector('#import-records')).not.toBeNull();
  });
  it('keeps only the necessary confirmation information and separates table values',async()=>{
    const batch=fixture();batch.items[1].attributes={层级:'企业',对象:'企业',能源:'电力',业务属性:'能源消费'};batch.original=structuredClone(batch.items);
    batch.report=buildImportReport(batch.items,batch.original,[],[]);await preview(batch);
    expect(container.textContent).toContain('将新增1项基础资料、1条业务数据');
    expect(container.textContent).not.toContain('主要数量与金额');expect(container.textContent).not.toContain('已执行的导入检查');
    await click(categoryButton('能源消费'));
    const headers=[...container.querySelectorAll('thead th')].map(cell=>cell.textContent);
    expect(container.querySelector('thead')?.textContent).toContain('本次采用月数');
    const values=[...container.querySelectorAll('tbody tr:first-child td')].map(cell=>cell.textContent);
    expect(values).toContain('kWh');expect(values).toContain('2');expect(values).toContain('100');
    expect(values).not.toContain('2个月 · 合计100 kWh');expect(headers).toContain('单位');expect(headers).toContain('采用月份合计');expect(headers).not.toContain('识别内容 / 核对说明');
    expect(container.querySelector('tbody td small')).toBeNull();expect(container.querySelector('tbody td br')).toBeNull();
    expect(energyImportApi.commit).not.toHaveBeenCalled();
  });
  it('removes routine status and source columns while preserving source details',async()=>{
    await preview();const headers=[...container.querySelectorAll('thead th')].map(cell=>cell.textContent);
    expect(headers).not.toContain('原表行号');expect(headers).not.toContain('状态');expect(container.textContent).not.toContain('可导入');
    expect(container.querySelector('[aria-label="问题筛选"]')).toBeNull();expect([...container.querySelectorAll('button')].some(x=>x.textContent?.startsWith('已排除'))).toBe(false);expect(container.textContent).toContain('可以导入');
    await click(button('查看数据'));const details=container.querySelector('[role="dialog"]')!;
    expect(details.textContent).toContain('工作表能源品种');expect(details.textContent).toContain('原表行号8');
  });
  it('restores an excluded record through the single excluded-data entry',async()=>{
    await preview();await click(categoryButton('能源消费'));const excluded=fixture();excluded.revision=2;excluded.decisions.excluded=['consumption'];excluded.items[1].action='skip';excluded.items[1].status='skipped';excluded.counts.add=1;excluded.counts.skipped=1;
    vi.mocked(energyImportApi.review).mockResolvedValueOnce(excluded);await click(button('本次不导入'));
    expect(container.querySelectorAll('tbody tr')).toHaveLength(0);expect(container.textContent).toContain('本类数据已全部排除');expect(container.textContent).not.toContain('跳过 1 条');
    await click(button('已排除 1 条'));expect(container.querySelector('[role="dialog"]')?.textContent).toContain('企业 / 电力');
    const restored=fixture();restored.revision=3;vi.mocked(energyImportApi.review).mockResolvedValueOnce(restored);await click(button('恢复导入'));
    expect(energyImportApi.review).toHaveBeenLastCalledWith('batch-1',2,{excluded:[],resolutions:{}});expect(container.querySelector('[role="dialog"]')).toBeNull();
    expect(container.querySelectorAll('tbody tr')).toHaveLength(1);expect([...container.querySelectorAll('button')].some(x=>x.textContent?.startsWith('已排除'))).toBe(false);expect(button('确认并导入').disabled).toBe(false);
  });
  it('retains excluded records and the restore action if rechecking fails',async()=>{
    const batch=fixture();batch.decisions.excluded=['consumption'];batch.items[1].action='skip';batch.items[1].status='skipped';batch.counts.add=1;batch.counts.skipped=1;await preview(batch);await click(button('已排除 1 条'));
    vi.mocked(energyImportApi.review).mockRejectedValueOnce(new ImportApiError('重新核对失败'));await click(button('恢复导入'));
    expect(container.textContent).toContain('重新核对失败');expect(container.querySelector('[role="dialog"]')?.textContent).toContain('恢复导入');expect(button('恢复导入').disabled).toBe(false);expect(energyImportApi.commit).not.toHaveBeenCalled();
  });
  it('shows batch-level problems in the same problem entry',async()=>{
    const batch=fixture();batch.requirements=['同一产品不能同时填报企业汇总产量和单元拆分产量'];batch.canCommit=false;await preview(batch);
    await openProblems();expect(container.textContent).toContain(batch.requirements[0]);expect(button('确认并导入').disabled).toBe(true);
  });
  it('opens the first populated category and keeps all eight categories without an all-data entry',async()=>{
    const batch=fixture();batch.items=[batch.items[1]];batch.original=structuredClone(batch.items);batch.counts.add=1;
    await preview(batch);expect(categoryButton('能源消费').getAttribute('aria-pressed')).toBe('true');
    expect(container.querySelectorAll('[aria-label="数据类型"] button')).toHaveLength(8);
    expect(container.querySelector('[aria-label="数据类型"]')?.textContent).not.toContain('全部');
    await click(categoryButton('重点设备'));expect(container.textContent).toContain('本次未填写重点设备');
  });
  it('presents unavailable analysis separately from missing information before and after saving',async()=>{
    const batch=fixture();batch.items[1].attributes={层级:'一级用能单元',能源:'电力'};batch.items=batch.items.map(withCheckScope);batch.original=structuredClone(batch.items);
    batch.report=buildImportReport(batch.items,batch.original,[],[]);await preview(batch);
    expect(container.textContent).toContain('尚未检查完整能源平衡');
    expect(container.textContent).not.toContain('之后补充核对依据');expect(button('确认并导入').disabled).toBe(false);
    vi.mocked(energyImportApi.commit).mockResolvedValueOnce({...batch,state:'committed',canCommit:false});await click(button('确认并导入'));
    expect(container.textContent).toContain('导入完成不代表能源收支已平衡');expect(container.textContent).not.toContain('已保存数据的检查范围');expect(container.textContent).not.toContain('需要补充资料');
    expect(batch.report?.checks.some(check=>check.result==='not_checked')).toBe(true);
  });
  it('shows meaningful result counts, preserves follow-up tasks and names the annual query honestly',async()=>{
    const batch=fixture();const fact=batch.items[1];
    batch.items.push({...fact,id:'unchanged',key:'unchanged',action:'skip',status:'skipped'}, {...fact,id:'retained',key:'retained',action:'skip',status:'skipped'}, {...fact,id:'excluded',key:'excluded',action:'skip',status:'skipped'});
    fact.status='verify';fact.issue='3月来源数量未填写';batch.decisions.excluded=['excluded'];batch.decisions.resolutions={retained:'system'};batch.counts={add:2,update:0,skipped:3,pending:0,blocked:0,verify:1};
    await preview(batch);vi.mocked(energyImportApi.commit).mockResolvedValueOnce({...batch,state:'committed',canCommit:false});await click(button('确认并导入'));
    const result=container.querySelector('[data-prd="REQ-DATA-IMPORT-CONFIRM"]')!;
    expect(result.textContent).toContain('已新增1项基础资料、1条业务数据');expect(result.textContent).not.toMatch(/更新\s*0|跳过\s*0/);
    expect(result.textContent).toContain('1条业务数据与已有数据相同');expect(result.textContent).toContain('1条业务数据已按选择保留原值');expect(result.textContent).toContain('本次未导入1条业务数据');
    expect(result.textContent).toContain('1 条数据需要补充资料');expect(result.textContent).toContain('3月来源数量未填写');expect(result.textContent).toContain('请在收资表中补齐');
    expect(container.textContent).not.toMatch(/本机数据库|后端解析|多租户|检查范围|查看本次保存结果/);
    const saved={...fact,id:'previous',key:'previous',year:2026,fileName:'以前导入.xlsx',batchId:'previous-batch',savedAt:'2026-11-01T00:00:00Z',actor:'本机验证用户'};
    vi.mocked(energyImportApi.saved).mockResolvedValueOnce({items:[saved]});await click(button('查看2026年已导入数据'));
    expect(energyImportApi.saved).toHaveBeenCalledWith('2026');expect(container.querySelector('[role=dialog]')?.textContent).not.toContain('以前导入.xlsx');await click(container.querySelector<HTMLInputElement>('[role=dialog] input[type=checkbox]')!);expect(container.querySelector('[role=dialog]')?.textContent).toContain('以前导入.xlsx');expect(container.textContent).not.toContain('后端数据库');
  });
  it('omits empty change categories on update-only results and starts a new import',async()=>{
    const batch=fixture();batch.items.forEach(item=>{item.action='update';});batch.counts={add:0,update:2,skipped:0,pending:0,blocked:0,verify:0};
    await preview(batch);vi.mocked(energyImportApi.commit).mockResolvedValueOnce({...batch,state:'committed',canCommit:false});await click(button('确认并导入'));
    const result=container.querySelector('[data-prd="REQ-DATA-IMPORT-CONFIRM"]')!;expect(result.textContent).toContain('已更新1项基础资料、1条业务数据');expect(result.textContent).not.toContain('新增');expect(result.textContent).not.toContain('需要补充');
    await click(button('继续导入'));expect(container.querySelector('input[type=file]')).not.toBeNull();expect(energyImportApi.commit).toHaveBeenCalledTimes(1);
  });
  it('removes the shared template action on completion and restores it for the next import',async()=>{
    router.dispose();router=createMemoryRouter([{path:'/',element:<HeaderHarness/>}]);await act(async()=>root.render(<RouterProvider router={router}/>));
    const batch=fixture();await preview(batch);expect(container.querySelectorAll('a[download]')).toHaveLength(1);
    vi.mocked(energyImportApi.commit).mockResolvedValueOnce({...batch,state:'committed',canCommit:false});await click(button('确认并导入'));
    expect(container.querySelectorAll('a[download]')).toHaveLength(0);expect([...container.querySelectorAll('button')].filter(x=>x.textContent==='查看2026年已导入数据')).toHaveLength(1);
    await click(button('继续导入'));expect(container.querySelectorAll('a[download]')).toHaveLength(1);
  });
});
