import { describe, expect, it } from 'vitest';
import { importTableGroups } from '../src/pages/newPrototype/EnergyImportColumns';
import { importSheets, type ImportItem } from '../src/modules/data-management/energyImport';
const item = (patch: Partial<ImportItem> = {}): ImportItem => ({ id:'row',key:'key',kind:'consumption',category:'能源消费',source:'能源消费 · 第6行',object:'车间 / 电力',detail:'不应再放入表格的拼接说明',quantity:'2个月 · 合计0 kWh',action:'add',status:'ready',attributes:{层级:'一级用能单元',对象:'车间',能源:'电力',业务属性:'能源消费'},fields:[],refs:[],errors:[],data:{unit:'kWh',months:[0,0,...Array(10).fill(null)]},...patch });
describe('category-specific single-value columns',()=>{
  it('defines separate business fields for all eight categories',()=>{
    for(const category of importSheets){
      const groups=importTableGroups(category,[]);expect(groups.length).toBeGreaterThan(0);
      for(const group of groups){const labels=group.columns.map(c=>c.label);expect(new Set(labels).size).toBe(labels.length);expect(labels).not.toContain('识别内容 / 核对说明');}
    }
  });
  it('separates unit names, parent and type instead of repeating a path and a paragraph',()=>{
    const row=item({kind:'unit',category:'用能单元',attributes:{名称:'锅炉系统',层级:'二级用能单元',所属一级:'动力中心',类型:'供能子系统',投入能源:'天然气',产出能源:'蒸汽'},data:undefined});
    const group=importTableGroups('用能单元',[row])[0];
    expect(group.columns.map(c=>c.value(row))).toEqual(['锅炉系统','动力中心','供能子系统','天然气','蒸汽']);
  });
  it('keeps zero, unfilled months and annual values distinct',()=>{
    const row=item();const cols=importTableGroups('能源消费',[row])[0].columns;
    expect(cols.find(c=>c.label==='单位')!.value(row)).toBe('kWh');
    expect(cols.find(c=>c.label==='本次采用月数')!.value(row)).toBe(2);
    expect(cols.find(c=>c.label==='采用月份合计')!.value(row)).toBe('0');
    expect(cols.find(c=>c.label==='年度采用值')!.value(row)).toBe('0');
  });
  it('shows annual area once and suppresses unconfirmed adopted totals',()=>{
    const row=item({data:{unit:'m²',months:Array(12).fill(3200),annual:3200,annualOnly:true}});
    const cols=importTableGroups('能源消费',[row])[0].columns;
    expect(cols.find(c=>c.label==='采用月份合计')!.value(row)).toBe('—');
    expect(cols.find(c=>c.label==='年度采用值')!.value(row)).toBe('3,200');
    expect(cols.find(c=>c.label==='采用月份合计')!.value(item({status:'pending'}))).toBe('待确认');
  });
  it('distinguishes adopted monthly totals from annual supplements and incomplete totals',()=>{
    const cols=importTableGroups('能源消费',[])[0].columns;
    const row=item({action:'update',data:{unit:'kWh',months:[10,20,...Array(10).fill(null)],annual:100,systemMonths:[10,...Array(11).fill(null)]}});
    expect(cols.find(c=>c.label==='本次采用月数')!.value(row)).toBe(2);
    expect(cols.find(c=>c.label==='采用月份合计')!.value(row)).toBe('30');
    expect(cols.find(c=>c.label==='年度采用值')!.value(row)).toBe('100');
    const full=item({data:{unit:'kWh',months:Array(12).fill(10)}});
    expect(cols.find(c=>c.label==='年度采用值')!.value(full)).toBe('120');
    expect(cols.find(c=>c.label==='本次采用月数')!.value(item({status:'pending'}))).toBe('待确认');
  });
  it('splits different operating and conversion objects into their own tables',()=>{
    const rows=[item({kind:'product'}),item({kind:'metric'}),item({kind:'allocation'})];
    expect(importTableGroups('运营数据',rows).map(g=>g.title)).toEqual(['产品资料','运营指标','产品能源分配']);
    expect(importTableGroups('能源转换与外供',[item({kind:'conversion'}),item({kind:'loss'}),item({kind:'external'})]).map(g=>g.title)).toEqual(['转换产出','已确认损失','外供']);
  });
});
