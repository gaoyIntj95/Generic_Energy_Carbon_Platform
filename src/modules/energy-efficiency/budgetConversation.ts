import { budgetAmount, type BudgetDiagnosis, type BudgetScenario } from './budgetAnalysis';
import type { CostAttachmentPreview } from './costAttachment';

type Attachment = { fileName: string; preview?: CostAttachmentPreview };
const amount = '(\\d+(?:\\.\\d+)?)';
const units = '(tCO₂e|tCO2e|tce|吨|t|千克|kg|件|台|套|平方米|m²|m2)';
const normalizeUnit = (unit: string) => ({ 吨: 't', 千克: 'kg', tco2e: 'tco₂e', m2: 'm²', 平方米: 'm²' }[unit.toLowerCase()] ?? unit.toLowerCase());
const monthClause = new RegExp('^(剩余月份|每月|下半年|(\\d{1,2})月?(?:[—–至-](\\d{1,2})月?|(起))?)(?:每月)?(?:的)?(?:将|把|新增)?(?:计划产量|计划生产|计划排产|生产|产量|预计净节能量|净节能量|预计节能|净节能|节能量?|预计净减排量|净减排量|预计减排|净减排|减排量?)?(?:改为|调整为|为|是|[:：])?' + amount + units + '$', 'i');
// Only discard a question about the output. Additional assumptions must still be validated.
const outputQuestion = /[，,]\s*(?:全年|年末|年度|年底)(?:预计)?(?:预算执行率|预算余量|预算|用能|能耗|排放)(?:会|将|预计|大约|是|为|增加|减少|变成|发生|变化|有|什么|多少|怎样|怎么样|影响|变化量|变化|的|到|何|差异)+[？?。]?$/;
const relativeProduction = /^(?:请|帮我|试算|测算|计算|如果|假设)*(剩余月份|剩余各月|\d{1,2}月份?)(?:每月)?(?:的)?(?:计划)?(?:产量(?:相比|较)?(?:基准推算产量|基准产量|基准)?)?(增加|减少|提高|降低|上升|下降|增产|减产|增长|下调)(\d+(?:\.\d+)?)%[。？?]?$/;

export class UnrecognizedBudgetParameters extends Error {}

export class BudgetParameterQuestion extends Error {
  constructor(message: string, readonly prefix: string, readonly replyPattern: RegExp, readonly suffix = '') {
    super(message);
  }
}

function relativeProductionInput(diagnosis: BudgetDiagnosis, period: string, direction: string, percent: number) {
  const { budget, production } = diagnosis;
  const singleMonth = /^\d/.test(period);
  const index = singleMonth ? parseInt(period, 10) - budget.actual.length - 1 : null;
  if (budget.forecast === null || !budget.forecastMonths.length || (index !== null && (index < 0 || index >= budget.forecastMonths.length))) {
    throw new Error('该月份没有可用于试算的剩余月份预测，请核对月份或补齐基准预测。');
  }
  if (diagnosis.kind !== 'energy' || !production || production.intensity <= 0 || !Number.isFinite(production.intensity)) {
    throw new Error('本轮缺少在相同产品范围下推算产量所需的单位产量用能。请提供各月计划产量，碳排放还需提供适用的能源排放强度。');
  }
  const increase = /增加|提高|上升|增产|增长/.test(direction);
  const factor = 1 + (increase ? percent : -percent) / 100;
  if (!Number.isFinite(factor) || percent <= 0 || factor <= 0) throw new Error('请输入有效的变化比例。停产月份需另行核实基础用能。');
  const values = budget.forecastMonths.map((value, i) => value / production.intensity * (index === null || i === index ? factor : 1));
  if (values.some(value => !Number.isFinite(value) || value <= 0)) throw new Error('剩余月份有无法推算产量的月份，请提供明确的分月计划。');
  const otherMonths = singleMonth && budget.forecastMonths.length > 1 ? '其他月份沿用基准，' : '';
  const source = period + '较基准推算产量' + (increase ? '增加' : '减少') + percent + '%。以分月基准用能和本轮单位产量用能反推产量，' + otherMonths + '假设产品结构与单位产量用能保持一致。';
  return { kind: 'production' as const, values, source, carbonParameters: undefined };
}

export function budgetScenarioSuggestions(diagnosis: BudgetDiagnosis) {
  const { budget, production } = diagnosis;
  if (budget.complete || budget.forecast === null || !budget.forecastMonths.length) return [];
  const highest = Math.max(...budget.forecastMonths);
  const month = budget.actual.length + budget.forecastMonths.indexOf(highest) + 1;
  const carbon = diagnosis.kind === 'carbon';
  const unit = carbon ? 'tCO₂e' : 'tce';
  const measure = carbon ? '净减排量' : '净节能量';
  const reduction = Math.min(100, Math.floor(highest) / 100);
  const options = [];
  if (!carbon && production && Number.isFinite(production.intensity) && production.intensity > 0
    && budget.forecastMonths.every(value => value > 0)) {
    options.push({ kind: 'production' as const, title: '生产计划调整', label: month + '月增产10%', shortDetail: '评估增产影响', detail: '以同口径单位产量用能推算当月参照产量。',
      question: '试算' + month + '月产量较基准增加10%' });
  }
  if (reduction > 0 && (!carbon || diagnosis.carbonMonthly)) {
    const inputs = budget.forecastMonths.map((_, i) => {
      const current = budget.actual.length + i + 1;
      return current + '月' + measure + (current === month ? reduction : 0) + unit;
    });
    const capped = highest * 0.01 > 100;
    options.push({ kind: 'savings' as const, title: carbon ? '降碳措施实施' : '节能措施实施',
      label: month + '月' + (carbon ? '净减排' : '净节能') + (capped ? budgetAmount(reduction) + ' ' + unit : '1%'),
      shortDetail: capped ? '已达假设上限' : '约' + budgetAmount(reduction) + ' ' + unit,
      detail: '按当月基准' + (carbon ? '排放估算量' : '用能') + '的1%取值，' + (capped ? '本次假设上限为100 ' + unit : '约' + budgetAmount(reduction) + ' ' + unit) + '。',
      question: '试算' + inputs.join('，') });
  }
  return budget.target !== null && budget.target > 0 && budget.forecast > budget.target ? options.reverse() : options;
}

export function budgetConversationInput(diagnosis: BudgetDiagnosis, text: string, attachments: Attachment[], current: 'baseline' | BudgetScenario['kind'], draft?: Record<string, string>) {
  text = text.trim().replace(outputQuestion, '').replace(/^(?:如果|假设)/, '');
  const noPeriod = text.replace(/\s/g, '').match(/^(?:试算)?(产量(?:增加|减少|下降|提高|增长)\d+(?:\.\d+)?[%％])[？?。]?$/);
  if (noPeriod) throw new BudgetParameterQuestion('请说明产量变化适用于哪个剩余月份，或回复「剩余月份」用于全部剩余月份。', '', /^(?:\d{1,2}月份?|剩余月份)$/, noPeriod[1]);
  const partialRatio = text.replace(/\s/g, '').match(/^(?:试算)?(剩余月份|\d{1,2}月份?)产量(增加|下降|减少|增长)$/);
  if (partialRatio) throw new BudgetParameterQuestion('请补充相对基准推算产量的变化比例，例如「5%」。', partialRatio[1] + '产量' + partialRatio[2], /^\d+(?:\.\d+)?[%％]$/);
  const relative = text.replace(/\s/g, '').replace(/％/g, '%').match(relativeProduction);
  if (relative && /产量|增产|减产/.test(relative[0])) return relativeProductionInput(diagnosis, relative[1], relative[2], Number(relative[3]));
  const revisingCurrent = current !== 'baseline' && /^(?:请)?(?:把|将)\d{1,2}月(?:改为|调整为)/.test(text);
  const production = /计划产量|计划生产|生产计划|计划排产|排产|(?:月|把)产量/.test(text) || revisingCurrent && current === 'production';
  const savings = /净节能量|净减排量|节能|减排/.test(text) || revisingCurrent && current === 'savings';
  const request = /^(?:请)?(?:帮我)?(?:试算|测算|计算|重新试算|把|将)/.test(text);
  const fromFile = /^(?:请)?(?:按|用)(?:附件|上传的表格)(?:进行)?(?:试算|测算|计算)/.test(text);
  const containsMonthlyInput = /(?:\d{1,2}月|剩余月份|每月|下半年).{0,32}\d/.test(text);
  if (!fromFile && !(request || containsMonthlyInput && (production || savings))) return;
  if (request && !production && !savings) return;
  if (production && savings) throw new Error('请先试算生产计划或节能减排措施中的一种，两种方案可分别对比。');
  if (diagnosis.budget.forecast === null || !diagnosis.budget.forecastMonths.length) {
    throw new Error('本轮缺少可用于试算的全年基准预测。请先核对预算分析中的缺项。');
  }
  const months = diagnosis.budget.forecastMonths.map((_, i) => diagnosis.budget.actual.length + i + 1);
  let kind: BudgetScenario['kind'] = production ? 'production' : 'savings';
  let clauses = text.replace(/^(?:请)?(?:帮我)?(?:重新试算|试算|测算|计算)?[：:\s]*(?:把|将)?/, '')
    .replace(/[。？?]$/, '').split(/[，,；;。\n]/).map(clause => clause.replace(/\s/g, '')).filter(Boolean);
  let source = ('本轮对话假设：' + text).slice(0, 300);
  if (fromFile) {
    const file = attachments.length === 1 ? attachments[0] : undefined;
    if (!file?.fileName.toLowerCase().endsWith('.xlsx') || file.preview?.status !== 'parsed') {
      throw new Error('请上传一份完整读取的 XLSX 月度表，或直接在对话中填写月份、数值和单位。');
    }
    const header = /^A1 月份 \| B1 (计划产量|净节能量|净减排量)[（(](.+)[）)]$/;
    const [first, ...rows] = file.preview.excerpts;
    const columns = first?.text.match(header);
    if (!columns || !rows.length) throw new Error('请在 Excel 首行填写「月份」和「计划产量（单位）」「净节能量（tce）」或「净减排量（tCO₂e）」中的一项。');
    kind = columns[1] === '计划产量' ? 'production' : 'savings';
    if ((production || savings) && kind !== (production ? 'production' : 'savings')) throw new Error('对话指定的试算类型与附件表头不一致，请核对。');
    if (kind === 'savings' && columns[1] !== (diagnosis.kind === 'carbon' ? '净减排量' : '净节能量')) {
      throw new Error('附件的措施类型与当前预算类型不一致，请核对。');
    }
    const sheet = first.location.split(' · 第 ')[0] + ' · 第 ';
    clauses = rows.map((row) => {
      const item = row.text.match(/^A(\d+) (\d{1,2})月? \| B\1 (\d+(?:\.\d+)?)$/);
      if (!item || !row.location.startsWith(sheet)) throw new Error('请核对附件，试算表应只有月份和每月数值两列。');
      return item[2] + '月' + item[3] + columns[2];
    });
    clauses.push(...text.split(/[，,；;。\n]/).slice(1).map(clause => clause.trim()).filter(Boolean));
    source = (file.fileName + ' · ' + first.location.split(' · 第 ')[0]).slice(0, 300);
  } else if (kind === 'savings' && (diagnosis.kind === 'carbon' ? /节能/.test(text) : /减排/.test(text))) {
    throw new Error('措施类型与当前预算类型不一致，请核对预算页签及单位。');
  }
  const previous = diagnosis.scenarios.find(item => item.kind === kind);
  const isRevision = !fromFile && /改为|调整为/.test(text);
  if (!fromFile && months.length > 1 && /剩余月份/.test(text) && !/每月|各月|逐月/.test(text) && !isRevision) {
    throw new Error('请说明剩余月份各月采用的数值。若各月相同，可填写「剩余月份每月」及数值、单位。');
  }
  const inputs = new Map<number, number>();
  let intensity: number | undefined;
  let productionUnit: string | undefined;
  const intensityClause = new RegExp('^(?:能源)?排放强度[：:]?' + amount + 'tCO[₂2]e/' + units + '$', 'i');
  for (const clause of clauses) {
    const intensityMatch = kind === 'production' && diagnosis.kind === 'carbon' && clause.match(intensityClause);
    if (intensityMatch) {
      if (intensity !== undefined) throw new Error('请只提供一个适用于本方案的能源排放强度。');
      intensity = Number(intensityMatch[1]);
      if (productionUnit && normalizeUnit(productionUnit) !== normalizeUnit(intensityMatch[2])) throw new Error('排放强度的产量单位与计划产量不一致。');
      productionUnit = intensityMatch[2];
      continue;
    }
    const match = clause.match(monthClause);
    if (!match) throw new UnrecognizedBudgetParameters('请写明月份、数值和单位，例如「试算7—12月每月计划产量1000吨」或「试算剩余月份每月净节能量10tce」。');
    const [, period, first, last, onward, value, unit] = match;
    const expected = kind === 'savings' ? (diagnosis.kind === 'carbon' ? 'tCO₂e' : 'tce')
      : diagnosis.kind === 'carbon' ? productionUnit ?? unit : diagnosis.scenarioUnit;
    if (!expected || normalizeUnit(unit) !== normalizeUnit(expected)) {
      throw new Error(expected ? '请使用本轮单位「' + expected + '」填写月度数值。' : '本轮缺少可用于试算的产量及单位产量用能数据。');
    }
    if (kind === 'production') productionUnit ??= unit;
    const start = period === '下半年' ? 7 : first ? Number(first) : months[0];
    const end = period === '下半年' || onward ? 12 : first ? Number(last ?? first) : months.at(-1)!;
    if (start > end || !months.includes(start) || !months.includes(end)) throw new Error('请只提供本轮剩余月份的数值，范围为 ' + months[0] + '—' + months.at(-1) + ' 月。');
    for (let month = start; month <= end; month++) {
      if (inputs.has(month)) throw new Error(month + ' 月提供了多个数值，请核对后重试。');
      inputs.set(month, Number(value));
    }
  }
  const revisionDraft = isRevision && current === kind ? draft : undefined;
  const values = months.map(month => {
    if (inputs.has(month)) return inputs.get(month);
    const edited = revisionDraft?.['month-' + month];
    if (edited !== undefined) return edited.trim() ? Number(edited) : undefined;
    return isRevision ? previous?.months.find(item => item.month === month)?.input : undefined;
  });
  const missing = months.filter((_, i) => values[i] === undefined);
  if (missing.length) {
    const label = kind === 'production' ? '计划产量。' : '措施预计量。未实施的措施月份可填 0。';
    throw new BudgetParameterQuestion('还需补充 ' + missing.join('、') + ' 月的' + label, text + '，', /^(?:\d{1,2}月|\d{1,2}[—至-]\d{1,2}月)/);
  }
  if (isRevision && (previous || revisionDraft)) {
    source = ('本轮对话修订，原依据：' + (revisionDraft?.source ?? previous?.source ?? text)).slice(0, 300);
    if (kind === 'production' && diagnosis.kind === 'carbon' && (previous?.carbon || revisionDraft?.productionUnit)) {
      const expectedUnit = revisionDraft?.productionUnit ?? previous!.carbon!.inputUnit;
      if (!productionUnit || normalizeUnit(productionUnit) !== normalizeUnit(expectedUnit)) {
        throw new Error('修订产量须沿用原方案单位「' + expectedUnit + '」。');
      }
      intensity ??= revisionDraft?.intensity === undefined ? previous?.carbon?.intensity : revisionDraft.intensity.trim() ? Number(revisionDraft.intensity) : undefined;
    }
  }
  const carbonParameters = kind === 'production' && diagnosis.kind === 'carbon' ? { productionUnit, intensity } : undefined;
  if (carbonParameters && intensity === undefined) throw new BudgetParameterQuestion('请补充适用于该计划的能源排放强度，例如「排放强度0.5tCO₂e/吨」。', text + '，', /^(?:能源)?排放强度/);
  return { kind, values, source, ...(carbonParameters && { carbonParameters }) };
}
