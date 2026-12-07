import {readFileSync} from 'node:fs';
import {describe, expect, it} from 'vitest';
import {BalanceAiService} from '../server/balance-ai/service';
import {validateBudgetInterpretation} from '../server/balance-ai/budgetReport';
import {budgetJudgmentEvidence} from '../server/balance-ai/budgetJudgment';
import {budgetConversationScope, type BudgetSnapshot} from '../src/modules/energy-efficiency/budgetAnalysis';
import {budgetQuestionKinds} from '../src/modules/energy-efficiency/unifiedBudget';

const archive = 'outputs/budget-stage51-live/';
const read = (name:string) => JSON.parse(readFileSync(archive+name,'utf8'));
const frozen: {id:string;question:string;energy:BudgetSnapshot;carbon:BudgetSnapshot}[] = read('samples.json').samples;
const base = {kind:'baseline',pending:false} as const;
const s03 = frozen.find(s=>s.id==='S03')!;

describe('预算追问的侧别、证据及版本', () => {
  it('拦截5.1已采纳的原句，将排放追问路由到碳侧', async () => {
    const service = new BalanceAiService();
    try {
      const energy = service.diagnoseBudget(s03.energy), carbon = service.diagnoseBudget(s03.carbon);
      expect(budgetQuestionKinds(s03.question)).toEqual(['carbon']);
      expect(() => validateBudgetInterpretation(read('rounds/S03-1.json').results.energy.followup.answer,energy.diagnosis)).toThrow();
      const wrong = await service.answerIntelligently(energy.analysisId,s03.question);
      expect(wrong.answer).toContain('没有配对的碳排放预算');
      const right = await service.answerIntelligently(carbon.analysisId,s03.question);
      expect(right.answer).toContain('16,248.69');
      expect(right.answer).toContain('6,289.84');
      expect(budgetJudgmentEvidence(carbon.diagnosis,base).data.facts.ACTIVITY_BASIS).toContain('tCO₂e/kWh');
    } finally {service.close();}
  });
  it('综合回答分别绑定两份目标，拒绝错版与跨期间引用', async () => {
    const service=new BalanceAiService();
    try {
      const versions = [service.diagnoseBudget(s03.energy),service.diagnoseBudget(s03.carbon)];
      const refs=versions.map(v=>({analysisId:v.analysisId,scenarioKey:budgetConversationScope(v.diagnosis,base)}));
      const question='两项预算为什么表现不同？';
      const result=await service.answerBudgetPair(question,refs,base);
      expect(result.sources.map(s=>s.id)).toEqual(refs.map(r=>r.analysisId));
      expect(result.answer).toContain('9,169.9 tce');
      expect(result.answer).toContain('16,248.69 tCO₂e');
      await expect(service.answerBudgetPair(question,[refs[0],{...refs[1],scenarioKey:'old'}],base)).rejects.toThrow();
      const earlier=service.diagnoseBudget(frozen.find(s=>s.id==='S02')!.carbon);
      await expect(service.answerBudgetPair(question,[refs[0],{...refs[1],analysisId:earlier.analysisId}],base)).rejects.toThrow();
    } finally {service.close();}
  });
  it.each([['S05','无法判断完整碳预算'],['S05-partial','仅覆盖部分'],['S05-lower-bound','7,551.14']])('%s 问及超额时说明已知边界', (id,text)=>{
    const s=frozen.find(s=>s.id===id)!;
    const service=new BalanceAiService();
    try {expect(service.answer(service.diagnoseBudget(s.carbon).analysisId,s.question).answer).toContain(text);}
    finally {service.close();}
  });
});
