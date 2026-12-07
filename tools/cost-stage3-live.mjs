/* global process, fetch, console, structuredClone */
import { mkdirSync, writeFileSync, existsSync } from 'node:fs';
import { BalanceAiService } from '../server/balance-ai/service.ts';
import { readDeepSeekConfig } from '../server/balance-ai/deepseek.ts';
import { buildCostReportAnalysis } from '../src/modules/energy-efficiency/costReportAnalysis.ts';

const directory = process.env.COST_REVIEW_DIR ?? 'outputs/cost-stage3';
const config = readDeepSeekConfig();
if (!config) throw Error('缺少真实模型配置');
mkdirSync(directory, {recursive:true});
const row = (name, unit, c, q, b, v) => ({name, unit, current:{cost:c,quantity:q},previous:{cost:b,quantity:v}});
const power = (...values) => row('电力','kWh',...values);
const coal = (...values) => row('原煤','t',...values);
const output = {current:120,previous:100,unit:'t',sourceIds:['同一主产品产量台账']};
const production = {production:output,reportEvidence:{production:{comparable:true,basis:'同一主产品、企业边界和计量单位',output}}};
const scenes = [
  [[power(112,1140000,100,1000000)],production,'成本增加后，是否应优先压减生产用电？如何验证？'],
  [[power(125,1000000,100,1000000)],{},'能否判断采购电价上涨？财务先核查哪些项目？'],
  [[power(220,2000000,100,1000000),coal(90,900,200,2000)],{},'净变化是否掩盖了需要处理的问题？先查什么？'],
  [[power(55,550000,50,500000)],{period:'2026 年度',baseline:'2025 年同期',recordedTotal:65,matchedMonths:[1,2,3,5,6],coverageNote:'截至6月，本年已记录65万元，上年4月未上报。共同月份为1、2、3、5、6月。本年共同月55万元，上年50万元。'},'能否用实际累计金额解释同期增支？缺月怎样处理？'],
  [[coal(120,1200,100,1000)],{production:output,reportEvidence:{production:{comparable:false,basis:'两期产品组合不同，缺少各产品的可比产量及用量。'}}},'单位产品效率变化能否确认，应该补哪些资料？'],
  [[power(110,1100000,100,1000000)],{},'现在可以承诺多少移峰节费？如何判断是否值得试行？'],
  [[power(4,0,10,100000)],{},'停产期仍有费用，是计量错误还是基本电费？'],
  [[power(180,1200000,100,1000000),coal(100,null,140,1400),row('天然气','Nm³',null,3000,4,3500)],{allocationIssues:[{energy:'原煤',object:'锅炉车间',parent:'动力中心'}],allocationGaps:['原煤父级缺少同品种记录']},'请为能源和财务排出核查先后、责任及验证条件。'],
];

async function run(index, repeat) {
  const scene = 'S'+String(index+1).padStart(2,'0');
  const file = directory+'/'+scene+'-'+repeat+'.json';
  if (existsSync(file)) return;
  const [rows, extra, question] = scenes[index];
  const snapshot = structuredClone({scope:'专项评审企业'+scene,period:'2026 年 6 月',baseline:'2026 年 5 月',currentStatus:'closed',baselineStatus:'closed',allocationGaps:[],rows,...extra});
  const calls = [];
  let step;
  const service = new BalanceAiService(config,async(url,init)=>{
    const request = JSON.parse(init.body);
    const record = {step,request,startedAt:new Date().toISOString()};
    calls.push(record);
    try {
      const response = await fetch(url,init);
      record.status = response.status;
      const body = await response.clone().json().catch(()=>({}));
      record.model = body.model;
      record.choices = body.choices;
      record.usage = body.usage;
      return response;
    } catch (error) { record.error = error.cause?.code ?? error.name; throw error; }
  });
  const version = service.diagnoseCost(snapshot);
  const result = {scene,repeat,snapshot,version,question,baseReport:buildCostReportAnalysis(version.diagnosis),calls};
  try {
    for (const [name,invoke] of [
      ['opening',()=>service.opening(version.analysisId)],
      ['followup',()=>service.answerIntelligently(version.analysisId,question)],
      ['report',()=>service.costReport(version.analysisId)],
    ]) {
      step = name;
      try { result[name] = await invoke(); }
      catch(error) { result[name] = {error:error.message}; }
    }
    result.final = service.readCostVersion(version.analysisId);
    writeFileSync(file,JSON.stringify(result,null,2));
    console.log(scene,repeat,calls.length,result.opening?.mode,result.followup?.mode,result.report?.mode);
  } finally {service.close();}
}
const jobs = scenes.flatMap((_,i)=>Array.from({length:process.env.COST_REVIEW_STAGE === '3.1' ? ([1,4,5,7].includes(i) ? 2 : 1) : i<6?2:1},(_,r)=>[i,r+1]))
  .filter(([i])=>!process.argv[2] || process.argv.slice(2).includes(String(i+1)));
await Promise.all(Array.from({length:Math.min(4,jobs.length)},async()=>{
  while (jobs.length) await run(...jobs.shift());
}));
