import type { CostDiagnosis } from '../../src/modules/energy-efficiency/costAiContract.ts';
import { buildCostReportAnalysis, costMoney, costReportChapters, type CostFullReport, type CostReportNarrative } from '../../src/modules/energy-efficiency/costReportAnalysis.ts';
import { renderGroundedAnswer, type DeepSeekAgent } from './deepseek.ts';

const instructions = [
  '你为工业企业撰写正式用能成本报告的第二至第五章。阅读服务端已计算的证据，输出 JSON 对象。business、drivers、potential、strategy 每个字段为一至两段正文组成的字符串数组。',
  'business 先解释本轮最重要的费用变化。仅当产量可比时解释生产规模和单位产量成本。drivers 说明投入管理资源的优先顺序，以及经营需求、单耗、费用归集与计费原因的证据边界。potential 解释当前测算的经济含义、固定费用和兑现约束。strategy 说明推荐依据、机制和生产约束，比较有实际证据的方案。',
  '将工具给出的事实与分析联系起来。避免照读表格、重复专项分析、编造设备故障、政策、投资、价格、工期、节省结果或自行换算。平均综合成本反映台账费用范围，费用分项需另查账单。缺少产量只限制生产归因，用量与费用分解独立成立。用量的两种子贡献已经包含在用量影响内。未结束和未来期间仅用于数据核对。',
  '成本驱动只能提示核查方向。评估降本潜力须另有可调负荷、运行约束及可避免费用依据。',
  '仅在数据允许时解释生产规模、单位产量成本及强度。场景金额属于数学试算。技术验证、预计收益和已兑现收益以措施台账所给阶段为准。',
  '各章优先引用一个简短字段，例如 {{E1.energy.0.name}}，并用自己的话写出核查对象和决策依据。避免在句子中间插入整段台账说明。重要证据用 {{E1.字段}} 或 {{E1.数组.索引.字段}} 插入。每章至少引用一个证据字段，所有具体数字均来自占位符。无依据时说明具体缺口及对决策的影响。正文约一百至三百字，用连贯自然的简体中文，避免 Markdown、标题和泛化建议。',
  '正文禁止直接写阿拉伯数字，包含数量、月份、百分比和试算档位。引用试算档位用案例中的 label 字段。占位符只可指向单个非空数值或字符串，不能引用数组、对象、空值或不存在的字段。直接引用完整情景标签，避免重复拼接降幅。依据 causeCheck 区分变化原因核查与优化评估。缺少生产口径证明时表述为尚未确认可比。先核对证据中的能源名称，再引用同一项金额。结算核查、技术验证、实施和收益兑现依序表达。',
].join('\n');

export function costWording(text: string, diagnosis: CostDiagnosis) {
  const basis = diagnosis.reportEvidence?.production?.basis ?? '';
  const cleaned = text.replace(/。{2,}/g, '。').replace(/。，/g, '。');
  if (!/无法确认|尚缺|缺少.*证明/.test(basis)) return cleaned;
  return cleaned.replace(/(?:两期)?(?:产品构成|产品结构)(?:与|及|和)产量范围(?:不具备可比性|不可比)/g,
    '尚无法确认两期产品构成及产量范围是否可比');
}

// Validate assertive claims separately from references to genuine evidence fields.
export function validateCostInterpretation(answer: string, diagnosis: CostDiagnosis) {
  const metric = /(用量(?:变化)?影响|平均综合成本(?:变化)?影响|未解释金额|本期费用|基期费用)(?:为|是|约为|合计|约|达到|：|\s)*([+-]?[\d,]+(?:\.\d+)?)\s*(万元|元|%|％)/gu;
  for (const sentence of answer.split(/[。；！？\n]/u)) {
    for (const match of sentence.matchAll(metric)) {
      const prefix = sentence.slice(0, match.index);
      const named = diagnosis.rows.map(row => ({ row, index: prefix.lastIndexOf(row.name) }))
        .filter(item => item.index >= 0).sort((a,b) => b.index - a.index)[0]?.row;
      const row = named ?? (diagnosis.rows.length === 1 ? diagnosis.rows[0] : undefined);
      if (!row) continue;
      const expected = match[1].startsWith('用量') ? row.volumeEffect : match[1].startsWith('平均') ? row.averageEffect
        : match[1] === '未解释金额' ? row.unexplained : match[1] === '本期费用' ? row.current.cost : row.previous?.cost;
      const value = Number(match[2].replaceAll(',', ''));
      if (expected == null || match[3] !== '万元' || Math.abs(expected-value) > 0.005)
        throw new Error('金额、单位或指标与该能源本期和基期台账不符。');
    }
  }
  for (const sentence of answer.split(/[。；！？\n]/u)) {
    for (const clause of sentence.split(/[，；]/u)) {
      const claim = /(?:降本|节约|优化|节能)(?:潜力|空间)(?:主要|应当|应|因此|可以|可|均|都|就)?(?:集中|聚焦|落在|在)(?:于|在)?用量(?:侧|管理)|(?:新增用量|用量增量)(?:可以|可|能)?直接压减|用量增长(?:意味着|说明|证明)能源浪费|压减新增用量即可实现/.exec(clause);
      if (claim && !/(?:不足以|无法|不能|尚难)(?:直接|据此)?(?:认定|判断|证明|说明)?$/.test(clause.slice(0, claim.index)))
        throw new Error('用量驱动可以指向核查对象，确定可压减用量和收益需要独立的运行及费用证据。');
    }
    if (/(?:说明|证实|证明).{0,12}(?:并非|不是|绝非)(?:单价|电价|合同价|计费参数)(?:或计费参数)?变化所致/.test(sentence))
      throw new Error('费用分解无法排除账单分项变化。');
    if (/(?:固定费用|基本电费|需量费|计费参数).{0,18}(?:贡献|影响|变化)(?:在现有证据中|为|等于|是|均为|\s)*(?:零|0)(?:元|万|[。，；]|$)/.test(sentence)
      && !/无法确认|不能断定|尚不能判断|若|如果/.test(sentence))
      throw new Error('综合成本影响为零不能证明各计费项目影响为零。');
    if (/产量|生产口径|产品结构/.test(sentence) && /(?:因此|使|导致|所以|无法|不能).{0,10}(?:费用与用量分解|量价分解|用量与费用分解)(?:失效|无效|无法成立|不能成立)?/.test(sentence)
      && diagnosis.attribution.decomposed > 0 && /(?:失效|无效|无法|不能)/.test(sentence) && !/(?:不影响|不代表|不妨碍)/.test(sentence))
      throw new Error('产量可比性只约束生产关联，费用分解按两期费用和用量判定。');
    if (!diagnosis.reportEvidence?.production?.comparable && /(?:表明|说明|证实|确认|认定)(?:企业)?(?:能效|能源效率)(?:已经|已)?(?:下降|改善|恶化|提升)/.test(sentence)
      && !/(?:不能|无法|尚待|不足以|不能据此)(?:直接)?(?:确认|认定|表明|说明|证实)/.test(sentence))
      throw new Error('生产口径不可比，无法确认能效变化。');
    if (/共同可比月份|共同月/.test(diagnosis.coverage) && /(?:全年|完整年度)(?:能源)?(?:成本|费用)(?:净增|增加|下降|增长|减少)/.test(sentence)
      && !/不能|无法|不代表/.test(sentence)) throw new Error('共同月份的变化不能外推全年。');
    if (/已(?:经)?(?:实现|兑现).{0,14}(?:万元|元).{0,4}(?:节省|收益|降本)/.test(sentence) && !diagnosis.reportEvidence?.measures?.some(m=>m.stage==='realized' && sentence.includes(m.name) && m.period===diagnosis.analysisContext?.period))
      throw new Error('算术分解不能作为已实现收益。');
  }
  for (const sentence of answer.split(/[。；！？\n]/u)) {
    const hypothesis = /(?:^|[：:])\s*(?:若|如果|假如|仅当|只有)/u.test(sentence);
    for (const clause of sentence.split(/[、，,]/u)) {
      const savings = /(?:节省|节约|节费|降本收益|已兑现|降低成本|节支|收益为)[为约达可\s]*(?:人民币)?\s*([0-9.一二两三四五六七八九十百千万零点]+)\s*(万元|元)/u.exec(clause);
      if (savings) {
        const amount = Number(savings[1]) / (savings[2] === '元' ? 10000 : 1);
        const supported = diagnosis.reportEvidence?.measures?.some(m => m.stage === 'realized'
          && m.period === diagnosis.analysisContext?.period && clause.includes(m.name) && m.gross === amount
          && diagnosis.analysisContext?.currentStatus === 'closed');
        if (!supported) throw new Error('节费金额缺少同一措施、期间和金额的台账依据。');
      }
      const assertion = /(?:电价|采购价|合同单价|合同价|基本电费|需量费|峰段电量).{0,10}(?:上涨|导致|造成|上调|上升|增加)|(?:由于|源于|确认是|原因是).{0,10}(?:电价|采购价|需量费|基本电费)/u.exec(clause);
      const prefix = assertion ? clause.slice(0, assertion.index) : '';
      const conditional = /(?:若|如果|只有|不能判断是否存在|尚无证据表明|核对|核查|是否|无法确认|不能认定|不能归为|才可认定|(?:不能|无法|不足以|不宜)(?:直接|据此)?(?:判断|断定|确定|认定|推断|说明|证明|归为|归因于|确认))(?:同口径|是否|合同单价或|各分时|分时|为|采购|本期|本轮|是|系|由|存在|实际|的)*$/u.test(prefix);
      const hypotheticalFee = hypothesis && !/已核实|经核实|已确认|事实证明|实际已经/.test(clause);
      if (assertion && !conditional && !hypotheticalFee)
        throw new Error('计费原因缺少核实依据，请说明需要核对的账单项目。');
    }
  }
}

export async function generateCostFullReport(diagnosis: CostDiagnosis, model?: DeepSeekAgent): Promise<CostFullReport> {
  const analysis = buildCostReportAnalysis(diagnosis);
  const local: CostFullReport = { analysis, narrative: analysis.narrative, mode: 'local' };
  if (!model) return local;
  const evidence = {
    period: diagnosis.analysisContext?.period, baseline: diagnosis.baseline,
    causeCheck: analysis.managementSummary, findings: diagnosis.findings, status: analysis.state, coverage: diagnosis.coverage, title: analysis.title,
    business: analysis.narrative.business, drivers: analysis.narrative.drivers,
    potential: analysis.narrative.potential, strategy: analysis.narrative.strategy,
    costChange: diagnosis.change === null ? null : costMoney(diagnosis.change, true),
    production: analysis.production.comparable ? analysis.production.production : null,
    productionBasis: analysis.production.basis, operating: analysis.production.volume,
    attribution: diagnosis.attribution, allocation: diagnosis.allocationImpact,
    energy: analysis.energy.map(({ row, effect, narrative }) => ({
      name: row.name, unit: row.unit, change: row.change, volumeEffect: row.volumeEffect, averageEffect: row.averageEffect,
      quantity: row.current.quantity, previousQuantity: row.previous?.quantity, currentAverage: row.currentAverage,
      previousAverage: row.previousAverage, effect, narrative,
    })),
    scenarios: analysis.scenarios, strategies: analysis.strategies, measures: analysis.measures,
    measuresSummary: analysis.measures.length ? '现有适用期间措施按阶段列示。' : '当前没有可引用的措施台账记录。',
  };
  const facts = new Map([['E1', { label: '本轮成本报告的计算结果', data: evidence }]]);
  const signal = AbortSignal.timeout(42_000);
  type Chapter = keyof CostReportNarrative;
  const narrative = { ...analysis.narrative };
  const chapters: NonNullable<CostFullReport['chapters']> = {};
  const parseChapter = (chapter: Chapter, paragraphs: unknown) => {
    if (!Array.isArray(paragraphs) || !paragraphs.length || paragraphs.length > 2
      || paragraphs.some((item) => typeof item !== 'string' || !item.trim() || /[\r\n<>*]/.test(item))
      || !paragraphs.some((item) => /\{\{E1\./.test(item))) throw new Error(chapter + ' 的段落结构或证据引用无效。');
    const plain = paragraphs.join('\n').replace(/\{\{E1\.[A-Za-z0-9_.]+\}\}/g, '');
    if (/[0-9０-９]|[一二两三四五六七八九十百千万零〇点]+(?:万元|元\/|%|％|千瓦时|吨)/.test(plain)) {
      throw new Error(chapter + ' 有未通过占位符引用的数值。');
    }
    const rendered = costWording(renderGroundedAnswer(JSON.stringify({ answer: paragraphs.join('\n'), evidenceIds: ['E1'] }), facts).answer, diagnosis);
    if (/(?:成本|费用)下降\s*(?:平均综合用电成本|单位可变电费)下降/.test(rendered)) throw new Error('重复拼接了敏感性情景标签，请直接引用完整标签。');
    validateCostInterpretation(rendered, diagnosis);
    if (rendered.length > 680) throw new Error(chapter + ' 展开后正文过长。');
    return rendered.split('\n');
  };
  let pending: Chapter[] = [...costReportChapters];
  for (const repaired of [false, true]) {
    if (!pending.length) break;
    let parsed: Partial<Record<Chapter, unknown>> = {};
    let failure: string | undefined;
    try {
      const correction = repaired ? '\n只修正以下未通过的章节，返回对应字段，其他章节已定稿。'
        + JSON.stringify(pending.map(chapter => [chapter, chapters[chapter]?.errors.at(-1)])) : '';
      parsed = JSON.parse(await model.writeReport(instructions + correction, { E1: evidence }, signal));
    } catch (error) {
      failure = error instanceof Error ? error.message : '模型未返回可用报告。';
    }
    const invalid: Chapter[] = [];
    for (const chapter of pending) {
      const errors = chapters[chapter]?.errors ?? [];
      try {
        if (failure) throw new Error(failure);
        narrative[chapter] = parseChapter(chapter, parsed?.[chapter]);
        chapters[chapter] = { source: 'model', repaired, errors };
      } catch (error) {
        errors.push(error instanceof Error ? error.message : '章节校验失败。');
        chapters[chapter] = { source: 'rule', repaired, errors };
        invalid.push(chapter);
      }
    }
    pending = invalid;
    if (signal.aborted) break;
  }
  // Check each adopted chapter in the assembled report against the same frozen diagnosis.
  for (const chapter of costReportChapters) {
    const state = chapters[chapter]!;
    if (state.source !== 'model') continue;
    try { validateCostInterpretation(narrative[chapter].join('\n'), diagnosis); }
    catch (error) {
      narrative[chapter] = analysis.narrative[chapter];
      state.source = 'rule';
      state.errors.push(error instanceof Error ? error.message : '合并后事实校验失败。');
    }
  }
  const adopted = Object.values(chapters).filter(state => state.source === 'model').length;
  return { analysis, narrative, chapters, mode: adopted === costReportChapters.length ? 'deepseek' : adopted ? 'partial' : 'fallback' };
}
