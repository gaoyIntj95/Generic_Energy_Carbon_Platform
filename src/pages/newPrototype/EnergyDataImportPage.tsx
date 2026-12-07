import { importTableGroups, type ImportColumn } from './EnergyImportColumns';
import { sumImportAmounts } from '../../modules/data-management/importAmounts';
import { YearInput } from './YearInput';
import { Fragment, useContext, useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import { UNSAFE_DataRouterContext, useBlocker } from 'react-router-dom';
import { usePageHeaderActions } from '../../components/PageHeaderActionsContext';
import templateUrl from '../../modules/data-management/energy-import-review-20261112.xlsx?url';
import { Button, Modal, Tag } from './PrototypeUI';
import styles from './EnergyDataImportPage.module.css';
import { energyImportApi, ImportApiError, importSheets as sheets, type ImportItem as Item, type ImportCategory as Category, type ImportStatus as Status, type ImportBatch, type ImportDecisions, type SavedImportItem } from '../../modules/data-management/energyImport';

type Step = 'upload' | 'review' | 'result';
const labels: Record<Status, string> = { ready: '可导入', pending: '需确认', blocked: '需修改', verify: '待补充', skipped: '不导入' };
const tones = { ready: 'green', pending: 'orange', blocked: 'red', verify: 'blue', skipped: 'gray' } as const;
const actionLabels = { add: '新增', update: '更新', skip: '不导入' };
const numberText = (value: number) => value.toLocaleString('zh-CN', { maximumFractionDigits: 6 });
function rowSummary(rows: Item[]) {
  const masters = rows.filter(item => ['energy', 'unit', 'device', 'product'].includes(item.kind)).length;
  const facts = rows.length - masters;
  return [masters ? masters + '项基础资料' : '', facts ? facts + '条业务数据' : ''].filter(Boolean).join('、') || '暂无数据';
}
function adoptedMonths(item: Item): (number | null)[] {
  const data = item.data!;
  if (data.annualOnly) return Array.from({ length: 12 }, () => data.annual ?? null);
  return data.months.map((value, month) => data.systemMonths ? item.action === 'skip' ? data.systemMonths[month] : value ?? data.systemMonths[month] : value);
}
function annualValue(item: Item): number | null {
  const data = item.data!;
  if (data.annualOnly) return data.annual ?? null;
  const values = adoptedMonths(item).filter((value): value is number => value !== null);
  return values.length === 12 ? sumImportAmounts(values) : data.annual ?? (values.length ? sumImportAmounts(values) : null);
}
type ImportIconName = 'upload' | 'download' | 'file' | 'layers' | 'building' | 'calendar' | 'settings' | 'chart' | 'info' | 'bulb' | 'tree' | 'database' | 'target' | 'leaf' | 'device' | 'energy' | 'convert';

function ImportIcon({ name }: { name: ImportIconName }) {
  const paths: Record<ImportIconName, string> = {
    upload: 'M12 16V3m-5 5 5-5 5 5M4 15v6h16v-6',
    download: 'M12 3v13m-5-5 5 5 5-5M4 17v4h16v-4',
    file: 'M5 3h9l5 5v13H5zM14 3v6h5M8 13h8M8 17h6',
    layers: 'm12 3 9 5-9 5-9-5 9-5zm-9 9 9 5 9-5M3 16l9 5 9-5',
    building: 'M4 21V3h12v18M16 9h4v12M2 21h20M8 7h1m3 0h1M8 11h1m3 0h1M8 15h1m3 0h1M9 21v-3h3',
    calendar: 'M4 5h16v16H4zM8 3v4m8-4v4M4 10h16M8 14h1m6 0h1M8 18h1',
    settings: 'm9 3 6 0 1 3 3 1 2 5-2 5-3 1-1 3H9l-1-3-3-1-2-5 2-5 3-1 1-3zM12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8',
    chart: 'M3 21h19M5 17v-5h3v5m3 0V7h3v10m3 0V3h3v14',
    info: 'M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20M12 11v6m0-10v1',
    bulb: 'M9 21h6M9 18h6v-3c6-4 4-12-3-12S3 11 9 15v3z',
    tree: 'M9 3h6v5H9zM3 16h6v5H3zM15 16h6v5h-6zM12 8v4m-6 4v-4h12v4',
    database: 'M20 6c0 4-16 4-16 0s16-4 16 0zm0 0v12c0 4-16 4-16 0V6m0 6c0 4 16 4 16 0',
    target: 'M12 2v5m0 10v5M2 12h5m10 0h5M12 5a7 7 0 1 0 0 14 7 7 0 0 0 0-14M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6',
    leaf: 'M5 17C2 8 10 3 21 3c0 11-5 19-14 16M3 21 16 8',
    device: 'M3 4h18v13H3zM8 21h8m-4-4v4M7 8h10m-10 4h6',
    energy: 'm13 2-9 12h7l-1 8 10-12h-8l1-8z',
    convert: 'M4 9a8 8 0 0 1 14-4l2 3m0-5v5h-5M20 15A8 8 0 0 1 6 19l-2-3m0 5v-5h5',
  };
  return <svg className={styles.icon} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={paths[name]} /></svg>;
}



function ImportDialog({ title, onClose, children, wide = false, returnFocus, ...props }: { title: string; onClose: () => void; children: ReactNode; wide?: boolean; returnFocus?: { current: HTMLElement | null }; onSubmit?: () => void; submitText?: string; footer?: ReactNode }) {
  const host = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const previous = returnFocus?.current ?? document.activeElement as HTMLElement | null;
    const dialog = host.current?.querySelector<HTMLElement>('[role="dialog"]');
    dialog?.setAttribute('aria-label', title);
    dialog?.querySelector('header > button')?.setAttribute('aria-label', '关闭' + title);
    dialog?.querySelector<HTMLElement>('input, select, button')?.focus();
    return () => {
      if (previous?.isConnected) previous.focus();
      else document.querySelector<HTMLElement>('[data-prd="REQ-DATA-IMPORT"] h2')?.focus();
    };
  }, [title, returnFocus]);
  return <div ref={host} className={wide ? styles.wideDialog : undefined} onKeyDown={(event) => {
    if (event.key === 'Escape') { event.stopPropagation(); onClose(); }
    if (event.key !== 'Tab') return;
    const nodes = [...(host.current?.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled), select, a[href], [tabindex="0"]') ?? [])];
    const first = nodes[0]; const last = nodes[nodes.length - 1];
    if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
    else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
  }}><Modal title={title} onClose={onClose} {...props}>{children}</Modal></div>;
}

function NavigationGuard({ dirty, busy }: { dirty: boolean; busy: boolean }) {
  const blocker = useBlocker(dirty);
  return blocker.state === 'blocked' ? <ImportDialog title={busy ? '正在处理本次导入' : '放弃本次导入？'} onClose={() => blocker.reset()} footer={<><Button onClick={() => blocker.reset()}>继续核对</Button>{!busy && <Button danger onClick={() => blocker.proceed()}>放弃并离开</Button>}</>}><p>{busy ? '请等待后端返回处理结果，再离开此页面。' : '本次预览和处理选择尚未提交。离开页面后可重新选择文件；已保存的数据不会被删除。'}</p></ImportDialog> : null;
}

function TemplateDownload() {
  return <a className={styles.templateDownload} data-prd="REQ-DATA-IMPORT-TEMPLATE" href={templateUrl} download="能源数据收资模板.xlsx"><ImportIcon name="download" />下载收资模板</a>;
}

export function EnergyDataImportPage() {
  const dataRouter = useContext(UNSAFE_DataRouterContext);
  const fileInput = useRef<HTMLInputElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const [step, setStep] = useState<Step>('upload');
  const selectedFile = useRef<File | null>(null);
  const inFlight = useRef(false);
  const mounted = useRef(true);
  const [fileName, setFileName] = useState('');
  const [year, setYear] = useState('2026');
  const [batch, setBatch] = useState<ImportBatch | null>(null);
  const [category, setCategory] = useState<Category>(sheets[0]);
  const [showExcluded, setShowExcluded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [fileError, setFileError] = useState('');
  const [failed, setFailed] = useState(false);
  const [saving, setSaving] = useState(false);
  const [restart, setRestart] = useState(false);
  const [yearConfirmation, setYearConfirmation] = useState(false);
  const [editing, setEditing] = useState<Item | null>(null);
  const [excluding, setExcluding] = useState<Item | null>(null);
  const [exclusionPreview, setExclusionPreview] = useState<ImportBatch | null>(null);
  const exclusionTrigger = useRef<HTMLElement | null>(null);
  const [locating, setLocating] = useState<{ id: string } | null>(null);
  const [expanded, setExpanded] = useState<string | null>(null);
  const [choice, setChoice] = useState('');
  const [correctionError, setCorrectionError] = useState('');
  const [saved, setSaved] = useState<SavedImportItem[] | null>(null);
  const dirty = step !== 'upload' && step !== 'result';
  const previousStep = useRef<Step | null>(null);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  useEffect(() => {
    if (previousStep.current !== null && previousStep.current !== step) heading.current?.focus();
    previousStep.current = step;
  }, [step]);
  useEffect(() => {
    if (!locating) return;
    const row = document.getElementById('import-row-' + locating.id);
    row?.scrollIntoView({ block: 'center' });
    row?.focus({ preventScroll: true });
  }, [locating, category]);
  useEffect(() => {
    if (!dirty && !busy) return;
    const prevent = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ''; };
    window.addEventListener('beforeunload', prevent);
    return () => window.removeEventListener('beforeunload', prevent);
  }, [dirty, busy]);
  const hasHeaderActions = usePageHeaderActions(useMemo(() => step === 'result' ? null : <TemplateDownload />, [step]));
  const effective = batch?.items ?? [];
  const original = batch?.original ?? [];
  const items = effective;
  const removed = batch?.decisions.excluded ?? [];
  const excludedItems = effective.filter(item => removed.includes(item.id));
  const unchecked = batch?.report?.checks.filter(check => check.result === 'not_checked') ?? [];
  const counts = batch?.counts ?? { add: 0, update: 0, skipped: 0, pending: 0, blocked: 0, verify: 0 };
  const rootIssues = effective.filter((item) => ['pending', 'blocked'].includes(item.status) && item.issueKind !== 'dependency');
  const affectedIssues = effective.filter((item) => item.status === 'blocked' && item.issueKind === 'dependency');
  const batchIssues = batch?.requirements ?? [];
  const blockingIssues = rootIssues.length + batchIssues.length;
  const canConfirm = Boolean(batch?.canCommit) && !busy;
  const changeSummary = (action: 'add' | 'update') => rowSummary(effective.filter(item => item.action === action));
  const resultChanges = [counts.add ? '新增' + changeSummary('add') : '', counts.update ? '更新' + changeSummary('update') : ''].filter(Boolean).join('，');
  const retainedItems = effective.filter(item => item.action === 'skip' && !removed.includes(item.id) && batch?.decisions.resolutions[item.id] === 'system');
  const unchangedItems = effective.filter(item => item.action === 'skip' && !removed.includes(item.id) && batch?.decisions.resolutions[item.id] !== 'system');
  const expandedItem = effective.find(item => item.id === expanded);
  const hasIssueEntry = (item: Item) => rootIssues.some(row => row.id === item.id);
  const attributeDifferences = editing?.conflict ? (original.find(item => item.id === editing.id)?.fields ?? [])
    .filter(([name, value]) => value !== '' && value !== editing.systemFields?.find(([key]) => key === name)?.[1]) : [];
  const related = (key: string, visited = new Set<string>()): Item[] => {
    if (visited.has(key)) return []; visited.add(key);
    return effective.filter((item) => item.refs.some((ref) => ref.key === key)).flatMap((item) => [item, ...related(item.key, visited)]);
  };
  const affectedBy = (item: Item) => [...new Map(related(item.key).filter((candidate) => candidate.issueKind === 'dependency').map((candidate) => [candidate.id, candidate])).values()];
  const exclusionImpact = excluding ? [...new Map(related(excluding.key).filter((item) => !removed.includes(item.id)).map((item) => [item.id, item])).values()] : [];
  const hasRemovedDependency = (item: Item, visited = new Set<string>()): boolean => {
    if (visited.has(item.key)) return false; visited.add(item.key);
    return item.refs.some((ref) => { const source = effective.find((candidate) => candidate.key === ref.key); return Boolean(source && (removed.includes(source.id) || hasRemovedDependency(source, visited))); });
  };
  const run = async (task: () => Promise<void>) => {
    if (inFlight.current) return;
    inFlight.current = true; setBusy(true); setFileError('');
    try { await task(); }
    catch (error) {
      if (!mounted.current) return;
      if (error instanceof ImportApiError && error.code === 'YEAR_CONFIRM_REQUIRED') setYearConfirmation(true);
      else { setFileError(error instanceof Error ? error.message : '处理失败，请重试。'); if (error instanceof ImportApiError && error.batch) { setBatch(error.batch); setEditing(null); setExcluding(null); setStep('review'); } }
    } finally { inFlight.current = false; if (mounted.current) setBusy(false); }
  };
  const revise = async (decisions: ImportDecisions) => {
    if (!batch) return;
    const next = await energyImportApi.review(batch.id, batch.revision, decisions);
    if (mounted.current) { setBatch(next); if (!next.decisions.excluded.length) setShowExcluded(false); }
  };
  const toggleImport = (item: Item) => {
    if (!batch) return;
    if (!removed.includes(item.id) && related(item.key).some((other) => !removed.includes(other.id))) {
      exclusionTrigger.current = document.activeElement as HTMLElement | null;
      void run(async () => {
        const preview = await energyImportApi.preview(batch.id, batch.revision, { ...batch.decisions, excluded: [...removed, item.id] });
        if (mounted.current) { setExclusionPreview(preview); setExcluding(item); }
      });
      return;
    }
    void run(() => revise({ ...batch.decisions, excluded: removed.includes(item.id) ? removed.filter((id) => id !== item.id) : [...removed, item.id] }));
  };
  const restoreRelated = (item: Item) => {
    if (!batch) return;
    const needed = new Set<string>();
    const visit = (record: Item) => { for (const ref of record.refs) { const source = effective.find((x) => x.key === ref.key); if (source && !needed.has(source.id)) { needed.add(source.id); visit(source); } } };
    visit(item); void run(() => revise({ ...batch.decisions, excluded: removed.filter((id) => !needed.has(id)) }));
  };
  const visible = effective.filter(item => item.category === category && !removed.includes(item.id));
  const selectFile = (file?: File) => {
    if (!file || inFlight.current) return; selectedFile.current = null; setFileName(''); setYearConfirmation(false);
    if (!file.name.toLowerCase().endsWith('.xlsx') || file.size === 0) { setFileError('请选择非空的 .xlsx 收资文件。此前文件已取消选择。'); return; }
    setFileError(''); selectedFile.current = file; setFileName(file.name); recognize();
  };
  const recognize = (confirmYear = false) => void run(async () => {
    if (!selectedFile.current) return;
    const next = await energyImportApi.upload(selectedFile.current, year, confirmYear);
    if (!mounted.current) return;
    setBatch(next); setExpanded(null); setCategory(sheets.find(name => next.items.some(item => item.category === name)) ?? sheets[0]); setShowExcluded(false); setFailed(false); setYearConfirmation(false); setStep('review');
  });
  const openCorrection = (item: Item) => { setEditing(item); setChoice(batch?.decisions.resolutions[item.id] ?? ''); setCorrectionError(''); };
  const saveCorrection = () => {
    if (!editing || !batch) return;
    if (!choice) { setCorrectionError('请选择本条记录的处理方式。'); return; }
    void run(async () => { await revise({ ...batch.decisions, resolutions: { ...batch.decisions.resolutions, [editing.id]: choice as 'file' | 'system' } }); if (mounted.current) setEditing(null); });
  };
  const submit = () => {
    if (!canConfirm || !batch) return;
    setFailed(false); setSaving(true);
    void run(async () => { try { const next = await energyImportApi.commit(batch.id, batch.revision); if (mounted.current) { setBatch(next); setStep('result'); } } catch (error) { if (mounted.current) setFailed(true); throw error; } finally { if (mounted.current) setSaving(false); } });
  };
  const showSaved = () => void run(async () => { const result = await energyImportApi.saved(year); if (mounted.current) setSaved(result.items); });
  const reset = () => { setStep('upload'); setBatch(null); setExpanded(null); setExcluding(null); setShowExcluded(false); setFileName(''); selectedFile.current = null; setFileError(''); setRestart(false); setFailed(false); setYearConfirmation(false); if (fileInput.current) fileInput.current.value = ''; };
  const activeStep = step === 'upload' ? 0 : step === 'review' ? 1 : 2;

  return <div className={styles.page} data-prd="REQ-DATA-IMPORT" aria-busy={busy}>
    <p className={styles.serviceNotice}>本地验证版：导入数据暂仅支持在本页查看，不会更新其他业务页面。</p>
    {fileError && step !== 'upload' && <p className={styles.fileError} role="alert">{fileError}</p>}
    <ol className={styles.steps} aria-label="导入步骤">{['上传收资表', '确认导入', '导入结果'].map((label, index) => <li className={index === activeStep ? styles.active : index < activeStep ? styles.done : ''} key={label} aria-current={index === activeStep ? 'step' : undefined}><span>{index < activeStep ? '✓' : index + 1}</span><strong>{label}</strong></li>)}</ol>

    {step === 'upload' && <section className={styles.uploadPanel}>
      <div className={styles.taskIntro}><div><h2 ref={heading} tabIndex={-1}>把收资结果，直接带入系统</h2><p>上传已填写的收资表，无需再逐项录入。</p></div><div className={styles.savedDataAction}><Button disabled={busy} onClick={showSaved}>查看{year}年已导入数据</Button></div></div>
      <div className={styles.uploadWorkspace}>
        <section className={styles.uploadPrimary} data-prd="REQ-DATA-IMPORT-UPLOAD" aria-label="上传收资文件">
          <header className={styles.sectionHeading}><h3>上传收资文件</h3></header>
          <div className={styles.contextFields}><div><span>目标年度</span><YearInput picker aria-label="目标年度" value={year} onChange={setYear} disabled={busy} /></div></div>
          <p className={styles.fieldHint}>一份文件对应一个年度，请与收资表中的年度保持一致。</p>
          <div className={styles.uploadArea} onDragOver={(e) => e.preventDefault()} onDrop={(e) => { e.preventDefault(); if (!busy) selectFile(e.dataTransfer.files[0]); }}>
            <input ref={fileInput} aria-label="选择Excel文件" name="energy-import-file" autoComplete="off" type="file" accept=".xlsx" disabled={busy} onChange={(e) => { selectFile(e.target.files?.[0]); e.target.value = ''; }} />
            <div className={styles.excelFile} aria-hidden="true"><div /><b>X</b></div>
            <strong title={fileName}>{fileName || '拖拽已填写的收资表到此处'}</strong><span role="status">{busy ? '正在识别并检查文件，请稍候…' : '支持 .xlsx，选择后自动识别，确认后才保存。'}</span>
            <Button disabled={busy} onClick={() => fileInput.current?.click()}>{fileName ? '更换文件' : '上传文件'}</Button>
          </div>
          {fileError && <div><p className={styles.fileError} role="alert">{fileError}</p>{fileName && <Button disabled={busy} onClick={() => recognize()}>重新识别</Button>}</div>}
          <p className={styles.uploadHint}>只需填写本次要导入的内容，未填工作表自动跳过。</p>
          {!hasHeaderActions && <div className={styles.uploadHelpActions}><TemplateDownload /></div>}
        </section>
      </div>
    </section>}

    {step === 'review' && <section className={styles.reviewPage}>
      <div className={styles.taskIntro}><div><h2 data-prd="REQ-DATA-IMPORT-MATCH" ref={heading} tabIndex={-1}>{blockingIssues || affectedIssues.length ? '请先处理以下问题' : batch?.canCommit ? '识别完成，请确认导入' : '识别结果'}</h2><p>{batch?.company} / {year}年度</p><p title={fileName}>源文件：{fileName}</p></div><button disabled={busy} className={styles.linkButton} onClick={() => setRestart(true)}>重新选择文件</button></div>
      <div className={styles.confirmSummary} data-prd="REQ-DATA-IMPORT-VALIDATE" aria-live="polite"><strong>{counts.add > 0 && '将新增' + changeSummary('add')}{counts.add > 0 && counts.update > 0 && '；'}{counts.update > 0 && '将更新' + changeSummary('update')}{!counts.add && !counts.update && '本次没有需要保存的变更'}</strong>{counts.skipped > excludedItems.length && <span>另有 {counts.skipped - excludedItems.length} 条无需导入</span>}<span>{batch?.canCommit ? '可以导入' : '请查看下方处理结果'}</span></div>
      {blockingIssues > 0 && <details className={styles.issuePanel} open><summary>有 {blockingIssues} 项需要处理</summary><p className={styles.issueHint}>处理一处后，系统会重新核对受它影响的记录。</p>{rootIssues.length > 0 && <div className={styles.issueList}>{rootIssues.map((item) => { const affected = affectedBy(item); const restore = hasRemovedDependency(item); return <article key={item.id}><div className={styles.issueMain}><strong>{item.object}</strong><span>{item.source}</span><p>{item.issue}</p></div><div className={styles.issueAside}><button className={styles.linkButton} onClick={() => { setCategory(item.category); setLocating({ id: item.id }); }}>定位记录</button>{affected.length > 0 && <details><summary>影响 {affected.length} 条关联记录</summary><ul>{affected.map((row) => <li key={row.id}>{row.object}</li>)}</ul></details>}<Button disabled={busy} onClick={() => restore ? restoreRelated(item) : openCorrection(item)}>{restore ? '恢复所需资料' : item.conflict ? '处理数据差异' : '查看修改要求'}</Button></div></article>; })}</div>}{batchIssues.length > 0 && <div className={styles.batchIssues}><ul>{batchIssues.map((message) => <li key={message}>{message}</li>)}</ul><p>请按提示修正文件后重新选择，系统会重新识别本批数据。</p></div>}</details>}
      {!items.length && <p role="status">未识别到可导入的数据，请在模板填写真实数据后重新选择文件。</p>}
      {affectedIssues.length > 0 && rootIssues.length === 0 && <p role="status">有 {affectedIssues.length} 条记录受关联资料影响，请在对应分类查看原因并恢复所需资料。</p>}
      {unchecked.length > 0 && <p className={styles.capabilityNote}>尚未检查完整能源平衡，本次保存不代表能源已平衡。</p>}
      {counts.verify > 0 && <details className={styles.verifyNotice}><summary>{counts.verify} 条数据可先导入，之后补充核对依据</summary><ul>{effective.filter((item) => item.status === 'verify').map((item) => <li key={item.id}>{item.object}：{item.issue}</li>)}</ul></details>}
      {failed && <div className={styles.failure} role="alert"><strong>保存未完成</strong><p>本次预览和处理选择仍保留。请根据上方提示继续核对或重试；结果未知时重试不会重复保存。</p></div>}
      <div id="import-records" className={styles.reviewLayout} data-prd="REQ-DATA-IMPORT-REVIEW">
        <nav className={styles.categoryRail} data-prd="REQ-DATA-IMPORT-MATCH" aria-label="数据类型"><p className={styles.railHint}>识别数量（含已排除）</p>{sheets.map(name => <button type="button" aria-pressed={category === name} key={name} onClick={() => setCategory(name)} className={category === name ? styles.selected : ''}><span>{name}{effective.some(item => item.category === name && ['blocked', 'pending'].includes(item.status)) && <small>有问题待处理</small>}</span><b>{effective.filter(item => item.category === name).length}</b></button>)}</nav>
        <section className={styles.reviewWorkspace}><div className={styles.reviewToolbar}><div><h3>{category}</h3><span>当前显示 {visible.length} 条</span></div>{excludedItems.length > 0 && <button className={styles.linkButton} onClick={() => setShowExcluded(true)}>已排除 {excludedItems.length} 条</button>}</div>
          {visible.length > 0 && importTableGroups(category, visible).map(group => { const showStatus = group.items.some(item => !['ready', 'skipped'].includes(item.status)); const fixedCount = group.title === '运营指标' || category === '能源消费' ? 2 : 1; return <section key={group.title} className={styles.tableGroup} aria-label={group.title + '数据表'}>
            {group.title !== category && <h4>{group.title}<span className={styles.groupCount}>{group.items.length} 条</span></h4>}
            <div className={styles.tableWrap} tabIndex={0} role="region" aria-label={group.title + "数据滚动区"}><table className={styles.businessTable} style={{ minWidth: group.columns.reduce((total, column) => total + column.width, showStatus ? 390 : 300) }}><caption className={styles.srOnly}>{group.title}导入数据</caption><colgroup>{group.columns.map(column => <col key={column.label} style={{width:column.width}} />)}<col style={{width:80}} />{showStatus && <col style={{width:90}} />}<col style={{width:220}} /></colgroup><thead><tr>{group.columns.map((column, index) => <th key={column.label} scope="col" style={index < fixedCount ? { left: index ? group.columns[0].width : 0 } : undefined} className={[column.numeric ? styles.numericCell : '', index < fixedCount ? styles.identityCell : '', index === 1 && fixedCount === 2 ? styles.secondaryIdentity : ''].join(' ')}>{column.label}</th>)}<th scope="col">导入方式</th>{showStatus && <th scope="col" className={styles.stateCell}>状态</th>}<th scope="col" className={styles.actionsCell}>操作</th></tr></thead><tbody>{group.items.map(item => <ImportRow key={item.id} item={item} columns={group.columns} fixedCount={fixedCount} canResolve={Boolean(item.conflict) && !hasIssueEntry(item)} showStatus={showStatus} onToggle={() => item.conflict && !hasIssueEntry(item) ? openCorrection(item) : setExpanded(item.id)} onRemove={() => toggleImport(item)} busy={busy} />)}</tbody></table></div>
          </section>; })}
          {!visible.length && <div className={styles.empty}><strong>{effective.some(item => item.category === category) ? '本类数据已全部排除' : '本次未填写' + category}</strong></div>}
          {visible.some(item => item.data) && <p className={styles.tableHint}>列表显示本次采用结果，含保留的系统值。月份不齐且无年度补录时，年度采用值仅为已有月份累计；建筑面积不按月累加。</p>}
        </section>
      </div>
      <footer className={styles.reviewFooter} data-prd="REQ-DATA-IMPORT-CONFIRM"><div><span className={styles.saveScope}>{counts.add > 0 && '新增' + changeSummary('add')}{counts.add > 0 && counts.update > 0 && ' · '}{counts.update > 0 && '更新' + changeSummary('update')}{excludedItems.length > 0 && ` · 已排除 ${excludedItems.length}`}{counts.skipped > excludedItems.length && ` · 无需导入 ${counts.skipped - excludedItems.length}`}</span><strong>{canConfirm ? '确认后保存本批新增和更新数据' : blockingIssues ? `还有 ${blockingIssues} 个问题未处理` : affectedIssues.length ? '请先处理受影响记录的上游问题' : !removed.length && items.length > 0 && counts.skipped === items.length ? '本次数据与系统一致，无需更新' : '本次没有可提交的变更'}</strong></div><Button primary disabled={!canConfirm} onClick={submit}>{saving ? '正在导入…' : busy ? '正在核对…' : '确认并导入'}</Button></footer>
    </section>}

    {step === 'result' && <section className={styles.resultPanel} data-prd="REQ-DATA-IMPORT-CONFIRM"><div className={styles.resultIcon} aria-hidden="true">✓</div><h2 ref={heading} tabIndex={-1}>导入完成</h2><p className={styles.resultSummary}>已{resultChanges}。</p>
      <p>{batch?.company} · {year}年度 · {fileName}</p>
      {(unchangedItems.length > 0 || retainedItems.length > 0 || excludedItems.length > 0) && <div className={styles.resultNotes}>{unchangedItems.length > 0 && <p>{rowSummary(unchangedItems)}与已有数据相同，无需更新。</p>}{retainedItems.length > 0 && <p>{rowSummary(retainedItems)}已按选择保留原值，本次未更新。</p>}{excludedItems.length > 0 && <p>本次未导入{rowSummary(excludedItems)}。</p>}</div>}
      {counts.verify > 0 && <div className={styles.verifyNotice}><strong>{counts.verify} 条数据需要补充资料</strong><ul>{effective.filter((item) => item.status === 'verify').map((item) => <li key={item.id}>{item.object}：{item.issue}</li>)}</ul><span>请在收资表中补齐上述资料后重新上传。</span></div>}
      {unchecked.length > 0 && <p className={styles.resultNote}>导入完成不代表能源收支已平衡。</p>}
      <div className={styles.resultActions}><Button primary disabled={busy} onClick={showSaved}>查看{year}年已导入数据</Button><Button disabled={busy} onClick={reset}>继续导入</Button></div>
    </section>}

    {showExcluded && excludedItems.length > 0 && <ImportDialog title="本次已排除的数据" onClose={() => setShowExcluded(false)}><div className={styles.modalContent}><p>以下数据不会在本次导入中保存，可恢复后重新核对。</p><div className={styles.tableWrap} tabIndex={0} role="region" aria-label="已排除数据滚动区"><table className={styles.businessTable} style={{minWidth:540}}><caption className={styles.srOnly}>本次已排除的数据</caption><colgroup><col style={{width:150}} /><col /><col style={{width:100}} /></colgroup><thead><tr><th scope="col">数据类型</th><th scope="col">名称</th><th scope="col">操作</th></tr></thead><tbody>{excludedItems.map(item => <tr key={item.id}><td>{item.category}</td><td><span className={styles.singleValue} title={item.object}>{item.object}</span></td><td><button disabled={busy} className={styles.linkButton} onClick={() => toggleImport(item)}>恢复导入</button></td></tr>)}</tbody></table></div></div></ImportDialog>}
    {expandedItem && <ImportDialog wide title="导入数据详情" onClose={() => setExpanded(null)} footer={<Button onClick={() => setExpanded(null)}>关闭</Button>}><div className={styles.modalContent}><dl className={styles.fieldDetails}><div><dt>工作表</dt><dd>{expandedItem.category}</dd></div><div><dt>原表行号</dt><dd>{expandedItem.source.match(/第(\d+)行/)?.[1] ?? '—'}</dd></div>{expandedItem.fields.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value || '未填写'}</dd></div>)}</dl>{expandedItem.data && <PeriodPreview item={expandedItem} original={original.find(item => item.id === expandedItem.id)!} />}{expandedItem.issue && <p>{expandedItem.issue}</p>}</div></ImportDialog>}
    {yearConfirmation && <ImportDialog title="确认文件年度" onClose={() => { if (!busy) setYearConfirmation(false); }} footer={<><Button disabled={busy} onClick={() => setYearConfirmation(false)}>取消</Button><Button primary disabled={busy} onClick={() => recognize(true)}>按{year}年识别</Button></>}><p>文件未填写年度，本批是否按页面选择的{year}年导入？</p></ImportDialog>}
    {saved !== null && <ImportDialog wide title={year + '年已导入数据'} onClose={() => setSaved(null)} footer={<Button onClick={() => setSaved(null)}>关闭</Button>}><SavedImportRecords items={saved} /></ImportDialog>}

    {restart && <ImportDialog title="重新选择文件？" onClose={() => setRestart(false)} footer={<><Button onClick={() => setRestart(false)}>继续核对</Button><Button danger onClick={reset}>放弃预览并重新选择</Button></>}><p>当前识别结果和修正会清除，原文件及业务台账不会改变。</p></ImportDialog>}
    {excluding && <ImportDialog returnFocus={exclusionTrigger} title="本次不导入这条数据？" onClose={() => { if (!busy) setExcluding(null); }} footer={<><Button disabled={busy} onClick={() => setExcluding(null)}>保留导入</Button><Button danger disabled={busy} onClick={() => { if (!batch) return; void run(async () => { await revise({ ...batch.decisions, excluded: [...removed, excluding.id] }); if (mounted.current) setExcluding(null); }); }}>仍设为不导入</Button></>}><p>「{excluding.object}」被 {exclusionImpact.length} 条数据引用。以下为排除后的核对结果，尚未应用本次选择。</p><ul className={styles.exclusionImpact}>{exclusionImpact.map(item => { const next = exclusionPreview?.items.find(row => row.id === item.id); return <li key={item.id}><small>{item.category}</small><strong>{item.object}</strong><span>{next?.status === 'blocked' || next?.status === 'pending' ? '不能继续导入' : next?.action === 'skip' ? '无需导入' : next?.status === 'verify' ? '可先导入，之后补充依据' : '可继续导入'}</span>{next?.issue && <p>{next.issue}</p>}</li>; })}</ul>{Boolean(exclusionPreview?.requirements.length) && <div className={styles.batchIssues}><strong>排除后仍需处理的批次问题</strong><ul>{exclusionPreview!.requirements.map(message => <li key={message}>{message}</li>)}</ul></div>}<p>仅影响本批，不删除已有数据，可恢复导入。</p></ImportDialog>}
    {editing && <ImportDialog wide title={editing.conflict ? '处理数据差异' : '查看修改要求'} onClose={() => { if (!busy) setEditing(null); }} footer={editing.conflict ? <><Button disabled={busy} onClick={() => setEditing(null)}>取消</Button><Button primary disabled={busy} onClick={saveCorrection}>保存并重新核对</Button></> : <Button onClick={() => setEditing(null)}>我知道了</Button>}>
      <div className={styles.modalContent}><strong>{editing.object}</strong><p>{editing.source}</p><p>{editing.issue}</p>
      {editing.data && <PeriodPreview item={editing} original={original.find((item) => item.id === editing.id)!} />}
      {attributeDifferences.length > 0 && <div className={styles.tableWrap}><table><thead><tr><th>字段</th><th>系统已有</th><th>本次文件</th></tr></thead><tbody>{attributeDifferences.map(([name, value]) => <tr key={name}><td>{name}</td><td>{editing.systemFields?.find(([key]) => key === name)?.[1] || '未填写'}</td><td>{value}</td></tr>)}</tbody></table></div>}
      {editing.conflict ? <><p>{editing.data?.annualOnly ? '本条记录只处理年度建筑面积。' : '此选择应用于本条的所有差异字段和月份。文件空白保留已有值；新增月份仍会导入。需要分别处理不同月份时，请先修正文件再上传。'}</p><fieldset disabled={busy}><legend>本条记录差异处理方式</legend><label><input type="radio" name="conflict" checked={choice === 'file'} onChange={() => setChoice('file')} />采用本次文件差异值</label><label><input type="radio" name="conflict" checked={choice === 'system'} onChange={() => setChoice('system')} />保留系统差异值</label></fieldset></> : <p>请到{editing.source}修正文件后重新上传。如本条不需要导入，可以返回列表选择“本次不导入”。</p>}
      {correctionError && <p role="alert" className={styles.fileError}>{correctionError}</p>}</div>
      {fileError && <p role="alert" className={styles.fileError}>{fileError}</p>}
    </ImportDialog>}
    {dataRouter && <NavigationGuard dirty={dirty || busy} busy={busy} />}
  </div>;
}

function SavedImportRecords({ items }: { items: SavedImportItem[] }) {
  const [category, setCategory] = useState<Category>(() => sheets.find(name => items.some(item => item.category === name)) ?? sheets[0]);
  const [showSource, setShowSource] = useState(false);
  const [expandedKey, setExpandedKey] = useState<string | null>(null);
  const id = useId();
  const visible = items.filter(item => item.category === category);
  const groups = importTableGroups(category, visible);
  const field = (label: string, key = label, width = 150): ImportColumn => ({ label, width, value: item => item.attributes[key] ?? '—' });
  const numericLabels = ['单位', '本次采用月数', '采用月份合计', '年度采用值'];
  const sourceColumns: ImportColumn[] = showSource ? [
    { label: '源文件', width: 260, value: item => (item as SavedImportItem).fileName },
    { label: '原表位置', width: 180, value: item => item.source },
    { label: '保存时间', width: 190, value: item => new Date((item as SavedImportItem).savedAt).toLocaleString('zh-CN') },
    { label: '操作者', width: 140, value: item => (item as SavedImportItem).actor },
  ] : [];
  return <div className={styles.savedRecords}>
    <div className={styles.savedSummary}><p>本地验证企业 · {rowSummary(items)}</p><label className={styles.sourceToggle}><input type="checkbox" checked={showSource} onChange={event => setShowSource(event.target.checked)} />显示来源信息</label></div>
    <div className={`${styles.reviewLayout} ${styles.savedLayout}`}>
      <nav className={styles.categoryRail} aria-label="已导入数据类型">{sheets.map(name => <button type="button" key={name} aria-pressed={category === name} className={category === name ? styles.selected : ''} onClick={() => { setCategory(name); setExpandedKey(null); }}><span>{name}</span><b>{items.filter(item => item.category === name).length}</b></button>)}</nav>
      <section className={styles.reviewWorkspace} aria-label={category + '已导入数据'}>
        <div className={styles.reviewToolbar}><div><h3>{category}</h3><span>{rowSummary(visible)}</span></div></div>
        {visible.length ? groups.map(group => {
          const annualOnly = group.items.every(item => item.data?.annualOnly);
          const columns: ImportColumn[] = group.columns.filter(column => !numericLabels.includes(column.label));
          if (category === '用能单元') columns.splice(1, 0, field('层级', '层级', 140));
          if (group.items.some(item => item.data)) {
            columns.push({ label: '单位', width: 90, value: item => item.data?.unit ?? '—' });
            if (!annualOnly) columns.push(
              { label: '已填月份数', width: 110, numeric: true, value: item => item.data?.annualOnly ? '—' : item.data?.months.filter(value => value !== null).length ?? '—' },
              { label: '月份合计', width: 140, numeric: true, value: item => {
                const values = item.data?.months.filter((value): value is number => value !== null) ?? [];
                return !item.data || item.data.annualOnly || !values.length ? '—' : numberText(sumImportAmounts(values));
              } },
            );
            columns.push({ label: '年度值', width: 140, numeric: true, value: item => item.data ? annualValue(item) === null ? '—' : numberText(annualValue(item)!) : '—' });
          }
          const hasMonths = group.items.some(item => item.data && !item.data.annualOnly);
          const hasIssue = group.items.some(item => item.issue);
          if (hasIssue) columns.push({ label: '待补充事项', width: 260, value: item => item.issue ?? '—' });
          columns.push(...sourceColumns);
          const count = columns.length + (hasMonths ? 1 : 0);
          return <section key={group.title} className={styles.tableGroup} aria-label={group.title + '已保存数据表'}>
            {group.title !== category && <h4>{group.title}<span className={styles.groupCount}>{rowSummary(group.items)}</span></h4>}
            <div className={styles.tableWrap} tabIndex={0} role="region" aria-label={group.title + '已保存数据滚动区'}>
              <table className={styles.savedTable}><caption className={styles.srOnly}>{group.title}已导入数据</caption><colgroup>{columns.map(column => <col key={column.label} style={{ width: column.width }} />)}{hasMonths && <col style={{ width: 100 }} />}</colgroup>
                <thead><tr>{columns.map(column => <th key={column.label} scope="col" className={column.numeric ? styles.numericCell : undefined}>{column.label}</th>)}{hasMonths && <th scope="col">月度数据</th>}</tr></thead>
                <tbody>{group.items.map(item => {
                  const open = expandedKey === item.key;
                  const detailId = id + '-' + encodeURIComponent(item.key);
                  return <Fragment key={item.key}><tr>{columns.map(column => { const value = column.value(item); return <td key={column.label} className={column.numeric ? styles.numericCell : undefined}>{value === '' ? '—' : String(value)}</td>; })}{hasMonths && <td>{item.data && !item.data.annualOnly ? <button type="button" className={styles.linkButton} aria-expanded={open} aria-controls={open ? detailId : undefined} aria-label={(open ? '收起' : '查看') + item.object + '月度数据'} onClick={() => setExpandedKey(open ? null : item.key)}>{open ? '收起' : '查看'}</button> : '—'}</td>}</tr>
                    {open && item.data && !item.data.annualOnly && <tr className={styles.savedDetailRow}><td colSpan={count}><div id={detailId}><PeriodPreview item={item} original={item} saved /></div></td></tr>}
                  </Fragment>;
                })}</tbody>
              </table>
            </div>
          </section>;
        }) : <div className={styles.empty}><strong>{items.length ? '该年度尚未导入' + category : '该年度尚无已保存的导入数据。'}</strong></div>}
        {visible.some(item => item.data && !item.data.annualOnly) && <p className={styles.tableHint}>月份不齐且无年度补录时，年度值仅为已填月份合计；未填写与0分别保留。</p>}
        {visible.some(item => item.uncheckedRules?.length) && <p className={styles.tableHint}>导入完成不代表能源收支已平衡。</p>}
      </section>
    </div>
  </div>;
}

function PeriodPreview({ item, original, saved = false }: { item: Item; original: Item; saved?: boolean }) {
  const data = item.data!;
  const originalData = original.data!;
  const rows: { label: string; values: (number | null)[] }[] = [{ label: saved ? '已保存' : '原文件', values: originalData.months }];
  if (data.systemMonths && !saved) rows.push({ label: '系统已有', values: data.systemMonths });
  if (!saved && !data.annualOnly && item.action !== 'skip' && item.status !== 'pending' && (data !== originalData || data.systemMonths)) rows.push({ label: '本次采用', values: adoptedMonths(item) });
  const filled = originalData.months.filter((value): value is number => value !== null);
  const adopted = annualValue(item);
  const amount = (value: number | null | undefined) => value === null || value === undefined ? '未填写' : numberText(value) + ' ' + data.unit;
  const adoptedText = !saved && item.action === 'skip' ? '本次不导入' : item.status === 'pending' ? '待确认' : item.status === 'blocked' ? '需先处理问题' : amount(adopted);
  const hasSystem = !saved && (Boolean(data.systemMonths) || data.systemAnnual !== undefined);
  const systemAnnualText = data.systemAnnual === undefined ? '请重新上传文件核对' : amount(data.systemAnnual);
  if (data.annualOnly) return <section className={styles.periodPreview} aria-label={item.object + '年度面积明细'}>
    <div className={styles.previewHeading}><strong>年度建筑面积</strong><span>单位：{data.unit}</span></div>
    <dl className={styles.annualValues}>
      {hasSystem && <div><dt>系统年度面积</dt><dd>{systemAnnualText}</dd></div>}
      <div><dt>{saved ? '已保存年度面积' : '文件年度面积'}</dt><dd>{amount(originalData.annual)}</dd></div>
      {!saved && <div><dt>年度采用值</dt><dd>{adoptedText}</dd></div>}
    </dl>
    <p className={styles.previewHint}>建筑面积按年度记录，不按月份累加。</p>
  </section>;
  return <section className={styles.periodPreview} aria-label={item.object + '月度与年度明细'}>
    <div className={styles.previewHeading}><strong>{data.annualOnly ? '年度建筑面积与月份引用' : '1—12月数据'}</strong><span>单位：{data.unit}{!data.annualOnly && (saved ? ' · 已保存 ' : ' · 文件已填 ') + filled.length + ' 个月'}</span></div>
    {data.annualOnly && <p className={styles.previewHint}>各月引用同一个年度面积，仅用于展示，不算逐月填报，也不累加为12倍。</p>}
    <div className={styles.monthScroll} role="region" aria-label={item.object + '各月数值'} tabIndex={0}><table className={styles.monthTable}><caption className={styles.srOnly}>{item.object}，1至12月，单位{data.unit}</caption><thead><tr><th scope="col">数值来源</th>{Array.from({ length: 12 }, (_, month) => <th key={month} scope="col">{month + 1}月</th>)}</tr></thead><tbody>{rows.map((row) => <tr key={row.label}><th scope="row">{row.label}</th>{row.values.map((value, month) => <td key={month} className={value === null ? styles.emptyValue : data.annualOnly ? styles.referenceValue : undefined}>{value === null ? '未填写' : numberText(value)}</td>)}</tr>)}</tbody></table></div>
    <dl className={`${styles.annualValues} ${hasSystem ? styles.annualWithSystem : ''}`}><div><dt>{saved ? '已保存月份合计' : '文件已填月份合计'}</dt><dd>{amount(filled.length ? sumImportAmounts(filled) : null)}</dd></div>{hasSystem && <div><dt>系统年度补录值</dt><dd>{systemAnnualText}</dd></div>}<div><dt>{saved ? '已保存年度补录值' : '文件年度补录值'}</dt><dd>{amount(originalData.annual)}</dd></div><div><dt>{saved ? '已保存年度值' : '年度采用值'}</dt><dd>{adoptedText}</dd></div></dl>
    {!data.annualOnly && <p className={styles.previewHint}>{!saved && data.systemMonths ? '文件空白保留系统数值；文件中的0是明确数值，只有确认采用后才会更新。' : '“未填写”表示没有填报；0表示明确填报为零。'}{filled.length < 12 && data.annual === undefined && ' 当前年度值仅为已有月份合计，不代表已填齐全年。'}{data.annual !== undefined && ' 年度补录值不会分摊到未填写的月份。'}</p>}
  </section>;
}

function ImportRow({ item, columns, fixedCount, canResolve, showStatus, onToggle, onRemove, busy }: { item: Item; columns: ImportColumn[]; fixedCount: number; canResolve: boolean; showStatus: boolean; onToggle: () => void; onRemove: () => void; busy: boolean }) {
  const statusLabel = item.issueKind === 'dependency' ? '受影响' : labels[item.status];
  return <tr id={'import-row-' + item.id} tabIndex={-1} className={item.status === 'blocked' ? styles.blockedRow : item.status === 'pending' ? styles.pendingRow : undefined}>
    {columns.map((column, index) => { const value = String(column.value(item)); return <td key={column.label} style={index < fixedCount ? { left: index ? columns[0].width : 0 } : undefined} className={[column.numeric ? styles.numericCell : '', index < fixedCount ? styles.identityCell : '', index === 1 && fixedCount === 2 ? styles.secondaryIdentity : ''].join(' ')}><span className={styles.singleValue} title={value}>{value}</span></td>; })}
    <td>{actionLabels[item.action]}</td>
    {showStatus && <td className={styles.stateCell}>{!['ready', 'skipped'].includes(item.status) ? <Tag tone={item.issueKind === 'dependency' ? 'orange' : tones[item.status]}>{statusLabel}</Tag> : '—'}</td>}
    <td className={styles.actionsCell}><div className={styles.rowActions}><button disabled={busy && item.conflict} onClick={onToggle}>{canResolve ? '查看并处理差异' : '查看数据'}</button>{item.action !== 'skip' && <button disabled={busy} onClick={onRemove}>本次不导入</button>}</div></td>
  </tr>;
}
