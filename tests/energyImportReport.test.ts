// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { EnergyImportService } from '../server/energy-import/service';
import { withCheckScope } from '../server/energy-import/report';
import { workbookFixture } from './fixtures/energyImportWorkbook';

describe('import overview backed by actual checks', () => {
  it('separates unimplemented analysis from missing data and never adds parent and child consumption', async () => {
    const s = new EnergyImportService(':memory:');
    try {
      const batch = await s.upload(await workbookFixture(w => {
        const set = (name: string, values: Record<string, string | number>) => Object.entries(values).forEach(([cell, value]) => { w.getWorksheet(name)!.getCell(cell).value = value; });
        set('用能单元', { B8: '生产类用能单元', C8: '生产单元', D8: '生产车间', B22: '生产车间', E22: '机加工' });
        set('能源消费', { J6: 0 });
        set('能源消费', { B7: '一级用能单元', C7: '生产车间', F7: '电力', I7: 60, J7: 0, B8: '二级用能单元', C8: '机加工【生产车间】', F8: '电力', I8: 60, J8: 0 });
      }), '分层.xlsx', 2026, false);
      expect(batch.canCommit).toBe(true); expect(batch.counts.verify).toBe(0);
      expect(batch.items.filter(i => i.uncheckedRules?.length)).toHaveLength(2);
      expect(batch.report!.checks.find(c => c.id === 'metering')).toMatchObject({ result: 'not_checked', affectedIds: expect.any(Array) });
      expect(batch.report!.quantities.filter(q => q.scope === '企业外部购入')).toMatchObject([{ monthly: 100, months: 2 }]);
      expect(batch.report!.quantities.some(q => q.monthly === 220)).toBe(false);
      expect(batch.report!.periods).toContainEqual({ label: '1—2月', count: 4 });
      const done = s.commit(batch.id, batch.revision);
      expect(s.records(2026).filter(i => i.uncheckedRules?.length)).toHaveLength(2);
      expect(s.get(batch.id).report).toEqual(done.report);
      const legacy = JSON.parse(String(s.db.prepare('SELECT body FROM import_batches WHERE id=?').get(batch.id)!.body));
      delete legacy.result.report;
      s.db.prepare('UPDATE import_batches SET body=? WHERE id=?').run(JSON.stringify(legacy), batch.id);
      expect(s.get(batch.id).report!.checks.some(c => c.result === 'passed')).toBe(false);
    } finally { s.close(); }
  });
  it('retains a real missing source quantity as a specific nonblocking follow-up', async () => {
    const s = new EnergyImportService(':memory:');
    try {
      const batch = await s.upload(await workbookFixture(w => {
        w.getWorksheet('能源消费')!.getCell('I6').value = null;
        const sheet = w.getWorksheet('能源转换与外供')!;
        for (const [cell, value] of Object.entries({ B48: '电力', C48: '园区', F48: '企业能源直接外供', I48: 20 })) sheet.getCell(cell).value = value;
      }), '来源缺月.xlsx', 2026, false);
      expect(batch.canCommit).toBe(true); expect(batch.counts.verify).toBe(1);
      expect(batch.items.find(i => i.kind === 'external')!.issue).toContain('1月来源数量未填');
      expect(batch.report!.checks.find(c => c.id === 'missing')!.result).toBe('needs_data');
    } finally { s.close(); }
  });
  it('recognises references to saved masters absent from this file and recalculates exclusions', async () => {
    const s = new EnergyImportService(':memory:');
    try {
      const first = await s.upload(await workbookFixture(), '初次.xlsx', 2026, false); s.commit(first.id, first.revision);
      const batch = await s.upload(await workbookFixture(w => {
        for (const cell of ['B8', 'C8', 'D8', 'E8', 'F8']) w.getWorksheet('能源品种')!.getCell(cell).value = null;
        w.getWorksheet('能源消费')!.getCell('K6').value = 50;
      }), '补月.xlsx', 2026, false);
      expect(batch.canCommit).toBe(true);
      expect(batch.report!.checks.find(c => c.id === 'references')!.result).toBe('passed');
      const excluded = batch.items.filter(i => i.action !== 'skip').map(i => i.id);
      const revised = s.review(batch.id, batch.revision, { excluded, resolutions: {} });
      expect(revised.canCommit).toBe(false); expect(revised.report!.checks.find(c => c.id === 'values')!.result).toBe('not_applicable');
      expect(revised.report!.categories.find(c => c.name === '能源消费')!.included).toBe(0);
    } finally { s.close(); }
  });
  it('does not present invalid or duplicate quantities as a valid total', async () => {
    const s = new EnergyImportService(':memory:');
    try {
      const batch = await s.upload(await workbookFixture(w => {
        const sheet = w.getWorksheet('能源消费')!;
        for (const [cell, value] of Object.entries({ B7: '企业', C7: '全厂', F7: '电力', I7: 1 })) sheet.getCell(cell).value = value;
      }), '重复.xlsx', 2026, false);
      expect(batch.canCommit).toBe(false);
      expect(batch.report!.quantities.filter(q => q.scope === '企业外部购入').every(q => q.invalid)).toBe(true);
      expect(batch.report!.checks.find(c => c.id === 'values')!.result).toBe('needs_action');
    } finally { s.close(); }
  });
  it('normalises only legacy capability notices and preserves genuine follow-up warnings', () => {
    const base = { kind: 'consumption', attributes: { 层级: '一级用能单元' }, status: 'verify', issue: '计量边界与厂内可供依据尚需核对；保存不代表能源已平衡' } as Parameters<typeof withCheckScope>[0];
    expect(withCheckScope(base)).toMatchObject({ status: 'ready', issue: undefined, uncheckedRules: ['计量边界与厂内可供量'] });
    expect(withCheckScope({ ...base, issue: '1月来源数量未填，之后需补充核对' }).status).toBe('verify');
  });
});
