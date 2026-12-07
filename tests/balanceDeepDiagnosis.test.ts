import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { createBalanceDiagnosisReader } from '../src/modules/energy-efficiency/balanceDiagnosisReader';
import { createBalanceDiagnosisDocx } from '../src/modules/energy-efficiency/balanceDiagnosisWord';
import { execFileSync } from 'node:child_process';
import { describe, it, expect, vi } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import JSZip from 'jszip';
import { BalanceDiagnosisReport } from '../src/pages/newPrototype/BalanceDiagnosisReport';
import { ThemeDrawer } from '../src/pages/newPrototype/BalanceThemeContent';
import { exportTree } from '../src/pages/newPrototype/BalanceReportPage';
import { BalanceAiService } from '../server/balance-ai/service';
import { diagnosisBudget, type DiagnosisVersion } from '../server/balance-ai/deepDiagnosis';
import { buildBalanceAiFacts } from '../src/pages/newPrototype/balanceAiFacts';
import { buildFlowAnalysisDataset } from '../src/mocks/energyFlowSelector';
import { buildBalanceAiObjects } from '../src/pages/newPrototype/balanceAiWorkflow';

type Input = Parameters<BalanceAiService['diagnose']>[0];
type Target = DiagnosisVersion['targets'][number];
type Draft = {targetKey:string; text?:string; refs:{evidenceId:string;path:string;slot:string}[]; [key:string]:unknown};
const sample = (name:string):Input => ({...JSON.parse(readFileSync('outputs/20261125-balance-acceptance/'+name+'-输入.json','utf8')).snapshot,attachmentIds:[]});
const config={model:'controlled-test',apiKey:'test'};
const out='outputs/20261125-balance-b2';
function save(file:string,data:unknown) {
  if (!process.env.BALANCE_B2_CAPTURE) return;
  mkdirSync(out,{recursive:true});
  writeFileSync(out+'/'+file+'.json',JSON.stringify({说明:'真实确定性诊断及可控模型响应，未调用在线模型',data},null,2));
}
function controlled(change?:(rows:Draft[],attempt:number,targets:Target[])=>void) {
  let attempt=0;
  const transport=vi.fn<typeof fetch>(async (_url,init)=>{
    const body=JSON.parse(String(init?.body));
    const messages=body.messages as {role:string;content:string}[];
    const context=JSON.parse(messages[1].content.split('：').slice(1).join('：'));
    const targets:(Target & {permission:string;options:string[]})[]=context.targets.map((t:Target & {targetKey:string})=>({...t,key:t.targetKey}));
    const toolMessages=messages.filter(m=>m.role==='tool').map(m=>JSON.parse(m.content));
    let message;
    if (!toolMessages.length) {
      const requests:[string,Record<string,unknown>][]=[['get_analysis_scope',{}],['read_balance_diagnosis',{}]];
      for (const id of new Set(targets.map(t=>t.objectId))) {
        if (id!=='enterprise') requests.push(['read_balance_object',{objectId:id}]);
      }
      if(targets.some(t=>t.objectId==='enterprise' && t.kind!=='enterprise')) requests.push(['read_energy_allocation',context.period.grain==='year'?{}:{month:context.period.month}]);
      message={role:'assistant',content:null,tool_calls:requests.map(([name,args],i)=>({id:'call'+i,type:'function',function:{name,arguments:JSON.stringify(args)}}))};
    } else {
      const rows=targets.map((t):Draft=>{
        const refs=toolMessages.flatMap(m=>(m.data?.bindings??[]).flatMap((b:{targetKey:string;slot:string},i:number)=>b.targetKey===t.key?[{evidenceId:m.evidenceId,path:'bindings.'+i,slot:b.slot}]:[]));
        return t.permission==='select' || t.permission==='interpret'
          ? {targetKey:t.key,refs:refs.slice(-2),check:t.options[0],...(t.permission==='interpret' ? {
            priorityReason: '先评估单位业务量用能偏高的环节，因为现有业务量记录可用来筛选可比时段。',
            evidenceReading: '按同一统计范围比较总用能和业务量，再取用能与业务量同时有记录的时段核对分项用量。',
            interpretation: '将单位业务量用能和业务量的变化放在一起看，再核对运行记录能否支持负荷方面的解释。',
            verification: '先对齐计量范围与运行时长。若差异集中在低负荷时段，再检查运行安排。若在相近负荷下仍有差异，再核对分项用量。',
            trialCondition: '确认低负荷时段有可调整的运行安排，并核实设备允许工况。',
            trialMeasure: '在满足现场条件后，选取有独立计量的班次，小范围试调运行安排。',
            trialEvaluation: '在业务量和工况接近的班次对比调整前后的单位业务量用能，同时记录运行时长。',
            trialDecision: '若单位业务量用能下降且生产要求满足，再选同工况班次扩大验证。若效果未复现或运行要求未满足，再暂停试调并复查班次和用能记录。',
          } : {})}
          : {targetKey:t.key,refs:refs.slice(-2),text:'先核对供用记录与负荷的对应关系，再比较相近工况的蒸汽消费。'};
      });
      change?.(rows,++attempt,targets);
      message={role:'assistant',content:JSON.stringify({items:rows})};
    }
    return Response.json({choices:[{finish_reason:'stop',message}]});
  });
  return transport;
}
async function run(input:Input,transport:typeof fetch) {
  const service=new BalanceAiService(config,transport), round=service.diagnose(input);
  const base=service.readDiagnosis(round.analysisId,0);
  const a=service.runDiagnosis(round.analysisId);
  expect(service.runDiagnosis(round.analysisId)).toBe(a);
  await a;
  const completed = service.readDiagnosis(round.analysisId);
  return {service,base:base.result,final:completed.result.revision ? completed.result : completed.assessment ?? completed.result};
}
describe('B2 首次研判',()=>{
  it('保留原生工具调用，模型把工具写进正文时可修正并继续研判', async () => {
    const normal = controlled();
    let first = true;
    const transport: typeof fetch = async (url, init) => {
      const request = JSON.parse(String(init?.body));
      expect(request.response_format).toBeUndefined();
      if (first) {
        expect(request.tool_choice).toBe('required');
        first = false;
        return Response.json({ choices: [{ finish_reason: 'stop', message: {
          content: JSON.stringify({ tool_calls: [] }),
        } }] });
      }
      const response = await normal(url, init);
      const reply = await response.json();
      const message = reply.choices[0].message;
      if (message.tool_calls) {
        expect(request.tool_choice).toBe('required');
        expect(request.messages.at(-1).content).toContain('先通过工具接口读取所需证据');
      } else {
        expect(request.tool_choice).toBeUndefined();
        message.content = JSON.stringify({ ...JSON.parse(message.content), metadata: 'ignored' });
      }
      return Response.json(reply);
    };
    const { final, service } = await run(sample('六月'), transport);
    expect(final.usage.toolCalls).toBeGreaterThan(0);
    expect(final.items.some(item => item.source === 'ai' && item.details.evidenceReading)).toBe(true);
    service.close();
  });
  it('基础版与定稿使用同一计算结果，新增研判进入网页和导出正文', async () => {
    const interpretation = '把单位产品用能与分项用电对照，才能判断增量是否集中在用电。班次用量和运行时长还需核实。';
    const verification = '先核对分表范围和班次时长。若差异集中在停机时段，再评估待机管理。若差异也出现在相近负荷的生产班次，再查运行安排。';
    const mock = controlled((rows, attempt, targets) => {
      const eligible = rows.filter((row, index) => targets[index].kind === 'theme' && row.refs.length >= 2);
      if (attempt === 1) {
        delete eligible[0].interpretation;
        delete eligible[0].verification;
      } else Object.assign(eligible[0], { check: 'load', interpretation, verification });
    });
    const { base, final, service } = await run(sample('六月'), mock);
    expect(base.items.some(item => item.details.interpretation)).toBe(false);
    expect(final.items.find(item => item.details.interpretation)).toMatchObject({
      source: 'ai', validation: 'accepted', details: { check: 'output', interpretation, verification },
    });
    expect(final.diagnosis).toEqual(base.diagnosis);
    const drawer = new DOMParser().parseFromString(renderToStaticMarkup(createElement(ThemeDrawer, {
      diagnosis: base.diagnosis, disabled: false, onQuestion: vi.fn(),
    })), 'text/html');
    const opportunity = drawer.querySelector('.drawer-energy-opportunity')!;
    expect(drawer.querySelector('.drawer-energy-lead')).toBeNull();
    expect(opportunity.textContent).not.toContain('AI 核查建议');
    expect(opportunity.querySelector('h4')?.textContent).toContain('优先核查电力单耗');
    expect(opportunity.querySelector('dl')?.textContent).toMatch(/39,452\s*kWh/);
    expect(opportunity.querySelector('dl')?.textContent).toContain('+9.46%');
    expect(opportunity.querySelector('dl')?.textContent).not.toContain('9.36%');
    expect(opportunity.querySelector('p')?.textContent).toContain('综合能耗仍上升 1.15%');
    expect(opportunity.querySelector('p')?.textContent).toContain('单位产品综合能耗上升 9.36%');
    expect(opportunity.querySelector('dl')?.textContent).toContain('重点核查指标');
    expect(opportunity.querySelector('button[aria-expanded]')).toBeNull();
    expect(drawer.querySelector('.energy-theme > .energy-chart')).toBeNull();
    expect(drawer.querySelectorAll('.drawer-energy-opportunity')).toHaveLength(1);
    expect(opportunity.textContent).not.toContain('历史业务量最接近月份');
    expect(base.diagnosis.analysis?.optimizationOpportunities?.[0]?.presentation?.references).toBeUndefined();
    expect(opportunity.querySelector('table')?.textContent).toMatch(/2026年5月2026年6月.*单位产品综合能耗/);
    expect(opportunity.querySelector('section[aria-labelledby]')?.textContent).toContain('优化行动建议');
    const aiDrawer = new DOMParser().parseFromString(renderToStaticMarkup(createElement(ThemeDrawer, {
      diagnosis: final.diagnosis, version: final, disabled: false, onQuestion: vi.fn(),
    })), 'text/html');
    expect(aiDrawer.body.textContent).toContain('能效优化机会');
    const aiOpportunity = aiDrawer.querySelector('.drawer-energy-opportunity');
    expect(aiOpportunity?.textContent).not.toContain(interpretation);
    expect(aiOpportunity?.textContent).not.toContain('若差异集中在停机时段，再评估待机管理');
    expect(aiOpportunity?.textContent).toContain('优化行动建议');
    expect(aiOpportunity?.textContent).toContain('措施评估');
    expect(aiOpportunity?.textContent).toContain('效果复测');
    expect(aiOpportunity?.querySelectorAll('li > p[data-indent]')).toHaveLength(2);
    expect(aiOpportunity?.textContent).not.toContain('暂停试调并复查班次和用能记录');
    const judgment = aiDrawer.querySelector('[aria-label="AI智能研判"]');
    expect(judgment?.querySelectorAll('p[data-indent]')).toHaveLength(4);
    expect(judgment?.textContent).toContain('分析能效提升空间，辅助能源平衡与运行优化');
    expect(judgment?.textContent).toContain(interpretation);
    expect(judgment?.textContent).toContain('若差异集中在停机时段，再评估待机管理');
    expect(judgment?.textContent).toContain('暂停试调并复查班次和用能记录');
    const report = (version: DiagnosisVersion) => {
      const markup = renderToStaticMarkup(createElement(BalanceDiagnosisReport, {
        diagnosis: version.diagnosis, version, title: '能效分析报告', scope: '全企业',
        period: '2026年6月', cutoff: '未记录', generatedAt: version.createdAt,
      }));
      return new DOMParser().parseFromString(markup, 'text/html').querySelector('article')!;
    };
    const baseReport = report(base);
    expect(baseReport.textContent).toContain('本期重要观察');
    expect(baseReport.textContent).not.toContain('历史业务量最接近月份');
    expect(baseReport.textContent).not.toContain(interpretation);
    const opportunityTitles = base.diagnosis.analysis?.optimizationOpportunities?.map(item => item.title);
    const overviewOpportunities = (article: Element) =>
      [...article.querySelectorAll('#overview [aria-label="能效优化机会"] h4')].map(heading => heading.textContent);
    expect(opportunityTitles?.length).toBeGreaterThan(0);
    expect(overviewOpportunities(baseReport)).toEqual(opportunityTitles);
    const finalizedReport = report(final);
    expect(finalizedReport.querySelector('#overview .energy-lead p')?.hasAttribute('data-report-prose')).toBe(true);
    const chartConclusions = [...finalizedReport.querySelectorAll('.energy-chart aside p')];
    expect(chartConclusions.length).toBeGreaterThan(0);
    expect(chartConclusions.every(paragraph => paragraph.hasAttribute('data-report-prose'))).toBe(true);
    expect(finalizedReport.querySelector('#diagnostics .verification-line')?.hasAttribute('data-report-prose')).toBe(true);
    expect(finalizedReport.querySelector('header .meta')?.hasAttribute('data-report-prose')).toBe(false);
    expect(finalizedReport.querySelector('#overview')?.textContent).toContain('系统分析 · 本期核心判断');
    expect(finalizedReport.querySelector('#diagnostics')?.textContent).toContain('AI 专题研判');
    expect(overviewOpportunities(finalizedReport)).toEqual(opportunityTitles);
    expect(finalizedReport.querySelector('#overview')?.textContent).toContain('因为现有业务量记录可用来筛选可比时段');
    const sourceAnchor = finalizedReport.querySelector('#overview a[href^="#evidence-item-"]')?.getAttribute('href');
    expect(sourceAnchor && finalizedReport.querySelector(sourceAnchor)?.closest('#evidence')).toBeTruthy();
    expect(finalizedReport.querySelector('#evidence')?.textContent).toContain('再取用能与业务量同时有记录的时段');
    expect(finalizedReport.querySelector('#diagnostics')?.textContent).toContain(interpretation);
    expect(finalizedReport.querySelector('#actions')?.textContent).toContain('小范围试调运行安排');
    expect(finalizedReport.querySelector('#actions')?.textContent).toContain('暂停试调并复查班次和用能记录');
    expect(baseReport.querySelector('#actions')?.textContent).not.toContain('根据结果决定下一步');
    expect(finalizedReport.querySelector('#actions')?.textContent).toContain(verification);
    expect(JSON.stringify(exportTree(finalizedReport.querySelector('#overview')!))).toContain('能效优化机会');
    expect(JSON.stringify(exportTree(finalizedReport.querySelector('#actions')!))).toContain('暂停试调并复查班次和用能记录');
    expect(JSON.stringify(exportTree(finalizedReport))).toContain(verification);
    const file = await createBalanceDiagnosisDocx(finalizedReport);
    const bytes = await new Promise<ArrayBuffer>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result as ArrayBuffer);
      reader.onerror = reject;
      reader.readAsArrayBuffer(file);
    });
    const doc = await JSZip.loadAsync(bytes);
    const word = await doc.file('word/document.xml')!.async('string');
    const styles = await doc.file('word/styles.xml')!.async('string');
    expect(styles).toMatch(/w:styleId="ReportBody"[\s\S]*?w:firstLineChars="200"/);
    const paragraphs = new DOMParser().parseFromString(word, 'application/xml').getElementsByTagName('w:p');
    const interpretationParagraph = [...paragraphs].find(paragraph => paragraph.textContent?.includes(interpretation));
    expect(interpretationParagraph?.getElementsByTagName('w:pStyle')[0]?.getAttribute('w:val')).toBe('ReportBody');
    expect(word).toContain('能效优化机会');
    expect(word).toContain('AI 专题研判');
    expect(word).not.toContain('历史业务量最接近月份');
    expect(word).toContain(verification);
    expect(word).toContain('小范围试调运行安排');
    expect(word).toContain('暂停试调并复查班次和用能记录');
    service.close();
  });
  it('强度专题串用分配差额时，剔除新增研判并保留已选核查路径', async () => {
    const { final, service } = await run(sample('六月'), controlled((rows, _, targets) => {
      const index = targets.findIndex((target, i) => target.kind === 'theme' && rows[i].check === 'output');
      rows[index].interpretation = '用电变化需要和产量一起看。';
      rows[index].verification = '先重算差额。若差额仍有偏离，再核对去向。若账目对得上，再看班次。';
    }));
    const rejected = final.audit.find(item => item.reason.includes('不能引用分配差额'));
    expect(rejected).toBeDefined();
    expect(final.items.find(item => item.targetKey === rejected?.targetKey)).toMatchObject({ source: 'ai', details: { check: 'output' } });
    expect(final.items.find(item => item.targetKey === rejected?.targetKey)?.details.interpretation).toBeUndefined();
    expect(final.items.find(item => item.targetKey === rejected?.targetKey)?.details.priorityReason).toBeTruthy();
    expect(final.items.find(item => item.targetKey === rejected?.targetKey)?.details.trialMeasure).toBeUndefined();
    service.close();
  });
  it('试验后决策缺少复查条件时，保留已经通过的试验与复测方案', async () => {
    const { final, service } = await run(sample('六月'), controlled((rows, _, targets) => {
      const index = targets.findIndex((target, i) => target.kind === 'theme' && rows[i].check === 'output');
      rows[index].trialDecision = '若电耗下降，再立即推广。';
    }));
    const rejected = final.audit.find(item => item.reason.includes('试验后决策需与复测方案对应'));
    const item = final.items.find(item => item.targetKey === rejected?.targetKey);
    expect(item?.details.trialEvaluation).toBeTruthy();
    expect(item?.details.trialDecision).toBeUndefined();
    service.close();
  });
  it('生产车间的核查路径无效时，独立采纳有证据的具体试验方案', async () => {
    const { final, service } = await run(sample('六月'), controlled((rows, _, targets) => {
      const index = targets.findIndex(target => target.kind === 'theme' && target.object === '生产车间B');
      rows[index].check = '自行核查';
      rows[index].trialCondition = '试验前须证实存在可调整的待机时段，并确认设备允许工况。';
      rows[index].trialMeasure = '在独立计量班次缩短已确认可调整的待机时段。';
    }));
    const target = final.targets.find(item => item.kind === 'theme' && item.object === '生产车间B');
    const item = final.items.find(item => item.targetKey === target?.key);
    expect(item?.details.check).toBeUndefined();
    expect(item?.details.trialCondition, JSON.stringify(final.audit)).toBe('试验前须证实存在可调整的待机时段，并确认设备允许工况。');
    expect(item?.details.trialMeasure).toBe('在独立计量班次缩短已确认可调整的待机时段。');
    expect(item?.details.trialDecision).toBeTruthy();
    service.close();
  });
  it('取证后的模型输出截断时，沿用现有证据补写完整报告', async () => {
    const transport = controlled();
    let calls = 0;
    const { final, service } = await run(sample('六月'), async (url, init) => {
      calls++;
      if (calls === 2) return Response.json({ choices: [{ finish_reason: 'length', message: { content: '{"items":[' } }] });
      return transport(url, init);
    });
    expect(calls).toBe(3);
    expect(final.items.some(item => item.details.trialMeasure)).toBe(true);
    expect(final.usage.failure).toBeUndefined();
    service.close();
  });
  it('核查路径通过而四章缺失时，从同对象证据补写一次', async () => {
    const report = {
      priorityReason: '用电增加而产量下降，先核对相近产量班次的用电。',
      evidenceReading: '对照分项电量与相近产量月份的台账，缩小核查范围。',
      interpretation: '待核实的原因是停机时段仍有辅助用电。',
      verification: '先取班次电量和运行时长。若停机时段差异集中，再查辅助用电。若生产时段也有差异，再查负荷。',
      trialCondition: '确认待机时段可以调整，且满足设备允许工况和生产要求。',
      trialMeasure: '选独立计量班次，小范围试调启停安排以缩短可调整的待机时段。',
      trialEvaluation: '在产品和产量接近的班次复测待机电量和单位产品电耗，同时核对质量。',
      trialDecision: '若待机电量下降且产品质量满足要求，再增加可比班次扩大验证。若电耗未下降或质量异常，再停止试调并复查设备运行记录。',
    };
    const normal = controlled(rows => {
      for (const row of rows) for (const field of Object.keys(report)) delete row[field];
    });
    const transport = vi.fn<typeof fetch>(async (url, init) => {
      const body = JSON.parse(String(init?.body));
      if (body.tools) return normal(url, init);
      const subjects = JSON.parse(body.messages[1].content) as Array<{ targetKey: string; object: string }>;
      const target = subjects.find(item => item.object === '生产车间B')!;
      return Response.json({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ items: [{ targetKey: target.targetKey, ...report }] }) } }] });
    });
    const { final, service } = await run(sample('六月'), transport);
    expect(final.usage.modelCalls).toBe(transport.mock.calls.length);
    expect(final.items.find(item => item.details.trialMeasure)).toMatchObject({ source: 'ai', details: { check: 'output', ...report } });
    service.close();
  });
  it('用冻结主题缩小核查范围，保留动力中心原始指标和基础版',async()=>{
    const {base,final,service}=await run(sample('六月'),controlled());
    const analysis=base.diagnosis.analysis!;
    const primary=analysis.themes.find(t=>t.id===analysis.primaryThemeId)!;
    const theme=final.targets.find(t=>t.kind==='theme' && t.ids[0]===primary.id)!;
    const adopted=final.items.find(i=>i.targetKey===theme.key)!;
    expect(adopted.source).toBe('ai');
    expect(adopted.text).toContain('同产品班次');
    expect(adopted.details.evaluation).toBeTruthy();
    expect(analysis.themes.flatMap(t=>t.comparableOutput ?? [])).toEqual([]);
    expect(analysis.themes.some(t=>t.conclusion.includes('动力中心的动力中心'))).toBe(false);
    expect(final.items.filter(i=>i.targetKey.includes('eu-utilities')).some(i=>i.text==='产量及产品结构台账')).toBe(false);
    expect(base.diagnosis.findingCount).toBe(1);
    expect(base.diagnosis.observations).toHaveLength(3);
    expect(final.diagnosis).toEqual(base.diagnosis);
    service.close();
  });
  it('仅复述台账边界的局部回答保留确定性正文',async()=>{
    const {final,service}=await run(sample('六月'),controlled(rows=>{rows[0].text='蒸汽消费与供能量的计量边界需要核对。';}));
    expect(final.items[0]).toMatchObject({source:'rule',reason:expect.stringContaining('未增加')});
    expect(final.items.some(i=>i.source==='ai')).toBe(true);
    service.close();
  });
  it.each(['六月','多项发现'])('%s 真实输入、证据、固定版本与只读复用',async name=>{
    const mock=controlled(), {base,final,service}=await run(sample(name),mock);
    expect(final.status,JSON.stringify(final.audit)).toBe('complete');
    expect(final.diagnosis).toEqual(base.diagnosis);
    expect(final.items.every(i=>i.refs.every(ref=>final.evidence.some(e=>e.id===ref.evidenceId)))).toBe(true);
    const calls=mock.mock.calls.length;
    expect(service.readDiagnosis(base.analysisId,0).result).toEqual(base);
    await service.runDiagnosis(base.analysisId);
    expect(service.readDiagnosis(base.analysisId,1).result).toEqual(final);
    expect(mock).toHaveBeenCalledTimes(calls);
    if (name==='六月') {
      save('六月-基础版',base);save('六月-融合定稿',final);
      const p=JSON.parse(String(mock.mock.calls[0][1]?.body));save('首次消息与工具',{messages:p.messages,tools:p.tools,budget:diagnosisBudget});
    }
    await service.runDiagnosis(base.analysisId,true);
    expect(service.readDiagnosis(base.analysisId).result).toEqual(final);
    service.close();expect(()=>service.readDiagnosis(base.analysisId)).toThrow('失效');
  });
  it('仅修正失败项并复核企业摘要；仍错时保持其他对象且不改发现身份',async()=>{
    const mock=controlled((rows,_attempt,targets)=>{
      rows[targets.findIndex(t=>t.kind==='observation'&&t.objectId==='enterprise')].text='该企业存在物理损耗';
    });
    const {final,service}=await run(sample('六月'),mock);
    expect(final.status).toBe('partial');
    expect(final.items.find(i=>i.targetKey==='enterprise')?.source).toBe('rule');
    expect(final.items[0].source).toBe('ai');expect(mock).toHaveBeenCalledTimes(3);
    expect(Math.max(...final.audit.map(a=>a.attempt))).toBe(2);
    save('六月-部分降级',final);service.close();
  });
  it.each(['蒸汽消费环比增长15.31%','强度贡献是节能潜力','消费下降说明能效改善','已证实设备故障','存在高风险正式异常','电力差额说明计量口径未对齐','企业电力差额导致其他对象蒸汽增耗','用年度目标判定本月超标'])('拒绝错误断言 %s',async text=>{
    const {final,service}=await run(sample('六月'),controlled((rows,_,targets)=>{
      rows[targets.findIndex(t=>t.kind==='observation')].text=text;
    }));
    expect(final.status).toBe('partial');service.close();
  });
  it('合法路径与业务槽位交叉，局部修正成功',async()=>{
    const {final,service}=await run(sample('六月'),controlled((rows,n)=>{
      if(n===1)rows[0].refs[0].slot=rows[1].refs[0].slot;
    }));
    expect(final.status).toBe('complete');expect(final.audit[0].reason).toContain('槽位');save('局部修正成功记录',{audit:final.audit,accepted:final.items[0],usage:final.usage});service.close();
  });
  it('同一读数出现在两个期间时，交叉路径不能通过同一槽位的校验',async()=>{
    const input=sample('多项发现');
    const months=input.facts!.objects.find(o=>o.name==='成型车间')!.consumption[0].months;
    months.find(p=>p.month===5)!.physicalAmount=months.find(p=>p.month===6)!.physicalAmount;
    const mock=controlled((rows,_,targets)=>{
      const index=targets.findIndex(t=>t.kind==='action' && t.object==='成型车间' && t.ids[0].includes('consumption'));
      const refs=rows[index].refs;
      expect(refs).toHaveLength(2);
      refs[0].path=refs[1].path;
    });
    const {final,service}=await run(input,mock);
    const item=final.items.find(i=>i.targetKey===final.targets.find(t=>t.kind==='action' && t.object==='成型车间' && t.ids[0].includes('consumption'))!.key)!;
    expect(item.reason).toContain('槽位');
    const evidence=final.evidence.find(e=>e.tool==='read_balance_object' && e.bindings.filter(b=>b.targetKey===item.targetKey && b.energy).length>=2)!;
    const [previous,current]=evidence.bindings.filter(b=>b.targetKey===item.targetKey && b.energy).slice(-2);
    expect(previous.value).toBe(current.value);expect(previous.period.month).not.toBe(current.period.month);service.close();
  });
  it('完整报告保留能源去向核查及正式发现总数，抽屉省去两块明细', () => {
    const service = new BalanceAiService();
    const input = sample('多项发现');
    const { diagnosis } = service.diagnose(input);
    const drawer = renderToStaticMarkup(createElement(ThemeDrawer, { diagnosis, disabled: false, onQuestion: () => undefined }));
    const report = renderToStaticMarkup(createElement(BalanceDiagnosisReport, {
      diagnosis, title: '能效平衡与优化分析报告', scope: '全企业', period: input.period,
      cutoff: input.cutoff, generatedAt: '2026-11-26', facts: input.facts,
    }));
    expect(drawer).not.toContain('能源去向核查');
    expect(drawer).not.toContain('重点问题与处理建议');
    expect(report).toContain('能源去向核查');
    expect(report).toContain('3 个对象 · 4 项正式发现');
    service.close();
  });
  it('同名对象的合法证据路径不能跨对象使用',async()=>{
    const input=sample('多项发现');
    for(const obj of input.facts!.objects) obj.name='同名车间';
    const {final,service}=await run(input,controlled((rows,_,targets)=>{
      const first=targets.findIndex(t=>t.kind==='action' && t.object==='同名车间');
      const other=targets.findIndex(t=>t.kind==='action' && t.object==='同名车间' && t.objectId!==targets[first].objectId);
      rows[first].refs=rows[other].refs;
    }));
    expect(final.audit.some(a=>a.reason.includes('目标归属'))).toBe(true);service.close();
  });
  it.each(['强度','局部不足','无异常','数据不足'])('%s 保存的真实输入按权限定稿',async name=>{
    const input=JSON.parse(readFileSync('outputs/20261125-balance-release/'+name+'-输入.json','utf8')).snapshot;
    const {base,final,service}=await run({...input,attachmentIds:[]},controlled());
    expect(final.diagnosis).toEqual(base.diagnosis);
    if(name==='无异常' || name==='数据不足') expect(final.usage.modelCalls).toBe(0);
    else {
      expect(final.items.some(i=>i.source==='ai')).toBe(true);
      for(const t of final.targets.filter(t=>['enterprise','object','chart'].includes(t.kind)))
        expect(final.items.find(i=>i.targetKey===t.key)?.validation).toBe('base');
    }
    service.close();
  });
  it('定向研判复用相同请求，增量才形成修订并保留基础版', async () => {
    const verification = '先按不同产品批次对应分时用电曲线和运行记录。若相同工况下差异仍存在，再核对产品结构。若相同产品下差异集中在停机时段，再核对设备待机状态。';
    const mock = controlled((rows, _attempt, targets) => {
      if (targets.length === 1 && targets[0].kind === 'theme') rows[0].verification = verification;
      else rows.forEach(row => { delete row.trialEvaluation; delete row.trialDecision; });
    });
    const { base, final, service } = await run(sample('六月'), mock);
    const id = base.analysisId;
    const themeId = final.diagnosis.analysis!.optimizationOpportunities![0].themeId;
    const initialCalls = mock.mock.calls.length;
    const pending = service.investigateOpportunity(id, final.revision, themeId);
    expect(service.investigateOpportunity(id, final.revision, themeId)).toBe(pending);
    const enriched = await pending;
    expect(enriched.status).toBe('accepted');
    expect(enriched.result.revision).toBe(final.revision + 1);
    expect(enriched.result.items.some(item => item.details.verification === verification)).toBe(true);
    const [read, compose] = mock.mock.calls.slice(initialCalls).map(([, init]) => JSON.parse(String(init?.body)));
    expect(read.tools.map((tool: { function: { name: string } }) => tool.function.name)).toEqual(['read_balance_object']);
    expect(compose.tools).toBeUndefined();
    expect(compose.response_format).toEqual({ type: 'json_object' });
    expect(enriched.result.diagnosis).toEqual(base.diagnosis);
    expect(service.readDiagnosis(id, 0).result).toEqual(base);
    expect(service.readDiagnosis(id, final.revision).result).toEqual(final);
    const calls = mock.mock.calls.length;
    expect((await service.investigateOpportunity(id, final.revision, themeId)).status).toBe('reused');
    expect(mock).toHaveBeenCalledTimes(calls);
    service.close();
  });
  it.each([
    '若分表一致但产品结构变化，再按产品和班次复核产量分母。',
    '若电量差异集中在非生产时段，再核查收尘、输送等辅机独立运行记录。',
  ])('定向研判可区分计量与另一条核查方向 %s', async branch => {
    const verification = '先对齐班次分表记录和产品批次台账。若抄表期间不一致，再复核计量点与抄表记录。' + branch;
    const mock = controlled((rows, _attempt, targets) => {
      if (targets.length === 1) rows[0].verification = verification;
      else rows.forEach(row => { delete row.interpretation; delete row.verification; });
    });
    const { final, service } = await run(sample('六月'), mock);
    try {
      const themeId = final.diagnosis.analysis!.optimizationOpportunities![0].themeId;
      const result = await service.investigateOpportunity(final.analysisId, final.revision, themeId);
      expect(result.status).toBe('accepted');
      expect(result.result.items.some(item => item.details.verification === verification)).toBe(true);
    } finally {
      service.close();
    }
  });
  it('手动重生成可替换已采用的首次研判，重复结果沿用原修订', async () => {
    const verification = '先按不同产品批次对应分时用电曲线和运行记录。若相同工况下差异仍存在，再核对产品结构。若相同产品下差异集中在停机时段，再核对设备待机状态。';
    let regenerate = false;
    const { final, service } = await run(sample('六月'), controlled((rows, _, targets) => {
      targets.forEach((target, index) => {
        if (regenerate && target.kind === 'theme' && rows[index].verification) rows[index].verification = verification;
      });
    }));
    const id = final.analysisId;
    expect(final.items.some(item => item.source === 'ai' && item.details.verification)).toBe(true);
    expect(final.items.some(item => item.details.verification === verification)).toBe(false);
    regenerate = true;
    await service.runDiagnosis(id, true);
    const updated = service.readDiagnosis(id).result;
    expect(updated.revision).toBe(final.revision + 1);
    expect(updated.items.some(item => item.details.verification === verification)).toBe(true);
    expect(updated.diagnosis).toEqual(final.diagnosis);
    expect(service.readDiagnosis(id, final.revision).result).toEqual(final);
    await service.runDiagnosis(id, true);
    expect(service.readDiagnosis(id).result.revision).toBe(updated.revision);
    service.close();
  });
  it('不同机会同时研判时两项增量都保留在最新修订', async () => {
    const verification = '先按产品批次对齐用能曲线和设备运行记录。若同产品负荷接近时差异仍在，再核对产品结构。若差异仅集中在停机时段，再复核运行参数。';
    const mock = controlled((rows, _attempt, targets) => {
      if (targets.length === 1 && targets[0].kind === 'theme') rows[0].verification = verification;
      else rows.forEach(row => { delete row.trialEvaluation; delete row.trialDecision; });
    });
    const input = sample('六月');
    input.facts!.analysisRules = { ...input.facts!.analysisRules, opportunityMateriality: { relativePercent: 0.1, impactTce: 5 } };
    const { final, service } = await run(input, mock);
    const opportunities = final.diagnosis.analysis!.optimizationOpportunities!;
    expect(opportunities.length).toBeGreaterThan(1);
    const responses = await Promise.all(opportunities.slice(0, 2).map(item =>
      service.investigateOpportunity(final.analysisId, final.revision, item.themeId)));
    expect(responses.every(response => response.status === 'accepted')).toBe(true);
    const latest = service.readDiagnosis(final.analysisId).result;
    expect(latest.revision).toBe(final.revision + 2);
    expect(latest.investigatedThemeIds).toEqual(expect.arrayContaining(opportunities.slice(0, 2).map(item => item.themeId)));
    expect(new Set(latest.evidence.map(entry => entry.id)).size).toBe(latest.evidence.length);
    expect(service.readDiagnosis(final.analysisId, final.revision).result).toEqual(final);
    service.close();
  });
  it('等价研判保留现有修订，模型不可用保留规则建议', async () => {
    const { final, service } = await run(sample('六月'), controlled(rows => {
      for (const row of rows) { delete row.trialEvaluation; delete row.trialDecision; }
    }));
    const themeId = final.diagnosis.analysis!.optimizationOpportunities![0].themeId;
    const result = await service.investigateOpportunity(final.analysisId, final.revision, themeId);
    expect(result.status).toBe('no-increment');
    expect(service.readDiagnosis(final.analysisId).result).toEqual(final);
    service.close();
    const local = new BalanceAiService();
    const round = local.diagnose(sample('六月'));
    const fallback = await local.investigateOpportunity(round.analysisId, 0, themeId);
    expect(fallback.status).toBe('fallback');
    expect(fallback.result.revision).toBe(0);
    local.close();
  });
  it('追问失败单独记账，不改写定稿',async()=>{
    const {final,service}=await run(sample('六月'),controlled());
    await expect(service.answerIntelligently(final.analysisId,'补充说明：本月负荷有变化。')).rejects.toThrow();
    const opened=service.readDiagnosis(final.analysisId,final.revision);
    expect(opened.result).toEqual(final);
    expect(opened.questionUsage.at(-1)?.modelCalls).toBe(1);service.close();
  });
  it.each(['本期消费偏离历史相近月份均值','综合能耗净增主要由规模与蒸汽折标增量构成','账面强度上升，而非单位产品用能恶化','说明问题集中在电力计量范围或分配记录','走势反映消费随供能量增长','供用边界、计量点与负荷工况尚未对齐','若同步变化则不启动计量核查'])('拒绝在线样本的口径串用 %s',async text=>{
    const {final,service}=await run(sample('六月'),controlled(rows=>{rows[0].text=text;}));
    expect(final.items[0].source).toBe('rule');service.close();
  });
  it('措施分支中的错误数值同样失败',async()=>{
    const {final,service}=await run(sample('六月'),controlled((rows,_,targets)=>{
      rows[targets.findIndex(t=>t.kind==='action')].branches=[{when:'在本期',then:'节约36.37 tce'}];
    }));
    expect(final.status).toBe('partial');service.close();
  });
  it('年度同对象两项发现及单一消费图',async()=>{
    const p={year:2026,grain:'year' as const,month:12};
    const facts=buildBalanceAiFacts(p,buildFlowAnalysisDataset(p,'level1'),buildBalanceAiObjects(2026,'year',12),new Date('2026-11-25T12:00:00+08:00'));
    const mock = vi.fn<typeof fetch>(async (_url, init) => {
      const body = JSON.parse(String(init?.body));
      expect(body.tools).toBeUndefined();
      const input = JSON.parse(body.messages[1].content);
      return Response.json({ choices: [{ message: { content: JSON.stringify({ items: input.tasks.map((task: {
        targetKey: string; mode: string; options: string[];
      }) => task.mode === 'select' ? { targetKey: task.targetKey, check: task.options[0] } : {
        targetKey: task.targetKey, text: '同期产量下降而单位用能上升，先核对产品结构与分时计量记录。',
      }) }) } }] });
    });
    const {final,service}=await run({...sample('六月'),facts,period:'2026年度'},mock);
    expect(mock).toHaveBeenCalledTimes(1);
    expect(final.usage.toolCalls).toBe(0);
    expect(final.diagnosis.findingCount).toBe(2);expect(final.targets.some(t=>t.kind==='chart'&&t.ids.length===2)).toBe(true);
    const drawer = new DOMParser().parseFromString(renderToStaticMarkup(createElement(ThemeDrawer, {
      diagnosis: final.diagnosis, disabled: false, onQuestion: vi.fn(),
    })), 'text/html');
    expect(drawer.body.textContent).toContain('1—10月同期');
    expect(final.diagnosis.review?.gaps.some(gap => gap.label.includes('对标依据待核对'))).toBe(true);
    expect(final.status,JSON.stringify(final.audit)).toBe('complete');service.close();
  });
  it.each(['auth','truncate','timeout'])('模型失败 %s 保留完整程序结果',async mode=>{
    const {base,final,service}=await run(sample('六月'),async()=>{
      if(mode==='timeout')throw new DOMException('timeout','AbortError');
      return mode==='auth'?new Response('',{status:401}):Response.json({choices:[{finish_reason:'length',message:{content:'{"items":['}}]});
    });
    expect(final.status).toBe('fallback');expect(final.diagnosis).toEqual(base.diagnosis);service.close();
  });
  it('切月再切回丢弃两次旧读取，不干扰另一个已打开的版本',async()=>{
    const resolve:((response:Response)=>void)[]=[];
    vi.stubGlobal('fetch',()=>new Promise<Response>(r=>resolve.push(r)));
    try {
      const read=createBalanceDiagnosisReader(),other=createBalanceDiagnosisReader();
      const requests=[read('六月',0),read('七月',1),read('六月',1),other('六月',0)];
      for (const [i,id,revision] of [[2,'六月',1],[3,'六月',0],[1,'七月',1],[0,'六月',0]] as const)
        resolve[i](Response.json({result:{analysisId:id,revision}}));
      const results=await Promise.all(requests);
      expect(results.map(r=>r?.result.revision)).toEqual([undefined,undefined,1,0]);
    } finally { vi.unstubAllGlobals(); }
  });
  it('生成、读取和导出基础版时模型请求为零，手动研判后才调用模型',async()=>{
    const mock=controlled(rows => {
      rows[0].verification = '先核对分表台账及班次运行记录。若抄表期间有差异，再复核分表计量。若用量差异集中于停机时段，再检查待机记录。';
    });
    const service=new BalanceAiService(config,mock);
    try {
      const id=service.diagnose(sample('六月')).analysisId;
      const {result,pending}=service.readDiagnosis(id,0);
      expect(pending).toBe(false);
      const article=document.createElement('article');
      const paragraph=article.appendChild(document.createElement('p'));
      paragraph.textContent=result.diagnosis.summary;
      const doc=await createBalanceDiagnosisDocx(article);
      expect(doc.size).toBeGreaterThan(100);
      const pdf=execFileSync(process.execPath,['--experimental-strip-types','--input-type=module','-e',
        "import {makeBalanceReportPdf} from './server/balance-ai/reportPdf.ts';process.stdout.write((await makeBalanceReportPdf('基础版',JSON.parse(process.argv[1]))).subarray(0,5))",
        JSON.stringify({tag:'article',children:[{tag:'p',children:[paragraph.textContent]}]})],{encoding:'utf8',windowsHide:true});
      expect(pdf).toBe('%PDF-');expect(mock).not.toHaveBeenCalled();
      const themeId = result.diagnosis.analysis!.optimizationOpportunities![0].themeId;
      const investigation = await service.investigateOpportunity(id, result.revision, themeId);
      expect(investigation.status).toBe('accepted');
      expect(mock).toHaveBeenCalledTimes(2);
    } finally { service.close(); }
  },60000);
  it('超出首次预算时信号中止实际传输并发布规则定稿',async()=>{
    vi.useFakeTimers();
    const service=new BalanceAiService(config,(_,init)=>new Promise((_ok,reject)=>{
      init!.signal!.addEventListener('abort',()=>reject(new Error('abort')),{once:true});
    }));
    try {
      const id=service.diagnose(sample('六月')).analysisId;
      const done=service.runDiagnosis(id);
      await vi.advanceTimersByTimeAsync(diagnosisBudget.timeoutMs);await done;
      expect(service.readDiagnosis(id).assessment?.usage).toMatchObject({failure:'超时或取消',modelCalls:1,elapsedMs:diagnosisBudget.timeoutMs});
    } finally {service.close();vi.useRealTimers();}
  });
  it('有覆盖且无命中时只解读检查范围',async()=>{
    const input=sample('六月'),facts=input.facts!;
    const obj=facts.objects.find(o=>o.kind==='一级用能单元' && o.consumption.length)!;
    const energy=obj.consumption[0];
    facts.objects=[{...obj,intensity:undefined,intensityMetrics:[],benchmarks:[],blockers:[],consumption:[{...energy,
      months:energy.months.map(p=>({...p,physicalAmount:100,standardCoalAmount:1,closed:true}))}]}];
    facts.allocations=[];facts.annualAllocations=[];
    const {final,service}=await run(input,controlled());
    expect(final.diagnosis.review?.status).toBe('checked');
    expect(final.targets.map(t=>t.kind)).toEqual(['enterprise']);expect(final.status).toBe('rule-assessment');expect(final.usage.modelCalls).toBe(0);service.close();
  });
  it('局部边界受阻保留独立发现，主导天然气的核查拒绝固定电价建议',async()=>{
    const input=sample('多项发现');
    const obj=input.facts!.objects.find(o=>o.name==='装配车间')!;
    obj.blockers=[{metricId:'blocked-metric',reason:'指标统计范围变更'}];
    const energy=obj.consumption[0];
    const metric=obj.intensity!;
    metric.months.find(p=>p.month===input.facts!.period.month)!.energy+=1;
    obj.intensityMetrics=[metric];
    obj.consumption=[{...energy,name:'天然气',energyTypeId:'gas',months:metric.months.map(p=>({
      month:p.month,standardCoalAmount:p.energy,physicalAmount:p.energy,closed:true,deviation:null}))}];
    const {final,service}=await run(input,controlled((rows,_,targets)=>{
      const target=targets.find(t=>t.kind==='action' && t.objectId===obj.id && t.ids[0].includes('intensity'));
      if(target) rows.find(r=>r.targetKey===target.key)!.method='先核对电价。';
    }));
    expect(final.diagnosis.highlights.flatMap(h=>h.reportFindings??[]).some(f=>f.category==='boundary')).toBe(true);
    expect(final.audit.some(a=>a.reason==='仅允许选择该发现的核查路径')).toBe(true);
    expect(final.items.some(i=>i.source==='ai')).toBe(true);service.close();
  });
  it('全部受阻直接保留规则，未配置模型仍能定稿',async()=>{
    const one=sample('六月');one.facts={period:one.facts!.period,objects:[],allocations:[]};
    const mock=controlled(),{final,service}=await run(one,mock);
    expect(mock).not.toHaveBeenCalled();expect(final.diagnosis.review?.status).toBe('insufficient');service.close();
    const local=new BalanceAiService(),r=local.diagnose(sample('六月'));await local.runDiagnosis(r.analysisId);
    expect(local.readDiagnosis(r.analysisId).assessment?.usage.failure).toBe('模型未配置');local.close();
  });
});



describe('5.1 冻结真实响应离线回放', () => {
  const reviewDir = 'outputs/20261127-balance-stage5';
  const fixture = (id: string) => JSON.parse(readFileSync(`${reviewDir}/inputs/${id}.json`, 'utf8'));
  const archived = (id: string) => JSON.parse(readFileSync(`${reviewDir}/rounds/${id}.json`, 'utf8'));
  function recordedFields(id: string, object: string, phase: 'first' | 'deep' = 'first') {
    const run = archived(id);
    const version: DiagnosisVersion = phase === 'first' ? run.first.result : run.deep.result;
    const target = version.targets.find(entry => entry.kind === 'theme' && entry.allowInterpretation && entry.object === object)!;
    const details = version.items.find(item => item.targetKey === target.key)!.details;
    const raw = JSON.parse(readFileSync(`${reviewDir}/rounds/${id}-transport.json`, 'utf8')) as Array<{
      phase: string; payload: { choices?: Array<{ message?: { content?: string } }> };
    }>;
    const outputs = raw.filter(call => call.phase === phase).flatMap(call =>
      call.payload.choices?.flatMap(choice => choice.message?.content ? [choice.message.content] : []) ?? []);
    const fields = Object.fromEntries(Object.entries(details)
      .filter(([key, value]) => !['check','evaluation'].includes(key) && typeof value === 'string'
        && outputs.some(output => output.includes(value))));
    expect(Object.keys(fields).length).toBeGreaterThan(0);
    return fields;
  }

  it.each(['S01-1', 'S01-2'])('阻断 %s 的月度用能环节定位并保留合法假设', async id => {
    const fields = recordedFields(id, '生产车间B');
    expect(fields.priorityReason).toContain('用能环节集中在');
    const mock = controlled((rows, _, targets) => targets.forEach((target, index) => {
      if (target.kind === 'theme' && target.object === '生产车间B') Object.assign(rows[index], fields);
    }));
    const { final, service } = await run(fixture('S01'), mock);
    expect(final.audit.some(item => item.reason.includes('不能定位实际增耗环节'))).toBe(true);
    const item = final.items.find(entry => final.targets.some(target => target.key === entry.targetKey
      && target.kind === 'theme' && target.object === '生产车间B'))!;
    expect(item.details.priorityReason).toBeUndefined();
    expect(item.details.interpretation).toBeTruthy();
    const report = renderToStaticMarkup(createElement(BalanceDiagnosisReport, {
      diagnosis: final.diagnosis, version: final, scope: '全企业', period: '2026年6月', title: '', cutoff: '', generatedAt: '',
    }));
    expect(report).not.toContain(fields.priorityReason);
    service.close();
  });

  it.each(['本期增耗主要集中于设备待机时段。', '非生产时段承担了负荷，待机用电占增量的大部分。', '已证实存在设备故障。'])(
    '阻断同义或隐含归因 %s', async text => {
      const mock = controlled(rows => { rows[0].text = text; });
      const { final, service } = await run(fixture('S01'), mock);
      expect(final.audit.some(item => item.reason.includes('不能定位实际增耗环节'))).toBe(true);
      expect(final.items.some(item => item.source === 'ai' && item.text === text)).toBe(false);
      service.close();
    });

  it.each([
    ['S05-1','目标车间'],['S05-2','目标车间'],['S06-1','跟踪车间'],['S06-2','跟踪车间'],
  ])('%s 保留首次高分原文，深研直接复用且模型零调用', async (id,object) => {
    const fields = recordedFields(id, object);
    const mock = controlled((rows, _, targets) => targets.forEach((target, index) => {
      if (target.kind === 'theme' && target.allowInterpretation !== false && rows[index].verification) Object.assign(rows[index], fields);
    }));
    const { final, service } = await run(fixture(id.slice(0, 3)), mock);
    const opportunity = final.diagnosis.analysis!.optimizationOpportunities![0];
    const item = final.items.find(entry => entry.details.verification === fields.verification);
    expect(item?.details.trialEvaluation, JSON.stringify(final.audit)).toBe(fields.trialEvaluation);
    expect(item?.details.evidenceReading).toBe(fields.evidenceReading);
    const calls = mock.mock.calls.length;
    const result = await service.investigateOpportunity(final.analysisId, final.revision, opportunity.themeId);
    expect(result.status).toBe('reused');
    expect(result.result.revision).toBe(final.revision);
    expect(mock).toHaveBeenCalledTimes(calls);
    service.close();
  });

  it('S01-1 首次已有完整核查和复测路径时直接复用', async () => {
    const first = recordedFields('S01-1', '生产车间B');
    const mock = controlled((rows, _, targets) => targets.forEach((target, index) => {
      if (target.kind === 'theme' && target.object === '生产车间B') Object.assign(rows[index], first);
    }));
    const { final, service } = await run(fixture('S01'), mock);
    const themeId = final.diagnosis.analysis!.optimizationOpportunities![0].themeId;
    const calls = mock.mock.calls.length;
    const result = await service.investigateOpportunity(final.analysisId, final.revision, themeId);
    expect(result.status).toBe('reused');
    expect(result.result).toEqual(final);
    expect(mock).toHaveBeenCalledTimes(calls);
    service.close();
  });

  it('S01-2 业务量匹配已取消，完整首次研判无需再次调用模型', async () => {
    const first = recordedFields('S01-2', '生产车间B');
    const mock = controlled((rows, _, targets) => targets.forEach((target, index) => {
      if (target.kind === 'theme' && target.object === '生产车间B') Object.assign(rows[index], first);
    }));
    const { final, service } = await run(fixture('S01'), mock);
    const themeId = final.diagnosis.analysis!.optimizationOpportunities![0].themeId;
    const before = mock.mock.calls.length;
    const later = await service.investigateOpportunity(final.analysisId, final.revision, themeId);
    expect(mock).toHaveBeenCalledTimes(before);
    expect(later.status).toBe('reused');
    expect(later.result).toEqual(final);
    service.close();
  });

  it('S04-1 逐对象绑定真实文案，重复核查降为规则，保留独立证据', async () => {
    const byObject = Object.fromEntries(['装配车间', '表面处理车间','热处理车间'].map(object => [object, recordedFields('S04-1', object)]));
    const mock = controlled((rows, _, targets) => targets.forEach((target,index) => {
      if (target.kind === 'theme' && byObject[target.object] && rows[index].verification) Object.assign(rows[index], byObject[target.object]);
    }));
    const { final, service } = await run(fixture('S04'), mock);
    expect(final.audit.some(item => item.reason.includes('跨对象核查方法重复'))).toBe(true);
    const items = final.items.filter(item => final.targets.some(target => target.key === item.targetKey
      && target.kind === 'theme' && ['表面处理车间','热处理车间'].includes(target.object)));
    expect(items).toHaveLength(2);
    expect(items.filter(item => item.details.verification)).toHaveLength(1);
    expect(items.every(item => item.details.evidenceReading)).toBe(true);
    service.close();
  });

  it('无优化机会的正式问题也等用户发起才调用模型', async () => {
    const mock = vi.fn<typeof fetch>(async () => new Response(null, { status: 503 }));
    const service = new BalanceAiService(config, mock);
    try {
      const { analysisId, diagnosis } = service.diagnose(fixture('S02'));
      expect(diagnosis.analysis?.optimizationOpportunities).toHaveLength(0);
      expect(service.readDiagnosis(analysisId).pending).toBe(false);
      expect(mock).not.toHaveBeenCalled();
      const result = await service.investigateFindings(analysisId, 0);
      expect(mock).toHaveBeenCalledTimes(1);
      expect(result.status).toBe('fallback');
      expect(result.result.revision).toBe(0);
    } finally {
      service.close();
    }
  });

  it('S02 在报告保留正式发现的有效月样本、偏差和实物环比', () => {
    const service = new BalanceAiService();
    const { diagnosis } = service.diagnose(fixture('S02'));
    const finding = diagnosis.highlights[0].reportFindings![0];
    expect(finding.consumptionComparison).toMatchObject({ month: 6, sampleCount: 6, previous: { month: 5, amountChange: 200, unit: 'GJ' } });
    const drawer = renderToStaticMarkup(createElement(ThemeDrawer, { diagnosis, disabled: false, onQuestion: () => undefined }));
    const report = renderToStaticMarkup(createElement(BalanceDiagnosisReport, {
      diagnosis, scope: '全企业', period: '2026年6月', title: '', cutoff: '', generatedAt: '',
    }));
    expect(drawer).not.toContain('重点问题与处理建议');
    const content = new DOMParser().parseFromString(report,'text/html').body.textContent;
    expect(content).toMatch(/有效(?:月)?样本 6 个月[，\uff08]含\s*6\s*月/);
    expect(content).toContain('+15.31%');
    expect(content).toMatch(/(?:6月较5月消费量变化 |环比变化\+7\.27% · )\+200\s*GJ/);
    expect(content).toContain('+7.27%');
    service.close();
  });

  it('S03-1 的历史重复工具请求在年度契约下只调用一次并保留规则结论', async () => {
    const raw = JSON.parse(readFileSync(`${reviewDir}/rounds/S03-1-transport.json`, 'utf8'));
    const repeated = raw.find((call: {payload: {choices?: {message: {tool_calls?: unknown[]}}[]}}) =>
      call.payload.choices?.[0]?.message.tool_calls?.length);
    expect(repeated).toBeTruthy();
    const mock = vi.fn<typeof fetch>(async () => Response.json(repeated.payload));
    const { base, final, service } = await run(fixture('S03'), mock);
    expect(mock).toHaveBeenCalledTimes(1);
    expect(final.usage).toMatchObject({ modelCalls:1, toolCalls:0 });
    expect(final.status).toBe('fallback');
    expect(service.readDiagnosis(base.analysisId).result).toEqual(base);
    service.close();
  });

  it('年度路径拒绝真实越权字段，另以受控短响应证明可采用且无需工具', async () => {
    const raw = JSON.parse(readFileSync(`${reviewDir}/rounds/S03-2-transport.json`, 'utf8'));
    const original = raw.flatMap((call: {payload: {choices: {message: {content: string}}[]}}) =>
      call.payload.choices.map(choice => choice.message.content)).filter((content: string) => content?.startsWith('{')).at(-1);
    const legacy = JSON.parse(original).items.find((item: {priorityReason?: string}) => item.priorityReason);
    const mock = vi.fn<typeof fetch>(async () => Response.json({ choices: [{ message: {
      content: JSON.stringify({items:[{...legacy,targetKey:'A2'},{targetKey:'A1',text:'同期产量下降而单位产品综合能耗上升，先核对产品结构台账。'}]}),
    } }] }));
    const { base, final, service } = await run(fixture('S03'), mock);
    expect(mock).toHaveBeenCalledTimes(1);
    const request = JSON.parse(String(mock.mock.calls[0][1]?.body));
    expect(request.tools).toBeUndefined();
    expect(JSON.stringify(request).length).toBeLessThan(4000);
    expect(final.audit.some(item => item.reason.includes('越权字段'))).toBe(true);
    expect(final.usage).toMatchObject({ modelCalls:1, toolCalls:0 });
    expect(final.status).toBe('partial');
    expect(final.items.some(item => item.details.evidenceReading)).toBe(true);
    const drawer = renderToStaticMarkup(createElement(ThemeDrawer, {
      diagnosis: final.diagnosis, version: final, disabled: false, onQuestion: () => {},
    }));
    const judgment = new DOMParser().parseFromString(drawer, 'text/html').querySelector('[aria-label="AI智能研判"]');
    expect(drawer).toContain('本轮结论');
    expect(judgment?.textContent).toContain('同期产量下降而单位产品综合能耗上升，先核对产品结构台账。');
    const baseDrawer = renderToStaticMarkup(createElement(ThemeDrawer, {
      diagnosis: base.diagnosis, version: base, disabled: false, onQuestion: () => {},
    }));
    expect(baseDrawer).not.toContain('同期产量下降而单位产品综合能耗上升，先核对产品结构台账。');
    const report = renderToStaticMarkup(createElement(BalanceDiagnosisReport, {
      diagnosis: final.diagnosis, version: final, scope: '全企业', period: '2026 年度', title: '', cutoff: '', generatedAt: '',
    }));
    expect(report).toContain('同期产量下降而单位产品综合能耗上升，先核对产品结构台账。');
    expect(report).toContain('AI 数据解读');
    expect(report).toContain('<p data-report-prose=""><b>AI 数据解读 </b>');
    expect(report).toContain('系统分析 · 本期核心判断');
    expect(final.diagnosis).toEqual(base.diagnosis);
    service.close();
  });
});
