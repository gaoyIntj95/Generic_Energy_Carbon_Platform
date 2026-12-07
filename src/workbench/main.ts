import initialVersion from 'virtual:workbench-source';
import { prdFile, requirementDocument, boundRequirementSection, requirementForLocation, requirements, sharedRequirements, resolveRequirementPath, validPagePath, validateRequirements } from './requirements';
import { readingTarget, type AssistantReading } from './reading';
import { renderMarkdown, updateCostTableIndentation } from './markdown';
import { loadSession, saveSession, type SourceVersion, type Session } from './session';
import { createDocumentEditor } from './editor';
import { sectionRange } from './documentEditing';
import './workbench.css';

const element = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const frame = element<HTMLIFrameElement>('prototype');
const chapter = element<HTMLSelectElement>('chapter');
const documentPane = element('document');
const pageRequirements = requirements.filter((item) => !item.parentId);
const documents: Record<string, string> = Object.fromEntries(Object.entries(import.meta.glob('../../docs/*.md', { query: '?raw', import: 'default', eager: true })).map(([file, text]) => [file.replace('../../', ''), String(text)]));
const storageKey = 'prototype-prd-workbench:v2:' + location.pathname;
let session: Session;
try { session = loadSession(localStorage, storageKey); } catch { session = loadSession({ getItem: () => null }, storageKey); }
let version: SourceVersion = initialVersion;
let currentPath = validPagePath(session.path) ? session.path : pageRequirements[0].path;
let selected = session.selected;
let regions: string[] = [];
let inspecting = false;
let prototypeReady = false;
let prototypeFailure = '';
let compileFailure = false;
let serverConnected = true;
let lastHeartbeat = Date.now();
let pending: { id: string; path: string; requestId: string; started: number; replace: boolean } | null = null;
let linkProblems = validateRequirements(documents);
let selectedValid = false;
let source = prdFile;
let documentMode = 'page';
let assistantView: AssistantReading = 'assistant';
let searchIndex = -1;
let toastTimer: ReturnType<typeof setTimeout>;
let initialNavigation = true;
type DocumentPosition = { referenceAnchor?: string; scrollTop?: number; assistantView?: AssistantReading };
type DocumentView = { source: string; mode: string; position: DocumentPosition };
let historyView: DocumentView | null = null;
let editing: { file: string; sectionId?: string; hash: string; editor: ReturnType<typeof createDocumentEditor> } | null = null;
let editorBusy = false;
type SyncState = { enabled: boolean; phase: string; message: string; files: string[]; job?: string };
let syncState: SyncState | null = null;
function syncRunning() { return syncState?.phase === 'running' || syncState?.phase === 'checking'; }
function renderSync(state: SyncState) {
  syncState = state;
  element('syncBar').hidden = !import.meta.env.DEV;
  element('syncSummary').textContent = !state.enabled ? '自动同步已暂停' : state.phase === 'running' ? 'AI 正在同步…' : state.phase === 'checking' ? '正在检查同步结果…' : state.phase === 'done' ? 'AI 已完成本次同步' : ['failed', 'conflict'].includes(state.phase) ? '同步未完成' : '双向自动同步已开启';
  element('syncMessage').textContent = state.message;
  element('syncFiles').textContent = state.files.length ? '本次文件：' + state.files.join('、') : '保存 PRD 或修改原型源码后，自动调用本机 Codex。原型中的演示数据操作不触发同步。';
  element('syncJob').textContent = state.job ? '任务资料：' + state.job : '';
  element('toggleSync').textContent = state.enabled ? '暂停自动同步' : '恢复自动同步';
  element('retrySync').hidden = !['failed', 'conflict'].includes(state.phase);
  refreshEditorActions();
}
async function updateSync(action?: string) {
  if (!import.meta.env.DEV) return;
  try {
    const response = await fetch(import.meta.env.BASE_URL + '__workbench/sync' + (action ? '?action=' + action : ''), { method: action ? 'POST' : 'GET', headers: action ? { 'X-Workbench-Action': 'sync' } : {} });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error);
    renderSync(result);
  } catch { element('syncBar').hidden = false; element('syncSummary').textContent = '自动同步服务未连接，请检查本地开发服务。'; }
}

function downloadFile(name: string, content: string) {
  const url = URL.createObjectURL(new Blob([content], { type: 'text/markdown;charset=utf-8' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
function refreshEditorActions() {
  const available = import.meta.env.DEV && !version.published && source === requirementDocument(selected) && selectedValid;
  element<HTMLButtonElement>('editDocument').disabled = !available || editorBusy || syncRunning();
  element('editDocument').title = !available ? '仅本地开发入口的绑定需求正文支持编辑；参考资料和固定版本只读'
    : syncRunning() ? 'AI 正在同步，请等待完成后编辑正文' : editorBusy ? '正在读取或保存正文，请稍候' : '直接修订当前正文并保存到项目文件';
  element('editDocument').hidden = Boolean(editing);
  element('editorActions').hidden = !editing;
  element('editorMessage').hidden = !editing;
  element('document').classList.toggle('is-editing', Boolean(editing));
  for (const id of ['documentSource', 'documentMode', 'outline', 'search', 'searchNext', 'inspect', 'download', 'downloadPage']) {
    const control = element<HTMLButtonElement>(id);
    if (editing) control.disabled = true;
    else if (!['inspect', 'download', 'downloadPage'].includes(id)) control.disabled = false;
  }
  element<HTMLButtonElement>('saveDocument').disabled = editorBusy || syncRunning() || Boolean(editing?.editor.loading());
  element<HTMLButtonElement>('cancelEdit').disabled = editorBusy;
  element<HTMLButtonElement>('backupEdit').disabled = editorBusy;
  element('saveDocument').textContent = editorBusy ? '保存中…' : '保存正文';
  element('editState').textContent = editing?.editor.dirty() ? '未保存' : '编辑中';
}
async function documentRequest(method: 'GET' | 'POST', file: string, body?: object) {
  const response = await fetch(import.meta.env.BASE_URL + '__workbench/document?file=' + encodeURIComponent(file), {
    method, headers: method === 'POST' ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined,
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error ?? '读取或保存失败，请检查本地服务后重试。');
  return data as { text: string; hash: string };
}
async function beginEdit() {
  if (editing || editorBusy) return;
  editorBusy = true;
  chapter.disabled = true;
  refreshEditorActions();
  const file = source;
  const id = selected;
  const mode = documentMode;
  const view = assistantView;
  const { sectionId } = readingTarget(id, mode, view, file);
  try {
    const result = await documentRequest('GET', file);
    if (source !== file || selected !== id || documentMode !== mode || assistantView !== view) throw new Error('阅读位置已变化，请重新点击编辑。');
    documents[file] = result.text;
    const range = sectionId ? sectionRange(result.text, sectionId) : { start: 0, end: result.text.length };
    inspecting = false;
    updateInspect();
    const scroll = documentPane.scrollTop;
    const editor = createDocumentEditor(documentPane, result.text.slice(range.start, range.end), file, () => {
      updateCostTableIndentation(documentPane);
      refreshEditorActions();
    });
    editing = { file, sectionId, hash: result.hash, editor };
    updateCostTableIndentation(documentPane);
    documentPane.scrollTop = scroll;
    element('editorTarget').textContent = '正在编辑：' + (sectionId ? readable(sectionId) : '整份需求文档');
    element('editorMessage').textContent = syncState?.enabled === false
      ? '点击正文即可修改。保存写入当前章节；自动同步已暂停，原型不会因此自动改写。'
      : '点击正文即可修改，图片下方可替换或删除。保存后自动调用 AI 调整原型；同步结果会在上方显示。';
    documentPane.querySelector<HTMLElement>('[contenteditable="true"]')?.focus({ preventScroll: true });
  } catch (error) { toast(error instanceof Error ? error.message : '无法开始编辑。'); renderDocument(); }
  finally { editorBusy = false; refreshHealth(); }
}
function finishEdit() {
  editing = null;
  refreshHealth();
  const scroll = documentPane.scrollTop;
  renderDocument();
  documentPane.scrollTop = scroll;
  element('editDocument').focus();
  // Restore the selected prototype after browsing it during document editing.
  send({ type: 'select', id: selected, path: currentPath, requestId: crypto.randomUUID() });
}
async function saveDocument() {
  if (!editing || editorBusy || editing.editor.loading()) return;
  try {
    const content = editing.editor.markdown();
    editorBusy = true;
    refreshEditorActions();
    documentPane.inert = true;
    const result = await documentRequest('POST', editing.file, { file: editing.file, baseHash: editing.hash, content, sectionId: editing.sectionId, images: editing.editor.images() });
    documents[editing.file] = result.text;
    linkProblems = validateRequirements(documents);
    finishEdit();
    toast('正文已保存到项目 PRD。');
  } catch (error) {
    element('editorMessage').textContent = error instanceof Error ? error.message : '保存失败，编辑内容仍保留，请重试或下载备份。';
    element('editorMessage').focus();
  } finally { editorBusy = false; documentPane.inert = false; refreshHealth(); }
}

element('editDocument').onclick = () => { void beginEdit(); };
element('toggleSync').onclick = () => { void updateSync(syncState?.enabled ? 'pause' : 'resume'); };
element('retrySync').onclick = () => { void updateSync('retry'); };
void updateSync();
element('saveDocument').onclick = () => { void saveDocument(); };
element('cancelEdit').onclick = () => {
  if (editing?.editor.dirty() && !confirm('放弃尚未保存的正文修改？需要保留时，请先下载编辑备份。')) return;
  finishEdit();
};
element('backupEdit').onclick = () => {
  try { if (editing) downloadFile('PRD-未保存编辑.md', editing.editor.markdown()); }
  catch (error) { toast(error instanceof Error ? error.message : '备份失败。'); }
};
documentPane.addEventListener('keydown', (event) => {
  if (editing && (event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') { event.preventDefault(); void saveDocument(); }
});

function toast(message: string) {
  element('toast').textContent = message;
  element('toast').hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { element('toast').hidden = true; }, 5000);
}
function persist() {
  session.path = currentPath;
  session.selected = selected;
  let saved = false;
  try { saved = saveSession(localStorage, storageKey, session); } catch { /* Keep in-memory drafts available for export. */ }
  if (!saved) toast('本机偏好保存失败，下次打开可能无法恢复位置。');
}
function send(message: object) { frame.contentWindow?.postMessage({ source: 'prd-workbench', ...message }, location.origin); }
function pageId(id: string) { const item = requirements.find((requirement) => requirement.id === id); return item?.parentId ?? item?.id; }
function matchesPath(id: string, path: string) {
  const url = new URL(path, location.origin);
  return pageId(id) === requirementForLocation(url.pathname, url.search)?.id;
}
function readable(id: string) { return [...requirements, ...sharedRequirements].find((item) => item.id === id)?.title ?? id; }
function appUrl(path: string) {
  if (import.meta.env.DEV) return new URL(import.meta.env.BASE_URL + path.slice(1), location.origin).href;
  const url = new URL('./index.html', location.href);
  url.hash = path;
  return url.href;
}

function updateDocumentBack() {
  const button = element<HTMLButtonElement>('backToDocument');
  const position: DocumentPosition | null = history.state;
  button.hidden = position?.referenceAnchor === undefined;
  button.disabled = Boolean(editing || pending) || editorBusy;
}
function refreshHealth() {
  element('prototypeStatus').textContent = '原型：' + (prototypeFailure ? '加载或运行异常' : pending ? '切换中' : prototypeReady ? '可交互' : '连接中');
  element('documentStatus').textContent = '文档：' + (selectedValid ? '已读取' : '当前关联不可用');
  element('linkStatus').textContent = '关联：' + (linkProblems.length ? `${linkProblems.length} 处断链` : selectedValid && prototypeReady ? '文档与页面映射有效' : '等待确认');
  element('status').textContent = !serverConnected ? '本地服务已断开' : version.published ? '固定版本 · 只读' : '本地编辑';
  element('sourceVersion').textContent = '查看原型，阅读与修订需求正文';
  element('sourceDetails').textContent = `${version.version} · 前端 ${version.prototypeDigest.slice(0, 7)} / 文档 ${version.prdDigest.slice(0, 7)}`;
  element('prototypeError').hidden = !prototypeFailure;
  element('prototypeErrorText').textContent = prototypeFailure;
  element('inspect').toggleAttribute('disabled', !prototypeReady || Boolean(prototypeFailure));
  chapter.disabled = Boolean(pending) || Boolean(editing) || editorBusy;
  element('download').toggleAttribute('disabled', !selectedValid);
  element('downloadPage').toggleAttribute('disabled', !selectedValid);
  refreshEditorActions();
  updateDocumentBack();
  element('linkProblems').hidden = !linkProblems.length;
  element('linkProblemTitle').textContent = `发现 ${linkProblems.length} 处需求关联问题`;
  element('linkProblemList').replaceChildren();
  linkProblems.forEach((problem) => { const item = document.createElement('li'); item.textContent = problem; element('linkProblemList').append(item); });
}
function writeUrl(replace = false, position?: DocumentPosition) {
  const url = new URL(location.href);
  url.searchParams.set('page', currentPath);
  url.searchParams.set('req', selected);
  if (documentMode === 'full') url.searchParams.set('source', source); else url.searchParams.delete('source');
  if (documentMode === 'full') url.searchParams.set('view', 'full'); else url.searchParams.delete('view');
  url.searchParams.delete('assistantView');
  if (position || url.href !== location.href) history[replace ? 'replaceState' : 'pushState'](position ?? {}, '', url);
  updateDocumentBack();
}
function saveDocumentPosition() {
  writeUrl(true, { ...history.state, scrollTop: documentPane.scrollTop, assistantView });
}
function renderDocument(scrollToSelected = false, position?: DocumentPosition) {
  if (editing) return;
  try {
    try {
      boundRequirementSection(documents, selected);
      boundRequirementSection(documents, pageId(selected)!);
      selectedValid = matchesPath(selected, currentPath);
    } catch { selectedValid = false; }
    if (documentMode === 'page') {
      source = requirementDocument(selected);
      boundRequirementSection(documents, selected);
      boundRequirementSection(documents, pageId(selected)!);
    }
    const target = readingTarget(selected, documentMode, assistantView, source);
    const text = target.sectionId ? boundRequirementSection(documents, target.sectionId) : documents[target.file];
    if (typeof text !== 'string') throw new Error('当前文档不可用：' + source);
    element<HTMLSelectElement>('documentSource').value = source;
    element<HTMLSelectElement>('documentMode').value = documentMode;
    documentPane.innerHTML = renderMarkdown(text, source, import.meta.env.DEV ? import.meta.env.BASE_URL : './');
    updateCostTableIndentation(documentPane);
    documentPane.querySelectorAll<HTMLElement>('[data-requirement]').forEach((heading) => {
      heading.classList.toggle('selected', heading.dataset.requirement === selected);
      if (!requirements.some((item) => item.id === heading.dataset.requirement)) heading.removeAttribute('tabindex');
    });
    const outline = element<HTMLSelectElement>('outline');
    outline.replaceChildren(new Option('章节目录', ''));
    [...documentPane.querySelectorAll<HTMLElement>('h1,h2,h3,h4,h5,h6')].forEach((heading, index) => {
      if (!heading.id) heading.id = 'wb-heading-' + index;
      outline.add(new Option(heading.textContent ?? '', heading.id));
    });
    const anchor = position?.referenceAnchor && document.getElementById(position.referenceAnchor);
    if (position?.scrollTop !== undefined) documentPane.scrollTop = position.scrollTop;
    else if (anchor && documentPane.contains(anchor)) anchor.scrollIntoView({ block: 'start' });
    else if (scrollToSelected && source === requirementDocument(selected)) document.getElementById(target.sectionId ?? selected)?.scrollIntoView({ block: 'start' });
    else documentPane.scrollTop = 0;
    searchIndex = -1;
    searchDocument(false);
  } catch (error) {
    selectedValid = false;
    documentPane.textContent = error instanceof Error ? error.message : '需求文档读取失败';
    element<HTMLSelectElement>('outline').replaceChildren(new Option('章节目录', ''));
  }
  element('requirementId').textContent = selected;
  chapter.value = pageId(selected) ?? '';
  updateSelectionInfo();
  refreshHealth();
}
function restoreDocumentView(view: DocumentView, scrollToSelected = false) {
  source = view.source;
  documentMode = view.mode;
  assistantView = view.position.assistantView ?? 'assistant';
  renderDocument(scrollToSelected, view.position);
}
function updateSelectionInfo() {
  const message = selectedValid ? `${readable(selected)} ? ${source === requirementDocument(selected) ? '??????' : '???? ? ??????????????'}${inspecting && !regions.includes(selected) ? ' ? ????????????' : ''}` : '????????????????';
  if (element('selectionInfo').textContent !== message) element('selectionInfo').textContent = message;
}
function commitSelection(id: string, path: string, replace = false) {
  if (!requirements.some((item) => item.id === id) || !validPagePath(path) || !matchesPath(id, path)) return;
  if (editing) return;
  const changed = id !== selected || path !== currentPath;
  selected = id;
  currentPath = path;
  if (changed) { source = requirementDocument(id); documentMode = 'page'; assistantView = 'assistant'; }
  pending = null;
  prototypeReady = true;
  prototypeFailure = '';
  const view = historyView;
  historyView = null;
  const previousScroll = documentPane.scrollTop;
  const scrollToSelected = Boolean(requirements.find((item) => item.id === id)?.parentId);
  if (view) restoreDocumentView(view, scrollToSelected);
  else {
    renderDocument(scrollToSelected);
    if (!changed) documentPane.scrollTop = previousScroll;
  }
  element<HTMLAnchorElement>('openPrototype').href = appUrl(currentPath);
  persist();
  writeUrl(replace || initialNavigation);
  initialNavigation = false;
}
function navigateTo(id: string, pathOverride?: string, replace = false) {
  if (editing) { toast('请先保存或取消正文编辑，再切换需求。'); return; }
  try {
    boundRequirementSection(documents, id);
    const path = pathOverride ?? (matchesPath(id, currentPath) ? currentPath : resolveRequirementPath(id, currentPath));
    if (!validPagePath(path) || !matchesPath(id, path)) throw new Error('该位置与需求不对应，请重新选择。');
    if (!prototypeReady || prototypeFailure) throw new Error('请先重新连接原型。');
    pending = { id, path, requestId: crypto.randomUUID(), started: Date.now(), replace };
    refreshHealth();
    send({ type: 'select', id, path, requestId: pending.requestId });
  } catch (error) {
    historyView = null;
    chapter.value = pageId(selected) ?? '';
    toast(error instanceof Error ? error.message : String(error));
    refreshHealth();
  }
}
function fitPrototype() {
  const wrap = frame.parentElement!;
  if (!wrap.clientWidth || !wrap.clientHeight) return;
  const natural = Math.max(1280, Number(frame.dataset.contentWidth) || 1600);
  const scale = session.scale === 'fit' ? Math.min(1, wrap.clientWidth / natural) : Number(session.scale);
  document.documentElement.style.setProperty('--prototype-scale', String(scale));
  frame.style.width = `${wrap.clientWidth / scale}px`;
  frame.style.height = `${wrap.clientHeight / scale}px`;
}
function receiveContext(message: { conditions?: string[]; contentWidth?: number; regions?: string[] }) {
  if (Array.isArray(message.regions)) regions = message.regions.filter((value) => typeof value === 'string');
  if (typeof message.contentWidth === 'number' && Number.isFinite(message.contentWidth)) frame.dataset.contentWidth = String(Math.max(1280, Math.min(10000, message.contentWidth)));
  updateSelectionInfo();
  fitPrototype();
}
function connectPrototype() {
  if (compileFailure) { toast('请先修复编译错误，成功更新后再重新连接。'); return; }
  pending = null;
  prototypeReady = false;
  prototypeFailure = '';
  lastHeartbeat = Date.now();
  frame.src = appUrl(currentPath);
  refreshHealth();
}
window.addEventListener('message', (event: MessageEvent) => {
  if (event.source !== frame.contentWindow || event.origin !== location.origin || event.data?.source !== 'prd-prototype' || event.data?.protocol !== 2) return;
  const message = event.data;
  lastHeartbeat = Date.now();
  receiveContext(message);
  if (editing && ['route', 'selected', 'select'].includes(message.type)) return;
  if (message.type === 'route') {
    if (compileFailure) return;
    const path = message.pathname + message.search;
    if (!validPagePath(path)) return;
    if (pending && message.requestId && message.requestId !== pending.requestId) return;
    const target = pending && matchesPath(pending.id, path) ? pending.id : path === currentPath && matchesPath(selected, path) ? selected : message.id;
    const replace = pending?.replace ?? initialNavigation;
    commitSelection(target, path, replace);
    send({ type: 'inspect', value: inspecting });
  } else if (message.type === 'selected') {
    if (!pending || message.requestId !== pending.requestId) return;
    commitSelection(message.id, currentPath, pending.replace);
    if (!message.count) toast('已打开对应规则；该区域在当前步骤未显示，请按业务流程打开后定位。');
  } else if (message.type === 'rejected') {
    if (pending && message.requestId === pending.requestId) { pending = null; chapter.value = pageId(selected) ?? ''; toast(message.text); refreshHealth(); }
  } else if (message.type === 'select') {
    commitSelection(message.id, currentPath);
  } else if (message.type === 'inspect-exit') {
    inspecting = false;
    updateInspect();
  } else if (message.type === 'heartbeat' && prototypeFailure && !compileFailure) {
    send({ type: 'ready' });
  }
});
frame.addEventListener('load', () => { send({ type: 'ready' }); send({ type: 'inspect', value: inspecting }); });
window.setInterval(() => {
  if (Date.now() - lastHeartbeat > 6500) {
    prototypeReady = false;
    prototypeFailure = '未收到原型响应。请检查开发服务或页面错误，再重新加载。';
    pending = null;
    refreshHealth();
  } else if (pending && Date.now() - pending.started > 6500) {
    pending = null;
    prototypeFailure = '页面切换未完成，请重新连接原型后重试。';
    refreshHealth();
  }
}, 1000);
function updateInspect() {
  element('inspect').setAttribute('aria-pressed', String(inspecting));
  element('inspect').textContent = inspecting ? '退出定位' : '定位需求';
  send({ type: 'inspect', value: inspecting });
}
function searchDocument(next: boolean) {
  documentPane.querySelectorAll('mark').forEach((mark) => mark.replaceWith(document.createTextNode(mark.textContent ?? '')));
  documentPane.normalize();
  const query = element<HTMLInputElement>('search').value.trim().toLocaleLowerCase();
  if (!query) { element('searchCount').textContent = ''; return; }
  const walker = document.createTreeWalker(documentPane, NodeFilter.SHOW_TEXT);
  const texts: Text[] = [];
  while (walker.nextNode()) texts.push(walker.currentNode as Text);
  let count = 0;
  for (const text of texts) {
    const content = text.textContent ?? '';
    let position = 0;
    let found = content.toLocaleLowerCase().indexOf(query);
    if (found < 0) continue;
    const fragment = document.createDocumentFragment();
    while (found >= 0) {
      fragment.append(document.createTextNode(content.slice(position, found)));
      const mark = document.createElement('mark');
      mark.textContent = content.slice(found, found + query.length);
      fragment.append(mark);
      count++;
      position = found + query.length;
      found = content.toLocaleLowerCase().indexOf(query, position);
    }
    fragment.append(document.createTextNode(content.slice(position)));
    text.replaceWith(fragment);
  }
  searchIndex = count ? (next ? (searchIndex + 1) % count : 0) : -1;
  element('searchCount').textContent = count ? `${searchIndex + 1}/${count}` : '无结果';
  if (next && count) documentPane.querySelectorAll('mark')[searchIndex].scrollIntoView({ block: 'center', behavior: 'smooth' });
}
function exportPrd(wholePage: boolean) {
  try {
    if (wholePage) {
      const id = pageId(selected)!;
      downloadFile(readable(id) + '-页面PRD.md', boundRequirementSection(documents, id));
    } else {
      const target = readingTarget(selected, documentMode, assistantView, source);
      downloadFile(target.title + '-PRD.md', target.sectionId ? boundRequirementSection(documents, target.sectionId) : documents[target.file]);
    }
  } catch (error) { toast(error instanceof Error ? error.message : String(error)); }
}
pageRequirements.forEach((item) => chapter.add(new Option(item.title, item.id)));
Object.keys(documents).sort().forEach((file) => element<HTMLSelectElement>('documentSource').add(new Option(file.slice(5), file)));
const initialUrl = new URL(location.href);
if (initialUrl.searchParams.has('page')) {
  const path = initialUrl.searchParams.get('page')!;
  if (validPagePath(path)) { currentPath = path; selected = initialUrl.searchParams.get('req') ?? requirementForLocation(new URL(path, location.origin).pathname, new URL(path, location.origin).search)!.id; }
  else toast('分享位置无效，已恢复最近可用页面。');
}
if (!matchesPath(selected, currentPath)) { const url = new URL(currentPath, location.origin); selected = requirementForLocation(url.pathname, url.search)!.id; }
if (initialUrl.searchParams.get('source') && documents[initialUrl.searchParams.get('source')!]) source = initialUrl.searchParams.get('source')!;
documentMode = initialUrl.searchParams.get('view') === 'full' || initialUrl.searchParams.has('source') ? 'full' : 'page';
const initialPosition: DocumentPosition = history.state ?? {};
assistantView = initialPosition.assistantView ?? 'assistant';
if (documentMode === 'page') source = requirementDocument(selected);
element<HTMLSelectElement>('documentSource').value = source;
element<HTMLSelectElement>('documentMode').value = documentMode;
element<HTMLSelectElement>('scale').value = session.scale;
document.documentElement.style.setProperty('--split', session.split + '%');
element('divider').setAttribute('aria-valuenow', String(session.split));
renderDocument(false, initialPosition);
connectPrototype();

new ResizeObserver(fitPrototype).observe(frame.parentElement!);
new ResizeObserver(() => updateCostTableIndentation(documentPane)).observe(documentPane);
chapter.onchange = () => navigateTo(chapter.value);
element('inspect').onclick = () => { inspecting = !inspecting; updateInspect(); };
window.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && inspecting && !document.querySelector('dialog[open]')) {
    event.preventDefault();
    inspecting = false;
    updateInspect();
  }
});
element('retryError').onclick = connectPrototype;
element('exportLegacy').onclick = () => {
  const url = URL.createObjectURL(new Blob([JSON.stringify(session, null, 2)], { type: 'application/json' }));
  const link = document.createElement('a'); link.href = url; link.download = '工作台-已有本机记录.json'; link.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
};
element('download').onclick = () => exportPrd(false);
element('downloadPage').onclick = () => exportPrd(true);
element<HTMLSelectElement>('scale').onchange = () => { session.scale = element<HTMLSelectElement>('scale').value; fitPrototype(); persist(); };
element('help').onclick = () => element<HTMLDialogElement>('helpDialog').showModal();
element('closeHelp').onclick = () => element<HTMLDialogElement>('helpDialog').close();
function toggleExpand(mode: string) {
  const enabled = !document.body.classList.contains(mode);
  document.body.classList.remove('prototype-only', 'prd-only');
  if (enabled) document.body.classList.add(mode);
  element('expandPrototype').textContent = enabled && mode === 'prototype-only' ? '还原' : '展开';
  element('expandPrd').textContent = enabled && mode === 'prd-only' ? '还原' : '展开';
  fitPrototype();
}
element('expandPrototype').onclick = () => toggleExpand('prototype-only');
element('expandPrd').onclick = () => toggleExpand('prd-only');
element<HTMLSelectElement>('documentSource').onchange = () => { source = element<HTMLSelectElement>('documentSource').value; documentMode = 'full'; element<HTMLSelectElement>('documentMode').value = documentMode; renderDocument(); writeUrl(true); };
element<HTMLSelectElement>('documentMode').onchange = () => { documentMode = element<HTMLSelectElement>('documentMode').value; if (documentMode === 'page') { source = requirementDocument(selected); element<HTMLSelectElement>('documentSource').value = source; } renderDocument(); writeUrl(true); };

element<HTMLSelectElement>('outline').onchange = () => { document.getElementById(element<HTMLSelectElement>('outline').value)?.scrollIntoView({ block: 'start', behavior: 'smooth' }); };
element('search').addEventListener('input', () => { searchIndex = -1; searchDocument(false); });
element('searchNext').onclick = () => searchDocument(true);
element<HTMLButtonElement>('backToDocument').onclick = () => {
  if (editing || pending || editorBusy) return;
  saveDocumentPosition();
  history.back();
};
documentPane.addEventListener('click', (event) => {
  if (editing || event.defaultPrevented || event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
  if (!(event.target instanceof Element)) return;
  const link = event.target.closest<HTMLAnchorElement>('a');
  const url = link && new URL(link.href);
  if (url && url.origin === location.origin) {
    const path = decodeURIComponent(url.pathname);
    const reference = Object.keys(documents).find((file) => path.endsWith('/' + file));
    if (reference) {
      event.preventDefault();
      let referenceAnchor = '';
      try { referenceAnchor = decodeURIComponent(url.hash.slice(1)); } catch { /* Keep the document at its start. */ }
      const position = { referenceAnchor };
      if (reference !== source || documentMode !== 'full') {
        saveDocumentPosition();
        source = reference;
        documentMode = 'full';
        writeUrl(false, position);
      }
      renderDocument(false, position);
      documentPane.focus({ preventScroll: true });
      return;
    }
  }
  const heading = event.target.closest<HTMLElement>('[data-requirement]');
  if (heading && requirements.some((item) => item.id === heading.dataset.requirement)) navigateTo(heading.dataset.requirement!);
});
documentPane.addEventListener('keydown', (event) => { if (!editing && event.key === 'Enter' && event.target instanceof HTMLElement && event.target.dataset.requirement) navigateTo(event.target.dataset.requirement); });
const divider = element('divider');
function setSplit(value: number) { session.split = Math.min(75, Math.max(35, value)); document.documentElement.style.setProperty('--split', session.split + '%'); divider.setAttribute('aria-valuenow', String(Math.round(session.split))); fitPrototype(); persist(); }
divider.addEventListener('pointerdown', (event) => { if (innerWidth <= 680) return; divider.setPointerCapture(event.pointerId); document.body.classList.add('dragging'); });
divider.addEventListener('pointermove', (event) => { if (document.body.classList.contains('dragging')) { const bounds = element('workspace').getBoundingClientRect(); setSplit((event.clientX - bounds.left) / bounds.width * 100); } });
const endDrag = () => document.body.classList.remove('dragging');
divider.addEventListener('pointerup', endDrag); divider.addEventListener('pointercancel', endDrag); divider.addEventListener('lostpointercapture', endDrag);
divider.addEventListener('keydown', (event) => { if (['ArrowLeft', 'ArrowRight'].includes(event.key)) { event.preventDefault(); setSplit(session.split + (event.key === 'ArrowLeft' ? -2 : 2)); } });
window.addEventListener('beforeunload', (event) => { if (editing?.editor.dirty()) { event.preventDefault(); event.returnValue = ''; } });
window.addEventListener('popstate', (event) => {
  if (editing) { writeUrl(true); toast('请先保存或取消正文编辑。'); return; }
  const url = new URL(location.href);
  const path = url.searchParams.get('page');
  const id = url.searchParams.get('req');
  if (path && id && validPagePath(path) && requirements.some((item) => item.id === id)) {
    const file = url.searchParams.get('source');
    const view: DocumentView = {
      source: file && documents[file] ? file : requirementDocument(id),
      mode: url.searchParams.get('view') === 'full' || url.searchParams.has('source') ? 'full' : 'page',
      position: event.state ?? {},
    };
    if (id === selected && path === currentPath && !pending) {
      restoreDocumentView(view);
      documentPane.focus({ preventScroll: true });
      return;
    }
    historyView = view;
    navigateTo(id, path, true);
  }
});
if (import.meta.hot) {
  import.meta.hot.on('workbench:sync-state', renderSync);
  import.meta.hot.accept(['../../docs/08-prd-通用工业企业能碳SaaS平台需求规格说明书-0920.md?raw'], (modules) => {
    if (modules[0]) documents[prdFile] = modules[0].default;
    linkProblems = validateRequirements(documents);
    const scroll = documentPane.scrollTop;
    renderDocument();
    documentPane.scrollTop = scroll;
    
    if (editing) element('editorMessage').textContent = '项目正文已更新。保存时会检查冲突，你的编辑不会被替换。';
    else toast(linkProblems.length ? 'PRD 已变化，发现需求关联问题。' : 'PRD 已更新。');
  });
  import.meta.hot.on('workbench:source-changed', (next: SourceVersion) => {
    version = next;
    serverConnected = true;
      refreshHealth();
  });
  import.meta.hot.on('workbench:source-error', () => { serverConnected = false; refreshHealth(); });
  import.meta.hot.on('vite:ws:disconnect', () => { serverConnected = false; refreshHealth(); });
  import.meta.hot.on('vite:ws:connect', () => { serverConnected = true; refreshHealth(); });
  import.meta.hot.on('vite:error', () => { compileFailure = true; prototypeFailure = '检测到开发编译错误，请修复后重新连接原型。'; refreshHealth(); });
  import.meta.hot.on('vite:afterUpdate', () => { compileFailure = false; prototypeFailure = ''; send({ type: 'ready' }); });

}
