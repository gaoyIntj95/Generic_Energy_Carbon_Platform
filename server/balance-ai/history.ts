import { mkdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { AssistantConversationRecord, AssistantMessage } from '../../src/pages/newPrototype/assistantConversationHistory.ts';
import type { BalanceSnapshot } from './service.ts';
import type { DiagnosisVersion } from './deepDiagnosis.ts';
import { hasBalanceReport } from '../../src/modules/energy-efficiency/balanceNarrative.ts';

type Run = { owner: string; record: AssistantConversationRecord; snapshot: BalanceSnapshot; versions: DiagnosisVersion[] };

export class BalanceHistory {
  private readonly db: DatabaseSync;

  constructor(path: string) {
    if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
    this.db = new DatabaseSync(path);
    this.db.exec(`PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000; PRAGMA foreign_keys=ON;
      CREATE TABLE IF NOT EXISTS balance_runs (
        id TEXT PRIMARY KEY, owner TEXT NOT NULL, organization TEXT NOT NULL,
        period TEXT NOT NULL, scope TEXT NOT NULL, objects TEXT NOT NULL,
        updated INTEGER NOT NULL, has_messages INTEGER NOT NULL DEFAULT 0,
        metadata TEXT NOT NULL, snapshot TEXT NOT NULL, versions TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS balance_run_list ON balance_runs(owner, organization, has_messages DESC, updated DESC, id DESC);
      CREATE TABLE IF NOT EXISTS balance_turns (
        seq INTEGER PRIMARY KEY, analysis_id TEXT NOT NULL REFERENCES balance_runs(id),
        request_id TEXT NOT NULL, message TEXT NOT NULL, UNIQUE(analysis_id, request_id)
      );
      CREATE INDEX IF NOT EXISTS balance_turn_page ON balance_turns(analysis_id, seq DESC);`);
  }

  close() { this.db.close(); }

  create(run: Run) {
    const { record, snapshot, versions } = run;
    this.db.prepare(`INSERT INTO balance_runs(id, owner, organization, period, scope, objects, updated, metadata, snapshot, versions)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(record.id, run.owner, record.organization, record.period, record.scope,
      JSON.stringify(snapshot.facts?.objects.map(object => object.name) ?? []), record.updatedAt,
      JSON.stringify({ ...record, fingerprint: this.hashBasis(record.fingerprint) }), JSON.stringify(snapshot), JSON.stringify(versions));
  }

  owner(id: string) { return this.db.prepare('SELECT owner FROM balance_runs WHERE id=?').get(id)?.owner as string | undefined; }

  matchesBasis(id: string, fingerprint: string) {
    const row = this.db.prepare("SELECT json_extract(metadata, '$.fingerprint') AS fingerprint FROM balance_runs WHERE id=?").get(id);
    return row?.fingerprint === this.hashBasis(fingerprint);
  }

  private hashBasis(value: string) { return createHash('sha256').update(value).digest('hex'); }

  read(id: string) {
    const row = this.db.prepare('SELECT updated, metadata, snapshot, versions FROM balance_runs WHERE id=?').get(id);
    if (!row) return undefined;
    return { record: { ...JSON.parse(String(row.metadata)) as AssistantConversationRecord, updatedAt: Number(row.updated) },
      snapshot: JSON.parse(String(row.snapshot)) as BalanceSnapshot, versions: JSON.parse(String(row.versions)) as DiagnosisVersion[] };
  }

  updateVersions(id: string, versions: DiagnosisVersion[]) {
    this.db.prepare('UPDATE balance_runs SET versions=? WHERE id=?').run(JSON.stringify(versions), id);
  }

  list(owner: string, organization: string, period: string, object: string, cursor?: { hasMessages: number; updated: number; id: string }) {
    const limit = 20;
    const rows = this.db.prepare(`SELECT id, updated, has_messages, metadata, json_extract(versions, '$[#-1]') AS latest_version,
        (SELECT message FROM balance_turns WHERE analysis_id=balance_runs.id ORDER BY seq LIMIT 1) AS first_message
      FROM balance_runs WHERE owner=? AND organization=?
        AND instr(replace(period, ' ', ''), replace(?, ' ', '')) > 0
        AND (?='' OR instr(scope, ?) > 0 OR EXISTS (SELECT 1 FROM json_each(objects) WHERE instr(value, ?) > 0))
        AND (has_messages, updated, id) < (?, ?, ?)
      ORDER BY has_messages DESC, updated DESC, id DESC LIMIT ?`).all(owner, organization, period, object, object, object,
      cursor?.hasMessages ?? 2, cursor?.updated ?? 0, cursor?.id ?? '', limit + 1);
    const page = rows.slice(0, limit);
    const last = page.at(-1);
    return { records: page.map(row => {
      const version = row.latest_version ? JSON.parse(String(row.latest_version)) as DiagnosisVersion : undefined;
      return { ...JSON.parse(String(row.metadata)) as AssistantConversationRecord, fingerprint: '', updatedAt: Number(row.updated),
        revision: version?.revision, reportAvailable: hasBalanceReport(version?.diagnosis),
        firstQuestion: row.first_message ? (JSON.parse(String(row.first_message)) as AssistantMessage).text : undefined };
    }),
      next: rows.length > limit && last ? { hasMessages: Number(last.has_messages), updated: Number(last.updated), id: String(last.id) } : undefined };
  }

  messages(id: string, before?: number, limit = 20) {
    const rows = this.db.prepare('SELECT seq, message FROM balance_turns WHERE analysis_id=? AND seq < ? ORDER BY seq DESC LIMIT ?')
      .all(id, before ?? Number.MAX_SAFE_INTEGER, limit + 1);
    const page = rows.slice(0, limit).reverse();
    return { messages: page.map(row => JSON.parse(String(row.message)) as AssistantMessage),
      before: rows.length > limit ? Number(page[0].seq) : undefined };
  }

  matchingEarlierMessages(id: string, before: number, terms: string[]) {
    if (!terms.length) return [];
    return this.db.prepare(`SELECT message FROM balance_turns WHERE analysis_id=? AND seq < ? AND EXISTS (
      SELECT 1 FROM json_each(?) WHERE instr(message, value) > 0
    ) ORDER BY seq DESC LIMIT 4`).all(id, before, JSON.stringify(terms))
      .reverse().map(row => JSON.parse(String(row.message)) as AssistantMessage);
  }

  findTurn(id: string, requestId: string) {
    const row = this.db.prepare('SELECT message FROM balance_turns WHERE analysis_id=? AND request_id=?').get(id, requestId);
    return row ? JSON.parse(String(row.message)) as AssistantMessage : undefined;
  }

  hasSupplementCorrection(id: string, requestId: string) {
    return Boolean(this.db.prepare(`SELECT 1 FROM balance_turns WHERE analysis_id=?
      AND json_extract(message, '$.supplement.correctsRequestId')=? LIMIT 1`).get(id, requestId));
  }

  append(id: string, requestId: string, message: AssistantMessage) {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      this.db.prepare('INSERT INTO balance_turns(analysis_id, request_id, message) VALUES (?, ?, ?) ON CONFLICT DO NOTHING')
        .run(id, requestId, JSON.stringify(message));
      this.db.prepare('UPDATE balance_runs SET updated=?, has_messages=1 WHERE id=?').run(Date.now(), id);
      const saved = this.findTurn(id, requestId)!;
      this.db.exec('COMMIT');
      return saved;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }
}
