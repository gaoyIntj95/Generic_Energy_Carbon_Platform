export const importSheets = ['能源品种', '用能单元', '重点设备', '设备产出数据', '能源消费', '能源成本', '能源转换与外供', '运营数据'] as const;
export type ImportCategory = typeof importSheets[number];
export type ImportStatus = 'ready' | 'pending' | 'blocked' | 'verify' | 'skipped';
export type ImportAction = 'add' | 'update' | 'skip';
export type ImportCheck = { id: string; title: string; result: 'passed' | 'needs_action' | 'needs_data' | 'not_checked' | 'not_applicable'; message: string; affectedIds: string[] };
export type ImportReport = {
  masters: { label: string; names: string[] }[];
  categories: { name: ImportCategory; masters: number; facts: number; included: number }[];
  periods: { label: string; count: number }[];
  quantities: { id: string; label: string; scope: string; unit: string; monthly: number | null; months: number; annual?: number; annualOnly: boolean; invalid: boolean }[];
  checks: ImportCheck[];
};
export type ImportPeriod = { unit: string; months: (number | null)[]; annual?: number; annualOnly?: boolean; systemMonths?: (number | null)[]; systemAnnual?: number | null };
export type ImportItem = {
  id: string; key: string; kind: string; category: ImportCategory; source: string; object: string;
  detail: string; quantity: string; action: ImportAction; status: ImportStatus; issue?: string;
  fields: [string, string][]; data?: ImportPeriod; attributes: Record<string, string | number>;
  refs: { label: string; key: string }[]; errors: string[]; conflict?: boolean; systemFields?: [string, string][];
  issueKind?: 'direct' | 'dependency' | 'review'; blockedBy?: { label: string; key: string }[];
  uncheckedRules?: string[];
};
export type ImportDecisions = { excluded: string[]; resolutions: Record<string, 'file' | 'system'> };
export type ImportBatch = {
  id: string; fileName: string; year: number; company: string; revision: number; state: 'preview' | 'committed';
  items: ImportItem[]; original: ImportItem[]; decisions: ImportDecisions; requirements: string[];
  counts: { add: number; update: number; skipped: number; pending: number; blocked: number; verify: number };
  canCommit: boolean; createdAt: string; committedAt?: string;
  report?: ImportReport;
};
export type SavedImportItem = ImportItem & { year: number; fileName: string; batchId: string; savedAt: string; actor: string };
export const importApiBase = '/api/energy-import';

export class ImportApiError extends Error {
  code: string;
  batch?: ImportBatch;
  constructor(message: string, code = 'REQUEST_FAILED', batch?: ImportBatch) { super(message); this.code = code; this.batch = batch; }
}
async function request<T>(path: string, init?: RequestInit): Promise<T> {
  let response: Response;
  try { response = await fetch(importApiBase + path, init); }
  catch { throw new ImportApiError('无法连接导入服务，请确认本地服务正在运行后重试。'); }
  const result = await response.json().catch(() => null);
  if (!response.ok || !result) throw new ImportApiError(result?.message ?? '导入服务不可用，请使用本地开发服务后重试。', result?.code, result?.batch);
  return result as T;
}
export const energyImportApi = {
  preview: (id: string, revision: number, decisions: ImportDecisions) => request<ImportBatch>(`/batches/${id}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ revision, decisions, previewOnly: true }) }),
  upload: (file: File, year: string, confirmYear = false) => request<ImportBatch>(`/batches?${new URLSearchParams({ year, fileName: file.name, confirmYear: String(confirmYear) })}`, { method: 'POST', headers: { 'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }, body: file }),
  review: (id: string, revision: number, decisions: ImportDecisions) => request<ImportBatch>(`/batches/${id}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ revision, decisions }) }),
  commit: (id: string, revision: number) => request<ImportBatch>(`/batches/${id}/commit`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ revision }) }),
  saved: (year: string) => request<{ items: SavedImportItem[] }>(`/records?${new URLSearchParams({ year })}`),
};
