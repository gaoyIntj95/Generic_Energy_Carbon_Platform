import { DatabaseSync } from 'node:sqlite';
import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { ImportError, parseWorkbook } from './parser.ts';
import { buildImportReport, withCheckScope } from './report.ts';
import { compareImportAmounts, sumImportAmounts } from '../../src/modules/data-management/importAmounts.ts';
import type { ImportBatch, ImportDecisions, ImportItem, SavedImportItem } from '../../src/modules/data-management/energyImport.ts';

type StoredBatch = { id: string; fileName: string; year: number; revision: number; snapshot: number; state: 'preview' | 'committed'; original: ImportItem[]; decisions: ImportDecisions; createdAt: string; result?: ImportBatch };
const copy = <T>(value: T): T => JSON.parse(JSON.stringify(value));
const monthValues = (item: ImportItem) => item.data?.months.filter((n): n is number => n !== null) ?? [];
const amount = (item: ImportItem) => sumImportAmounts(monthValues(item));
const equal = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

export class EnergyImportService {
  db: DatabaseSync;
  constructor(path: string) {
    if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
    this.db = new DatabaseSync(path);
    this.db.exec(`PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000;
      CREATE TABLE IF NOT EXISTS import_batches (id TEXT PRIMARY KEY, body TEXT NOT NULL, source BLOB NOT NULL, hash TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS import_records (year INTEGER NOT NULL, key TEXT NOT NULL, body TEXT NOT NULL, PRIMARY KEY(year,key));
      CREATE TABLE IF NOT EXISTS import_versions (year INTEGER PRIMARY KEY, version INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS import_audit (id TEXT PRIMARY KEY, batch_id TEXT NOT NULL, year INTEGER NOT NULL, record_key TEXT NOT NULL, before_json TEXT, after_json TEXT NOT NULL, actor TEXT NOT NULL, saved_at TEXT NOT NULL);`);
  }
  close() { this.db.close(); }
  version(year: number) { return Number(this.db.prepare('SELECT version FROM import_versions WHERE year=?').get(year)?.version ?? 0); }
  records(year: number): SavedImportItem[] { return this.db.prepare('SELECT body FROM import_records WHERE year=? ORDER BY key').all(year).map((r) => withCheckScope(JSON.parse(String(r.body)) as SavedImportItem)); }
  private read(id: string): StoredBatch {
    const row = this.db.prepare('SELECT body FROM import_batches WHERE id=?').get(id);
    if (!row) throw new ImportError('导入批次不存在，请重新选择文件。', 'NOT_FOUND', 404);
    return JSON.parse(String(row.body));
  }
  private write(batch: StoredBatch) { this.db.prepare('UPDATE import_batches SET body=? WHERE id=?').run(JSON.stringify(batch), batch.id); }
  async upload(bytes: Buffer, fileName: string, year: number, confirmYear: boolean) {
    if (!/^[1-9]\d*$/.test(String(year)) || !Number.isSafeInteger(year)) throw new ImportError('目标年度无效。');
    if (!fileName || fileName.length > 240 || !fileName.toLowerCase().endsWith('.xlsx')) throw new ImportError('请选择 .xlsx 收资文件。');
    const original = await parseWorkbook(bytes, year, confirmYear, this.records(year));
    const batch: StoredBatch = { id: randomUUID(), fileName, year, revision: 1, snapshot: this.version(year), state: 'preview', original, decisions: { excluded: [], resolutions: {} }, createdAt: new Date().toISOString() };
    this.db.prepare('INSERT INTO import_batches VALUES (?,?,?,?)').run(batch.id, JSON.stringify(batch), bytes, createHash('sha256').update(bytes).digest('hex'));
    return this.evaluate(batch);
  }
  get(id: string) {
    const batch = this.read(id);
    if (!batch.result) return this.evaluate(batch);
    const result = batch.result;
    if (result.report) return result;
    const items = result.items.map(withCheckScope);
    const report = buildImportReport(items, result.original, result.requirements, result.decisions.excluded);
    report.checks = report.checks.map(check => check.result === 'passed' ? { ...check, result: 'not_checked' as const, message: '该历史批次未保存此项检查明细；重新上传文件可执行当前检查，不能据历史记录补报检查通过。' } : check);
    return { ...result, items, counts: { ...result.counts, verify: items.filter(item => item.status === 'verify').length }, report };
  }
  private evaluate(batch: StoredBatch): ImportBatch {
    const saved = this.records(batch.year);
    const stored = new Map(saved.map((x) => [x.key, x]));
    const items = copy(batch.original).map(withCheckScope);
    const excluded = new Set(batch.decisions.excluded);
    const seen = new Set<string>();
    for (const item of items) {
      const errors = [...item.errors];
      const legacyMatches = item.kind === 'metric' && item.attributes['指标'] !== '产品产量'
        ? saved.filter(row => row.kind === 'metric' && ['层级', '对象', '指标'].every(field => row.attributes[field] === item.attributes[field])) : [];
      const old = legacyMatches.length > 1 ? undefined : stored.get(item.key) ?? legacyMatches[0];
      if (legacyMatches.length > 1) errors.push('系统已有同一对象和指标的重复记录，请先核对处理已有记录后再导入');
      if (old) item.key = old.key; // Reuse one unambiguous legacy record; never create a second identity.
      item.action = old ? 'update' : 'add'; item.status = 'ready'; item.issue = undefined; item.issueKind = undefined; item.blockedBy = [];
      if (seen.has(item.key)) errors.push('文件内业务记录重复，请合并或排除重复行；月份不能自动相加');
      if (!excluded.has(item.id)) seen.add(item.key);
      if (old) {
        item.systemFields = old.fields;
        const resolution = batch.decisions.resolutions[item.id];
        const attrs = Object.fromEntries(Object.entries(item.attributes).map(([k, v]) => [k, v === '' || (resolution === 'system' && old.attributes[k] !== undefined && old.attributes[k] !== '') ? old.attributes[k] ?? '' : v]));
        const data = item.data ? { ...item.data, months: item.data.months.map((v, i) => resolution === 'system' && old.data?.months[i] !== null && old.data?.months[i] !== undefined ? old.data.months[i] : v ?? old.data?.months[i] ?? null), ...(item.data.annual === undefined && old.data?.annual !== undefined || resolution === 'system' && old.data?.annual !== undefined ? { annual: old.data!.annual } : {}) } : undefined;
        const conflict = Object.entries(item.attributes).some(([k, v]) => v !== '' && old.attributes[k] !== undefined && old.attributes[k] !== '' && v !== old.attributes[k]) || Boolean(item.data && old.data && (item.data.months.some((v, i) => v !== null && old.data!.months[i] !== null && v !== old.data!.months[i]) || (item.data.annual !== undefined && old.data.annual !== undefined && item.data.annual !== old.data.annual)));
        const comparable = (d: typeof data) => d && { unit: d.unit, months: d.months, annual: d.annual, annualOnly: d.annualOnly };
        const changed = !equal(attrs, old.attributes) || !equal(comparable(data), comparable(old.data));
        item.attributes = attrs; item.fields = Object.entries(attrs).map(([k, v]) => [k, String(v)]);
        if (data) item.data = { ...data, systemMonths: old.data?.months, systemAnnual: old.data?.annual ?? null };
        item.conflict = conflict;
        if (!changed) { item.action = 'skip'; item.status = 'skipped'; item.issue = resolution === 'system' ? '已保留系统差异值，无其他变更' : '与已保存数据一致，无需重复导入'; }
        else if (conflict && !resolution) { item.status = 'pending'; item.issueKind = 'direct'; item.issue = '与已保存记录存在差异，请查看原值后选择本次采用方式'; }
      }
      if (item.data) {
        const filled = item.data.months.filter((n) => n !== null);
        if (!Number.isFinite(amount(item))) errors.push('合并后的月份合计超出有效数值范围');
        if (item.data.annual !== undefined && compareImportAmounts(item.data.annual, monthValues(item)) < 0) errors.push('合并系统已有月份后，年度补录值小于已填月份合计，请修正');
        if (filled.length === 12 && item.data.annual !== undefined && compareImportAmounts(item.data.annual, monthValues(item)) !== 0) errors.push('合并后12个月合计与年度补录值不同，请修正文件');
        item.quantity = item.data.annualOnly ? `年度 ${item.data.annual} ${item.data.unit}` : `${filled.length}个月 · 合计 ${amount(item).toLocaleString('zh-CN')} ${item.data.unit}`;
      }
      if (errors.length && item.action !== 'skip') { item.status = 'blocked'; item.issueKind = 'direct'; item.issue = errors.join('；'); }
      if (excluded.has(item.id)) { item.action = 'skip'; item.status = 'skipped'; item.issue = '本次不导入，可恢复；不会删除已保存数据'; }
    }
    const candidate = new Map<string, ImportItem>(stored);
    for (const item of items) if (item.action !== 'skip') candidate.set(item.key, item);
    const mark = (item: ImportItem, message: string, status: 'blocked' | 'verify' = 'blocked', kind: 'direct' | 'dependency' | 'review' = status === 'verify' ? 'review' : 'direct', blockedBy: ImportItem['refs'] = []) => {
      if (item.action === 'skip') return;
      if (status === 'verify' && ['blocked', 'pending'].includes(item.status)) { item.issue = [item.issue, message].filter(Boolean).join('；'); return; }
      item.status = status;
      if (item.issueKind !== 'direct' || kind === 'direct') item.issueKind = kind;
      if (blockedBy.length) item.blockedBy = [...new Map([...(item.blockedBy ?? []), ...blockedBy].map((ref) => [ref.key, ref])).values()];
      item.issue = [item.issue, message].filter(Boolean).join('；');
    };
    for (const item of items) {
      if (item.action === 'skip') continue;
      for (const ref of item.refs) if (!candidate.has(ref.key)) mark(item, `缺少${ref.label}，请恢复所需资料或修正文件后重传`, 'blocked', 'direct');
    }
    for (let pass = 0; pass < items.length; pass++) {
      let changed = false;
      for (const item of items) {
        if (item.action === 'skip' || item.status === 'blocked') continue;
        const invalid = item.refs.filter((ref) => ['blocked', 'pending'].includes(candidate.get(ref.key)?.status ?? ''));
        if (invalid.length) { mark(item, `受以下资料影响：${invalid.map((ref) => ref.label).join('、')}`, 'blocked', 'dependency', invalid); changed = true; }
      }
      if (!changed) break;
    }
    const requirements: string[] = [];
    for (const record of candidate.values()) {
      if (record.kind === 'consumption' || record.kind === 'conversion') {
        const fuel = String(record.attributes[record.kind === 'conversion' ? '产出能源' : '能源']);
        const config = [...candidate.values()].find((i) => i.kind === 'energy' && i.attributes['名称'] === fuel);
        if (config && config.attributes['计量单位'] !== record.data?.unit) requirements.push(`「${record.object}」的单位与能源配置不同，请统一文件及已有数据的单位后再导入`);
      }
      if (record.kind === 'consumption' && ['一级用能单元', '二级用能单元'].includes(String(record.attributes['层级']))) {
        const owner = candidate.get(record.refs.find((ref) => ref.label.startsWith('归属对象'))?.key ?? '');
        if (owner && owner.attributes['层级'] !== record.attributes['层级']) requirements.push(`「${record.object}」的对象层级与单元档案不同，请修正文件`);
      }
      if (record.kind === 'metric' && record.attributes['指标'] === '产品产量' && record.attributes['层级'] === '一级用能单元') {
        const owner = candidate.get(record.refs.find((ref) => ref.label.startsWith('用能单元'))?.key ?? '');
        if (owner && owner.attributes['类型'] !== '生产单元') requirements.push(`「${record.object}」的产品产量须归属一级生产单元`);
      }
    }
    const annual = [...candidate.values()];
    for (const source of annual.filter((i) => ['conversion', 'consumption'].includes(i.kind))) {
      const outputs = annual.filter((i) => i.kind === 'external' && i.refs.some((ref) => ref.key === source.key));
      const losses = annual.filter((i) => i.kind === 'loss' && i.refs.some((ref) => ref.key === source.key));
      for (let month = 0; month < 12; month++) {
        const usedValues = [...outputs, ...losses].map(i => i.data?.months[month] ?? 0);
        const used = sumImportAmounts(usedValues);
        const available = source.data?.months[month];
        if (available !== null && available !== undefined && compareImportAmounts(usedValues, available) > 0) {
          const message = `${month + 1}月「${source.object}」产出/购入${available}，累计外供及已确认损失${used}，超过可供量`;
          items.filter((i) => i.key === source.key || [...outputs, ...losses].some((r) => r.key === i.key)).forEach((i) => mark(i, message));
        } else if (used > 0 && (available === null || available === undefined)) outputs.forEach((o) => { const item = items.find((i) => i.key === o.key); if (item) mark(item, `${month + 1}月来源数量未填，之后需补充核对`, 'verify'); });
      }
    }
    const products = annual.filter((i) => i.kind === 'metric' && i.attributes['指标'] === '产品产量');
    for (const product of new Set(products.map((i) => i.attributes['产品']))) {
      const rows = products.filter((i) => i.attributes['产品'] === product);
      if (rows.some((i) => i.attributes['层级'] === '企业') && rows.some((i) => i.attributes['层级'] !== '企业')) requirements.push(`「${product}」不能同时填写企业汇总产量和单元产量`);
    }
    if (new Set(products.filter((i) => i.attributes['层级'] === '企业').map((i) => i.attributes['产品'])).size > 1) requirements.push('企业层级只允许一款主产品产量');
    for (const scope of new Set(annual.filter((i) => i.kind === 'allocation').map((i) => String(i.attributes['单元'])))) {
      const rows = annual.filter((i) => i.kind === 'allocation' && i.attributes['单元'] === scope);
      const total = rows.reduce((n, i) => n + Number(i.attributes['比例']), 0);
      if (rows.some((i) => !(Number(i.attributes['比例']) > 0 && Number(i.attributes['比例']) <= 100)) || Math.abs(total - 100) > 1e-8) requirements.push(`「${scope}」全部有效产品的能源分配比例须合计100%，请核对文件`);
    }
    const counts = { add: items.filter((i) => i.action === 'add').length, update: items.filter((i) => i.action === 'update').length, skipped: items.filter((i) => i.action === 'skip').length, pending: items.filter((i) => i.status === 'pending').length, blocked: items.filter((i) => i.status === 'blocked').length, verify: items.filter((i) => i.status === 'verify').length };
    return { id: batch.id, fileName: batch.fileName, year: batch.year, revision: batch.revision, state: batch.state, company: '本地验证企业', items, original: copy(batch.original), decisions: copy(batch.decisions), requirements, counts, canCommit: !requirements.length && !counts.pending && !counts.blocked && counts.add + counts.update > 0, createdAt: batch.createdAt, report: buildImportReport(items, batch.original, requirements, batch.decisions.excluded, [...candidate.values()]) };
  }
  review(id: string, revision: number, decisions: ImportDecisions, previewOnly = false) {
    const batch = this.read(id);
    if (batch.state !== 'preview') throw new ImportError('本批已保存，不能再修改预览。', 'COMMITTED', 409);
    if (revision !== batch.revision) throw new ImportError('预览已变化，请重新载入批次后重试。', 'REVISION_CONFLICT', 409);
    if (batch.snapshot !== this.version(batch.year)) {
      batch.snapshot = this.version(batch.year); batch.revision++; batch.decisions.resolutions = {};
      this.write(batch);
      const error = new ImportError('该年度数据已变化，旧处理选择尚未应用，请核对最新差异后重选。', 'DATA_CHANGED', 409);
      Object.assign(error, { batch: this.evaluate(batch) }); throw error;
    }
    const ids = new Set(batch.original.map((i) => i.id));
    if (!decisions || !Array.isArray(decisions.excluded) || !decisions.resolutions || typeof decisions.resolutions !== 'object' || Array.isArray(decisions.resolutions) || decisions.excluded.some((i) => !ids.has(i)) || Object.entries(decisions.resolutions).some(([id, choice]) => !ids.has(id) || !['file', 'system'].includes(choice))) throw new ImportError('核对选择无效，请刷新批次重试。');
    batch.decisions = { excluded: [...new Set(decisions.excluded)], resolutions: { ...decisions.resolutions } };
    if (previewOnly) return this.evaluate(batch);
    batch.revision++; batch.snapshot = this.version(batch.year);
    this.write(batch); return this.evaluate(batch);
  }
  commit(id: string, revision: number): ImportBatch {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const batch = this.read(id);
      if (batch.result) { this.db.exec('COMMIT'); return this.get(id); }
      if (revision !== batch.revision) throw new ImportError('预览已变化，请重新核对。', 'REVISION_CONFLICT', 409);
      if (batch.snapshot !== this.version(batch.year)) {
        batch.revision++; batch.snapshot = this.version(batch.year); batch.decisions.resolutions = {};
        this.write(batch); this.db.exec('COMMIT');
        const error = new ImportError('该年度数据在预览后发生变化，已重新核对，请检查最新差异后再次确认。', 'DATA_CHANGED', 409);
        Object.assign(error, { batch: this.evaluate(batch) }); throw error;
      }
      const result = this.evaluate(batch);
      if (!result.canCommit) throw new ImportError('本批尚有问题，或没有有效变更，请返回核对。', 'NOT_READY');
      const time = new Date().toISOString(); const old = new Map(this.records(batch.year).map((i) => [i.key, i]));
      for (const item of result.items.filter((i) => i.action !== 'skip')) {
        const saved: SavedImportItem = { ...item, year: batch.year, fileName: batch.fileName, batchId: batch.id, savedAt: time, actor: '本机验证用户' };
        this.db.prepare('INSERT INTO import_records(year,key,body) VALUES (?,?,?) ON CONFLICT(year,key) DO UPDATE SET body=excluded.body').run(batch.year, item.key, JSON.stringify(saved));
        this.db.prepare('INSERT INTO import_audit VALUES (?,?,?,?,?,?,?,?)').run(randomUUID(), batch.id, batch.year, item.key, old.has(item.key) ? JSON.stringify(old.get(item.key)) : null, JSON.stringify(saved), saved.actor, time);
      }
      this.db.prepare('INSERT INTO import_versions VALUES (?,1) ON CONFLICT(year) DO UPDATE SET version=version+1').run(batch.year);
      batch.state = 'committed'; result.state = 'committed'; result.committedAt = time; result.canCommit = false;
      batch.result = result; this.write(batch); this.db.exec('COMMIT'); return result;
    } catch (error) { if (this.db.isTransaction) this.db.exec('ROLLBACK'); throw error; }
  }
  audit(batchId: string) { this.read(batchId); return this.db.prepare('SELECT * FROM import_audit WHERE batch_id=? ORDER BY saved_at,id').all(batchId); }
}
