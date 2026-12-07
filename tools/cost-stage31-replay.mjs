/* global Response, console */
import fs from 'node:fs';
import { BalanceAiService } from '../server/balance-ai/service.ts';
const base = 'outputs/cost-stage3';
const directory = 'outputs/cost-stage31';
fs.mkdirSync(directory,{recursive:true});
const rounds = [];
for (const batch of ['', '/retest','/fee-retest']) {
  const dir = base+batch;
  for (const file of fs.readdirSync(dir).filter(name => /^S.*json$/.test(name))) {
    const original = JSON.parse(fs.readFileSync(dir+'/'+file));
    let pending;
    const service = new BalanceAiService({apiKey:'offline', model:'archive'}, async () => {
      const archived = pending.shift();
      if (!archived?.choices) throw Error('没有后续历史响应');
      return Response.json({choices:archived.choices});
    });
    const version = service.diagnoseCost(original.snapshot);
    const record = {file:dir+'/'+file, previous:original.report.mode};
    for (const step of ['opening','followup','report']) {
      pending = original.calls.filter(call => call.step===step);
      try {
        const result = step==='report' ? await service.costReport(version.analysisId) : step==='opening' ? await service.opening(version.analysisId) : await service.answerIntelligently(version.analysisId, original.question);
        record[step] = step==='report' ? {mode:result.mode,chapters:result.chapters} : {mode:result.mode};
      } catch(error) { record[step]={error:error.message}; }
    }
    rounds.push(record);
    service.close();
  }
}
fs.writeFileSync(directory+'/历史回放.json',JSON.stringify(rounds,null,2));
console.log(rounds.length, rounds.reduce((counts,r)=>{counts[r.report.mode]=(counts[r.report.mode]??0)+1;return counts;},{}));
