// @vitest-environment node
import { afterEach, describe, expect, it } from 'vitest';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import type { Workbook } from 'exceljs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:http';
import { EnergyImportService } from '../server/energy-import/service';
import { importHandler } from '../server/energy-import/http';
import { ImportError } from '../server/energy-import/parser';
import { workbookFixture } from './fixtures/energyImportWorkbook';

const services: EnergyImportService[] = [];
const directories: string[] = [];
const service = (path = ':memory:') => { const s = new EnergyImportService(path); services.push(s); return s; };
afterEach(async () => { for (const s of services.splice(0)) if (s.db.isOpen) s.close(); for (const dir of directories.splice(0)) await rm(dir, { recursive: true, force: true }); });

describe('real energy import backend', () => {
  it('rejects product names on economic metrics without allowing hidden duplicate identities',async()=>{
    const s=service();const b=await s.upload(await workbookFixture(w=>{
      for(const r of [16,17])for(const [col,value]of Object.entries({B:'经济指标',C:'工业总产值',D:r===16?'产品A':'产品B',E:'企业',F:'全厂',I:r===16?100:200}))w.getWorksheet('运营数据')!.getCell(col+r).value=value;
    }),'非产品重复.xlsx',2026,false);
    const rows=b.items.filter(i=>i.kind==='metric');expect(rows).toHaveLength(2);expect(new Set(rows.map(i=>i.key)).size).toBe(1);expect(rows.every(i=>i.status==='blocked')).toBe(true);expect(rows[0].issue).toContain('请清空D16');expect(()=>s.commit(b.id,b.revision)).toThrow();expect(s.records(2026)).toEqual([]);
  });
  it('updates one legacy non-product record but blocks ambiguous legacy duplicates without changing them',async()=>{
    const s=service();const bytes=await workbookFixture(w=>{for(const [c,v]of Object.entries({B18:'经济指标',C18:'工业总产值',E18:'企业',F18:'全厂',I18:100}))w.getWorksheet('运营数据')!.getCell(c).value=v;});
    const b=await s.upload(bytes,'经济.xlsx',2026,false);s.commit(b.id,b.revision);const metric=s.records(2026).find(i=>i.kind==='metric')!;
    const legacy={...metric,key:JSON.stringify(['metric','企业','企业','工业总产值','残留产品A'])};
    s.db.prepare('DELETE FROM import_records WHERE year=? AND key=?').run(2026,metric.key);s.db.prepare('INSERT INTO import_records VALUES (?,?,?)').run(2026,legacy.key,JSON.stringify(legacy));
    const revised=await s.upload(await workbookFixture(w=>{for(const [c,v]of Object.entries({B18:'经济指标',C18:'工业总产值',E18:'企业',F18:'全厂',I18:200}))w.getWorksheet('运营数据')!.getCell(c).value=v;}),'更新.xlsx',2026,false);
    const row=revised.items.find(i=>i.kind==='metric')!;expect(row.action).toBe('update');expect(row.key).toBe(legacy.key);const chosen=s.review(revised.id,revised.revision,{excluded:[],resolutions:{[row.id]:'file'}});s.commit(chosen.id,chosen.revision);expect(s.records(2026).filter(i=>i.kind==='metric')).toHaveLength(1);
    const duplicate={...legacy,key:JSON.stringify(['metric','企业','企业','工业总产值','残留产品B'])};s.db.prepare('INSERT INTO import_records VALUES (?,?,?)').run(2026,duplicate.key,JSON.stringify(duplicate));
    const before=s.records(2026);const ambiguous=await s.upload(bytes,'重复检查.xlsx',2026,false);expect(ambiguous.canCommit).toBe(false);expect(ambiguous.items.find(i=>i.kind==='metric')!.issue).toContain('重复记录');expect(s.records(2026)).toEqual(before);
  });
  it('keeps mismatched output-alias parameters visible and blocked for existing or same-batch energy',async()=>{
    for(const existing of [false,true]){
      const s=service();if(existing){const first=await s.upload(await workbookFixture(),'首次.xlsx',2026,false);s.commit(first.id,first.revision);}
      const b=await s.upload(await workbookFixture(w=>{
        const sheet=w.getWorksheet('能源品种')!;const r=existing?8:13;for(const [col,value]of Object.entries({B:'产出能源',C:'电力（产出）',D:'kWh',E:.2,F:'kgce/kWh'}))sheet.getCell(col+r).value=value;
        w.getWorksheet('能源消费')!.getCell('I6').value=101;
      }),'别名冲突.xlsx',2026,false);
      expect(b.items.some(i=>i.source.includes(existing?'第8行':'第13行')&&i.status==='blocked'&&i.issue?.includes('折标参数不一致'))).toBe(true);
      const chosen=s.review(b.id,b.revision,{excluded:[],resolutions:Object.fromEntries(b.items.filter(i=>i.conflict).map(i=>[i.id,'file']))});expect(chosen.canCommit).toBe(false);expect(()=>s.commit(chosen.id,chosen.revision)).toThrow();
      const alias=chosen.items.find(i=>i.attributes['来源显示名']==='电力（产出）')!;const excluded=s.review(chosen.id,chosen.revision,{...chosen.decisions,excluded:[alias.id]});expect(excluded.canCommit).toBe(true);
    }
  });
  it('accepts exact decimal totals and equal cumulative supply while still rejecting real differences',async()=>{
    const s=service();const monthly=await s.upload(await workbookFixture(w=>{const sheet=w.getWorksheet('能源消费')!;sheet.getCell('I6').value=.1;sheet.getCell('J6').value=.2;sheet.getCell('V6').value=.3;for(let c=11;c<=20;c++)sheet.getCell(6,c).value=0;}),'小数.xlsx',2026,false);
    expect(monthly.canCommit).toBe(true);expect(monthly.items.find(i=>i.kind==='consumption')!.quantity).toContain('0.3');expect(monthly.report!.quantities.find(q=>q.scope==='企业外部购入')!.monthly).toBe(.3);
    const supply=async(second:number)=>s.upload(await workbookFixture(w=>{const sheet=w.getWorksheet('能源消费')!;sheet.getCell('I6').value=.3;sheet.getCell('J6').value=null;const ts=w.getWorksheet('能源转换与外供')!;for(const [cell,value]of Object.entries({B48:'电力',C48:'A',F48:'企业能源直接外供',I48:.1,B49:'电力',C49:'B',F49:'企业能源直接外供',I49:second}))ts.getCell(cell).value=value;}),'小数外供.xlsx',2026,false);
    expect((await supply(.2)).canCommit).toBe(true);const excess=await supply(.200000001);expect(excess.canCommit).toBe(false);expect(excess.items.some(i=>i.issue?.includes('超过可供量'))).toBe(true);
  });
  it('returns the real system annual amount including zero in unresolved previews',async()=>{
    const s=service();const fill=(annual:number)=>workbookFixture(w=>{for(const [c,v]of Object.entries({B18:'运行指标',C18:'办公建筑面积',E18:'企业',F18:'全厂',V18:annual}))w.getWorksheet('运营数据')!.getCell(c).value=v;});
    const first=await s.upload(await fill(3200),'原面积.xlsx',2026,false);s.commit(first.id,first.revision);const changed=await s.upload(await fill(3300),'新面积.xlsx',2026,false);const row=changed.items.find(i=>i.kind==='metric')!;expect(row.data?.systemAnnual).toBe(3200);expect(row.data?.annual).toBe(3300);expect(row.status).toBe('pending');
    const selected=s.review(changed.id,changed.revision,{excluded:[],resolutions:{[row.id]:'system'}});expect(selected.items.find(i=>i.id===row.id)!.data?.annual).toBe(3200);
    const z=service();const zero=await z.upload(await workbookFixture(w=>{const sheet=w.getWorksheet('能源消费')!;sheet.getCell('I6').value=null;sheet.getCell('J6').value=null;sheet.getCell('V6').value=0;}),'零值.xlsx',2026,false);z.commit(zero.id,zero.revision);
    const next=await z.upload(await workbookFixture(w=>w.getWorksheet('能源消费')!.getCell('V6').value=400),'补录.xlsx',2026,false);expect(next.items.find(i=>i.kind==='consumption')!.data?.systemAnnual).toBe(0);
  });
  it('reuses the saved device output definition when only output quantities are supplied',async()=>{
    const s=service();const first=await s.upload(await workbookFixture(w=>{
      const set=(name:string,values:Record<string,string|number>)=>{for(const [cell,value]of Object.entries(values))w.getWorksheet(name)!.getCell(cell).value=value;};
      set('用能单元',{B8:'非生产类用能单元',C8:'供能系统',D8:'动力中心',B22:'动力中心',E22:'发电系统',G22:'电力',H22:'电力'});set('重点设备',{B8:'动力中心／发电系统（二级）',D8:'发电机',E8:'动力设备',G8:'发电量',H8:'电力'});set('设备产出数据',{G7:'kWh',H7:60});
    }),'首次.xlsx',2026,false);s.commit(first.id,first.revision);
    const next=await s.upload(await workbookFixture(w=>{const sheet=w.getWorksheet('设备产出数据')!;sheet.getCell('B7').value='发电机【动力中心 / 发电系统】';sheet.getCell('G7').value='kWh';sheet.getCell('H7').value=70;}),'只补产出.xlsx',2026,false);
    const output=next.items.find(i=>i.kind==='output')!;expect(output.attributes['产出口径']).toBe('发电量');expect(output.action).toBe('update');expect(output.status).toBe('pending');const selected=s.review(next.id,next.revision,{excluded:[],resolutions:{[output.id]:'file'}});expect(selected.canCommit).toBe(true);s.commit(selected.id,selected.revision);expect(s.records(2026).filter(i=>i.kind==='output')).toHaveLength(1);expect(s.records(2026).find(i=>i.kind==='output')!.data!.months[0]).toBe(70);
  });
  it('previews exclusion dependencies without persisting decisions or changing the revision',async()=>{
    const s=service();const batch=await s.upload(await workbookFixture(),'排除预检.xlsx',2026,false);
    const energy=batch.items.find(i=>i.kind==='energy')!;
    const decisions={excluded:[energy.id],resolutions:{}};
    const preview=s.review(batch.id,batch.revision,decisions,true);
    expect(preview.items.find(i=>i.kind==='consumption')!.status).toBe('blocked');expect(preview.canCommit).toBe(false);
    expect(s.get(batch.id).decisions.excluded).toEqual([]);expect(s.get(batch.id).revision).toBe(batch.revision);expect(s.records(2026)).toEqual([]);
    s.commit(batch.id,batch.revision);
    const second=await s.upload(await workbookFixture(w=>{w.getWorksheet('能源消费')!.getCell('I6').value=101;}),'沿用已有资料.xlsx',2026,false);
    const sameEnergy=second.items.find(i=>i.kind==='energy')!;
    const retained=s.review(second.id,second.revision,{excluded:[sameEnergy.id],resolutions:{}},true);
    expect(retained.items.find(i=>i.kind==='consumption')!.issue).not.toContain('缺少能源品种');
    expect(s.get(second.id).decisions.excluded).toEqual([]);
  });
  it('keeps the V2 downloadable template empty while ignoring inline reference bands',async()=>{
    const s=service();
    await expect(s.upload(await readFile('src/modules/data-management/energy-import-review-20261112.xlsx'),'空白模板.xlsx',2026,true)).rejects.toMatchObject({code:'EMPTY_FILE'});
  });
  it('imports RDF when the enterprise explicitly selects it in the template', async () => {
    const s = service();
    const bytes = await workbookFixture((workbook) => {
      const sheet = workbook.getWorksheet('能源品种')!;
      expect(sheet.getCell('L9').text).toBe('RDF');
      expect(sheet.getCell('Q38').text).toBe('RDF');
      sheet.getCell('B9').value = '可再生及替代能源';
      sheet.getCell('C9').value = 'RDF';
    });
    const batch = await s.upload(bytes, '企业选填品种.xlsx', 2026, false);
    const rdf = batch.items.filter((item) => item.attributes['名称'] === 'RDF');
    expect(rdf).toHaveLength(1);
    expect(rdf[0]).toMatchObject({ kind: 'energy', attributes: { '计量单位': 't', '折标单位': 'tce/t' } });
    expect(batch.canCommit).toBe(true);
  });
  it('continues to accept the supported V1 template',async()=>{
    const s=service();const batch=await s.upload(await workbookFixture(),'V1模板.xlsx',2026,false);
    expect(batch.items).toHaveLength(3);expect(batch.canCommit).toBe(true);
  });
  it('accepts a partial batch without requiring enterprise consumption or cost records',async()=>{
    const s=service();const batch=await s.upload(await workbookFixture(w=>{
      const consumption=w.getWorksheet('能源消费')!;for(const cell of ['B6','C6','F6','I6','J6'])consumption.getCell(cell).value=null;
      const cost=w.getWorksheet('能源成本')!;for(const cell of ['B6','D6','E6'])cost.getCell(cell).value=null;
    }),'仅能源品种.xlsx',2026,false);
    expect(batch.items).toHaveLength(1);expect(batch.requirements).toEqual([]);expect(batch.canCommit).toBe(true);
    expect(batch.report!.checks.find(c=>c.id==='references')!.result).toBe('not_applicable');
  });
  it('maps output display names into the physical energy pool',async()=>{
    const s=service();const batch=await s.upload(await workbookFixture(w=>{
      const set=(name:string,values:Record<string,string|number>)=>{for(const [cell,value]of Object.entries(values))w.getWorksheet(name)!.getCell(cell).value=value;};
      set('能源品种',{B13:'产出能源',C13:'蒸汽（产出）'});
      set('用能单元',{B8:'非生产类用能单元',C8:'供能系统',D8:'动力中心',B22:'动力中心',E22:'锅炉系统',G22:'电力',H22:'蒸汽（产出）'});
      set('能源转换与外供',{B6:'锅炉系统【动力中心】',I6:20});
    }),'内部产出.xlsx',2026,false);
    expect(batch.items.some(i=>i.kind==='energy'&&i.attributes['名称']==='蒸汽')).toBe(true);
    expect(batch.items.some(i=>i.kind==='energy'&&i.attributes['名称']==='蒸汽（产出）')).toBe(false);
    expect(batch.items.find(i=>i.kind==='conversion')?.attributes['产出能源']).toBe('蒸汽');
    expect(batch.counts.blocked).toBe(0);expect(batch.requirements).toEqual([]);expect(batch.canCommit).toBe(true);
  });
  it('does not trust a modified hidden output-energy mapping from the uploaded file',async()=>{
    const s=service();const batch=await s.upload(await workbookFixture(w=>{
      const energy=w.getWorksheet('能源品种')!;energy.getCell('AH7').value='电力（产出）';energy.getCell('AI7').value='柴油';energy.getCell('B13').value='产出能源';energy.getCell('C13').value='电力（产出）';
    }),'篡改映射.xlsx',2026,false);
    expect(batch.items.some(i=>i.kind==='energy'&&i.attributes['名称']==='柴油'&&i.attributes['来源显示名']==='电力（产出）')).toBe(false);
    expect(batch.items.filter(i=>i.kind==='energy'&&i.attributes['名称']==='电力')).toHaveLength(1);
  });
  it('finds the external-supply block after blank instruction rows are removed and reads its first and last records',async()=>{
    const s=service();const batch=await s.upload(await workbookFixture(w=>{
      const sheet=w.getWorksheet('能源转换与外供')!;
      sheet.spliceRows(39,5);
      for(const [address,value]of Object.entries({B43:'电力',C43:'园区A',F43:'企业能源直接外供',I43:40,B82:'电力',C82:'园区B',F82:'企业能源直接外供',I82:20}))sheet.getCell(address).value=value;
    }),'表头42行.xlsx',2026,false);
    expect(batch.canCommit).toBe(true);const rows=batch.items.filter(i=>i.kind==='external');expect(rows).toHaveLength(2);
    expect(rows.map(i=>i.source)).toEqual(['能源转换与外供 · 第43行','能源转换与外供 · 第82行']);expect(rows.map(i=>i.data!.months[0])).toEqual([40,20]);
  });
  it('rejects misplaced months and duplicate external-supply headers after locating the block',async()=>{
    const s=service();const invalid=await workbookFixture(w=>{const sheet=w.getWorksheet('能源转换与外供')!;sheet.spliceRows(39,5);sheet.getCell('J42').value='3月外供';});
    await expect(s.upload(invalid,'月份错位.xlsx',2026,false)).rejects.toThrow('J42表头不符合当前模板：应为“2月外供”，实际为“3月外供”');
    const duplicate=await workbookFixture(w=>{const sheet=w.getWorksheet('能源转换与外供')!;for(let c=1;c<=22;c++)sheet.getCell(90,c).value=sheet.getCell(47,c).value;});
    await expect(s.upload(duplicate,'重复表头.xlsx',2026,false)).rejects.toThrow('未找到唯一');
  });
  it('ignores standard area display formulas in blank rows and their stale caches without creating phantom records',async()=>{
    const s=service();const batch=await s.upload(await workbookFixture(w=>{
      const sheet=w.getWorksheet('运营数据')!;
      for(let r=19;r<=75;r++)for(let c=9;c<=20;c++)sheet.getCell(r,c).value={formula:`IF($AG${r}=1,IF(AND(ISNUMBER($V${r}),$V${r}>0),$V${r},""),"")`,result:999};
    }),'空白公式.xlsx',2026,false);
    expect(batch.canCommit).toBe(true);expect(batch.items).toHaveLength(3);expect(batch.items.some(i=>i.category==='运营数据')).toBe(false);
    const invalid=await s.upload(await workbookFixture(w=>{w.getWorksheet('运营数据')!.getCell('I19').value={formula:'1+1',result:2};}),'未知公式.xlsx',2026,false);
    expect(invalid.canCommit).toBe(false);expect(invalid.items.find(i=>i.source==='运营数据 · 第19行')!.issue).toContain('I19须填写');
  });
  it('keeps explicit annual zero distinct from blank and rejects zero annual area',async()=>{
    const s=service();const batch=await s.upload(await workbookFixture(w=>{const sheet=w.getWorksheet('能源消费')!;sheet.getCell('I6').value=null;sheet.getCell('J6').value=null;sheet.getCell('V6').value=0;}),'zero.xlsx',2026,false);
    expect(batch.canCommit).toBe(true);s.commit(batch.id,batch.revision);const saved=s.records(2026).find(i=>i.kind==='consumption')!;expect(saved.data!.annual).toBe(0);expect(saved.data!.months.every(v=>v===null)).toBe(true);
    const area=await s.upload(await workbookFixture(w=>{const sheet=w.getWorksheet('运营数据')!;for(const [cell,value]of Object.entries({B18:'运行指标',C18:'办公建筑面积',E18:'企业',F18:'全厂',V18:0}))sheet.getCell(cell).value=value;}),'area.xlsx',2026,false);expect(area.canCommit).toBe(false);expect(area.items.find(i=>i.attributes['指标']==='办公建筑面积')!.issue).toContain('大于0');
  });
  it('parses the eight sheets, connects devices by file key, and preserves source and annual-area facts',async()=>{
    const s=service();const bytes=await workbookFixture(w=>{
      const set=(name:string,values:Record<string,string|number>)=>{for(const [cell,value]of Object.entries(values))w.getWorksheet(name)!.getCell(cell).value=value;};
      set('用能单元',{B8:'非生产类用能单元',C8:'供能系统',D8:'动力中心',B22:'动力中心',E22:'发电系统',G22:'电力',H22:'电力'});
      set('重点设备',{B8:'动力中心／发电系统（二级）',D8:'发电机',E8:'动力设备',G8:'发电量',H8:'电力'});
      set('设备产出数据',{G7:'kWh',H7:60});
      set('能源转换与外供',{B6:'发电系统【动力中心】',I6:60,I19:5,B48:'发电系统【动力中心】',C48:'园区A',F48:'转换/回收产出外供',I48:20});
      set('运营数据',{B6:'产品A',D6:'t',B16:'产量指标',C16:'产品产量',D16:'产品A',E16:'企业',F16:'全厂',I16:5,B18:'运行指标',C18:'办公建筑面积',E18:'企业',F18:'全厂',V18:1000});
    });
    const batch=await s.upload(bytes,'八表.xlsx',2026,false);expect(batch.requirements).toEqual([]);expect(batch.counts.blocked).toBe(0);expect(batch.canCommit).toBe(true);
    expect(new Set(batch.items.map(i=>i.category)).size).toBe(8);const output=batch.items.find(i=>i.kind==='output')!;
    expect(output.object).toContain('发电机');expect(output.data!.months[0]).toBe(60);expect(output.refs[0].key).toBe(batch.items.find(i=>i.kind==='device')!.key);
    const area=batch.items.find(i=>i.attributes['指标']==='办公建筑面积')!;expect(area.data!.annual).toBe(1000);expect(area.data!.months.every(v=>v===null)).toBe(true);
    s.commit(batch.id,batch.revision);expect(s.records(2026).find(i=>i.kind==='loss')!.data!.months.slice(0,2)).toEqual([5,null]);
  });
  it('blocks cumulative external supply and source reductions that invalidate already saved recipients',async()=>{
    const s=service();const fill=(w:Workbook)=>{const sheet=w.getWorksheet('能源转换与外供')!;for(const [cell,value]of Object.entries({B48:'电力',C48:'园区A',F48:'企业能源直接外供',I48:60,B49:'电力',C49:'园区B',F49:'企业能源直接外供',I49:50}))sheet.getCell(cell).value=value;};
    const tooMuch=await s.upload(await workbookFixture(fill),'超量.xlsx',2026,false);expect(tooMuch.canCommit).toBe(false);expect(tooMuch.items.find(i=>i.kind==='external')!.issue).toContain('超过可供量');
    const valid=await s.upload(await workbookFixture(w=>{fill(w);w.getWorksheet('能源转换与外供')!.getCell('I49').value=30;}),'有效.xlsx',2026,false);expect(valid.canCommit).toBe(true);s.commit(valid.id,valid.revision);
    const reduced=await s.upload(await workbookFixture(w=>{w.getWorksheet('能源消费')!.getCell('I6').value=80;}),'降低来源.xlsx',2026,false);const fuel=reduced.items.find(i=>i.kind==='consumption')!;
    const selected=s.review(reduced.id,reduced.revision,{excluded:[],resolutions:{[fuel.id]:'file'}});expect(selected.canCommit).toBe(false);expect(selected.items.find(i=>i.kind==='consumption')!.issue).toContain('累计外供');
  });
  it('rolls back earlier inserts and audit entries when a later row fails',async()=>{
    const s=service();const batch=await s.upload(await workbookFixture(),'a.xlsx',2026,false);
    s.db.exec(`CREATE TRIGGER reject_cost BEFORE INSERT ON import_records WHEN NEW.key LIKE '["cost"%' BEGIN SELECT RAISE(ABORT,'later row failed'); END`);
    expect(()=>s.commit(batch.id,batch.revision)).toThrow('later row failed');expect(s.records(2026)).toEqual([]);expect(s.audit(batch.id)).toEqual([]);
    s.db.exec('DROP TRIGGER reject_cost');expect(s.commit(batch.id,batch.revision).state).toBe('committed');
  });
  it('parses actual cell values, does not save a preview, persists a confirmed batch and its provenance', async () => {
    const dir=await mkdtemp(join(tmpdir(),'energy-import-')); directories.push(dir); const path=join(dir,'data.sqlite');
    const s=service(path); const batch=await s.upload(await workbookFixture(), '收资.xlsx',2026,false);
    expect(batch.items).toHaveLength(3); expect(batch.canCommit).toBe(true); expect(s.records(2026)).toHaveLength(0);
    const done=s.commit(batch.id,batch.revision); expect(done.state).toBe('committed'); expect(s.audit(batch.id)).toHaveLength(3);
    expect(s.commit(batch.id,batch.revision)).toEqual(done); expect(s.audit(batch.id)).toHaveLength(3);
    s.close(); const reopened=service(path); const consumption=reopened.records(2026).find((i)=>i.kind==='consumption')!;
    expect(consumption.data!.months.slice(0,3)).toEqual([100,200,null]); expect(consumption.fileName).toBe('收资.xlsx');
    expect(reopened.records(2025)).toEqual([]);
  });
  it('skips repeats and requires explicit overwrite for zero while preserving blank months', async () => {
    const s=service(); const bytes=await workbookFixture(); const first=await s.upload(bytes,'first.xlsx',2026,false); s.commit(first.id,first.revision);
    const same=await s.upload(bytes,'same.xlsx',2026,false); expect(same.counts.skipped).toBe(3); expect(same.canCommit).toBe(false);
    const changed=await s.upload(await workbookFixture((w)=>{ const t=w.getWorksheet('能源消费')!;t.getCell('I6').value=null;t.getCell('J6').value=0; }),'zero.xlsx',2026,false);
    const item=changed.items.find((i)=>i.kind==='consumption')!; expect(item.status).toBe('pending'); expect(item.data!.months.slice(0,2)).toEqual([100,0]);
    expect(()=>s.commit(changed.id,changed.revision)).toThrow('尚有问题');
    const reviewed=s.review(changed.id,changed.revision,{excluded:[],resolutions:{[item.id]:'file'}}); expect(reviewed.canCommit).toBe(true);
    s.commit(reviewed.id,reviewed.revision); expect(s.records(2026).find((i)=>i.kind==='consumption')!.data!.months.slice(0,2)).toEqual([100,0]);
  });
  it('keeps unchanged records when the user chooses system values', async()=>{
    const s=service();const first=await s.upload(await workbookFixture(),'a.xlsx',2026,false);s.commit(first.id,first.revision);
    const next=await s.upload(await workbookFixture(w=>{w.getWorksheet('能源消费')!.getCell('J6').value=0;}),'b.xlsx',2026,false);
    const item=next.items.find(i=>i.kind==='consumption')!;const review=s.review(next.id,next.revision,{excluded:[],resolutions:{[item.id]:'system'}});
    expect(review.counts.skipped).toBe(3);expect(review.canCommit).toBe(false);expect(s.records(2026).find(i=>i.kind==='consumption')!.data!.months[1]).toBe(200);
  });
  it('preserves conflicting system values without dropping newly supplied months',async()=>{
    const s=service();const first=await s.upload(await workbookFixture(),'a.xlsx',2026,false);s.commit(first.id,first.revision);
    const next=await s.upload(await workbookFixture(w=>{const sheet=w.getWorksheet('能源消费')!;sheet.getCell('J6').value=0;sheet.getCell('K6').value=50;}),'b.xlsx',2026,false);const item=next.items.find(i=>i.kind==='consumption')!;
    const reviewed=s.review(next.id,next.revision,{excluded:[],resolutions:{[item.id]:'system'}});expect(reviewed.canCommit).toBe(true);s.commit(reviewed.id,reviewed.revision);
    expect(s.records(2026).find(i=>i.kind==='consumption')!.data!.months.slice(0,3)).toEqual([100,200,50]);
  });
  it('invalidates old overwrite choices even when another review action occurs before commit',async()=>{
    const s=service();const first=await s.upload(await workbookFixture(),'first.xlsx',2026,false);s.commit(first.id,first.revision);
    const a=await s.upload(await workbookFixture(w=>{w.getWorksheet('能源消费')!.getCell('J6').value=10;}),'a.xlsx',2026,false);const item=a.items.find(i=>i.kind==='consumption')!;
    const aSelected=s.review(a.id,a.revision,{excluded:[],resolutions:{[item.id]:'file'}});
    const b=await s.upload(await workbookFixture(w=>{w.getWorksheet('能源消费')!.getCell('J6').value=20;}),'b.xlsx',2026,false);const bSelected=s.review(b.id,b.revision,{excluded:[],resolutions:{[item.id]:'file'}});s.commit(b.id,bSelected.revision);
    expect(()=>s.review(a.id,aSelected.revision,aSelected.decisions)).toThrow('旧处理选择尚未应用');expect(s.get(a.id).decisions.resolutions).toEqual({});expect(s.get(a.id).canCommit).toBe(false);
  });
  it('rechecks dependencies while allowing optional records to be excluded',async()=>{
    const s=service(); const batch=await s.upload(await workbookFixture(),'a.xlsx',2026,false);const energy=batch.items.find(i=>i.kind==='energy')!;
    const removed=s.review(batch.id,batch.revision,{excluded:[energy.id],resolutions:{}});
    expect(removed.counts.blocked).toBe(2);expect(removed.canCommit).toBe(false);
    const restored=s.review(batch.id,removed.revision,{excluded:[],resolutions:{}});expect(restored.canCommit).toBe(true);
    const cost=restored.items.find(i=>i.kind==='cost')!;const withoutCost=s.review(batch.id,restored.revision,{excluded:[cost.id],resolutions:{}});
    expect(withoutCost.requirements).toEqual([]);expect(withoutCost.canCommit).toBe(true);
  });
  it('requires missing-year confirmation, rejects mismatched years, invalid files and changed headers',async()=>{
    const s=service();const bytes=await workbookFixture(w=>{w.getWorksheet('能源品种')!.getCell('B2').value=null;});
    await expect(s.upload(bytes,'a.xlsx',2026,false)).rejects.toMatchObject({code:'YEAR_CONFIRM_REQUIRED'});
    expect((await s.upload(bytes,'a.xlsx',2026,true)).year).toBe(2026);
    await expect(s.upload(await workbookFixture(),'a.xlsx',2025,true)).rejects.toMatchObject({code:'YEAR_MISMATCH'});
    await expect(s.upload(Buffer.from('not excel'),'a.xlsx',2026,false)).rejects.toBeInstanceOf(ImportError);
    await expect(s.upload(await workbookFixture(w=>{w.getWorksheet('能源消费')!.getCell('I5').value='错位';}),'a.xlsx',2026,false)).rejects.toThrow('表头');
  });
  it('rejects illegal numbers and duplicate rows without coercing them to zero',async()=>{
    const s=service();const batch=await s.upload(await workbookFixture(w=>{w.getWorksheet('能源消费')!.getCell('I6').value='未统计';const c=w.getWorksheet('能源成本')!; c.getCell('B7').value='电力';c.getCell('D7').value=0;}),'a.xlsx',2026,false);
    expect(batch.counts.blocked).toBe(2);expect(batch.canCommit).toBe(false);expect(batch.items.find(i=>i.kind==='consumption')!.issue).toContain('I6');
  });
  it('rechecks changed database state before commit and rolls back all rows on a storage failure',async()=>{
    const s=service();const bytes=await workbookFixture();const first=await s.upload(bytes,'a.xlsx',2026,false);const stale=await s.upload(bytes,'b.xlsx',2026,false);s.commit(first.id,first.revision);
    expect(()=>s.commit(stale.id,stale.revision)).toThrow('发生变化');expect(s.records(2026)).toHaveLength(3);
    const updated=await s.upload(await workbookFixture(w=>{w.getWorksheet('能源消费')!.getCell('K6').value=12;}),'c.xlsx',2026,false);
    s.db.exec("CREATE TRIGGER reject_records BEFORE UPDATE ON import_records BEGIN SELECT RAISE(ABORT,'test storage failure'); END");
    expect(()=>s.commit(updated.id,updated.revision)).toThrow('test storage failure');
    expect(s.records(2026).find(i=>i.kind==='consumption')!.data!.months[2]).toBeNull();expect(s.audit(updated.id)).toEqual([]);expect(s.get(updated.id).state).toBe('preview');
    s.db.exec('DROP TRIGGER reject_records');expect(s.commit(updated.id,updated.revision).state).toBe('committed');
  });
  it('serves real upload/review/commit/read endpoints and rejects cross-origin writes and forged choices',async()=>{
    const s=service();const server=createServer(importHandler(s));await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));const addr=server.address();if(!addr||typeof addr==='string')throw Error('no port');
    const base=`http://127.0.0.1:${addr.port}/api/energy-import`;
    try{
      const upload=await fetch(base+'/batches?year=2026&fileName=test.xlsx',{method:'POST',body:await workbookFixture()});expect(upload.status).toBe(201);const batch=await upload.json();
      const invalid=await fetch(base+'/batches/'+batch.id,{method:'PATCH',body:JSON.stringify({revision:batch.revision,decisions:{excluded:['forged'],resolutions:{}}})});expect(invalid.status).toBe(422);
      const energy=batch.items.find((i:{kind:string})=>i.kind==='energy');
      const preview=await fetch(base+'/batches/'+batch.id,{method:'PATCH',body:JSON.stringify({revision:batch.revision,decisions:{excluded:[energy.id],resolutions:{}},previewOnly:true})});expect(preview.status).toBe(200);expect((await preview.json()).canCommit).toBe(false);
      const unchanged=await(await fetch(base+'/batches/'+batch.id)).json();expect(unchanged.decisions.excluded).toEqual([]);expect(unchanged.revision).toBe(batch.revision);
      const done=await fetch(base+'/batches/'+batch.id+'/commit',{method:'POST',body:JSON.stringify({revision:batch.revision})});expect(done.status).toBe(200);
      expect((await (await fetch(base+'/records?year=2026')).json()).items).toHaveLength(3);
      const denied=await fetch(base+'/batches/'+batch.id+'/commit',{method:'POST',headers:{Origin:'https://example.com'},body:'{}'});expect(denied.status).toBe(403);
      expect((await fetch(base+'/records?year=NaN')).status).toBe(422);
    } finally {await new Promise<void>((resolve,reject)=>server.close(error=>error?reject(error):resolve()));}
  });
});
