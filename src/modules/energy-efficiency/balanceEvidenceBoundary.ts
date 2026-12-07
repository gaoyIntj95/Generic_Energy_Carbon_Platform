// The current interpretation tools provide ledger and comparison data, not field observations.
const runtimeSubject = /待机|空转|空载|低负荷|启停|停机|设备故障|故障设备|基础负荷|非生产时段|产线|工艺环节|工序|运行组合|运行安排|负荷分配|输配/;
const localization = /集中(?:在|于)|(?:主要|多)?(?:发生|出现在|落在)(?:在|于)?|主要(?:是|位于)|来自|来源(?:于|是)|源于|归因|所致|造成|导致|引起|驱动|贡献最大|占.{0,20}(?:大部分|主要部分|多数)|新增用能(?:主要|多)发生|主因(?:在|是|为)|(?:已|可以)(?:定位|认定|确认|证实)|(?:证实|表明|确定|确认).{0,12}(?:存在|发生)|关键耗能(?:点|环节)(?:为|是)|(?:是|为).{0,16}(?:增耗|耗能)(?:来源|主因|主导|核心)|(?:推高|拉高|拖累)(?:了)?(?:本期|单位|强度|用能|能效|单耗)/;
const uncertainty = /可能|待核|假设|有待|尚需|尚无|无法|未能|不能|需.{0,10}(?:验证|核实|确认)/;
const checkFirst = /^(?:(?:建议|试验前|现场|优先|应|须|可|先|再|需|要)[，、 ]*)*(?:核对|复核|核查|检查|验证|评估|补齐|补取|确认|核实|比较|排查|试调|选择|选取|对齐|开展|在|若|如果|如经|仅当|只有)/;

export function unsupportedRuntimeClaim(text: string) {
  return text.split(/[。！？；;\n]/).some(sentence => {
    const condition = /^(?:若|如果|仅当|只有|在.{0,30}(?:确认|核实|经验证))/.test(sentence.trim());
    // A conditional can govern its action, but a later contrast can start a separate claim.
    const statement = condition ? sentence.split(/[，,](?:但|然而|实际上|实际)/).slice(1).join('。') : sentence;
    const qualified = statement.replace(/(?:尚不能|无法|不足以|不能|不得)确认.{0,40}(?=$|[，,])/g, '');
    for (const part of qualified.split(/[，,]/)) {
      const clause = part.trim();
      if (!runtimeSubject.test(clause) || !localization.test(clause)) continue;
      const claim = clause.search(localization);
      const hedge = clause.search(uncertainty);
      if (hedge >= 0 && hedge < claim) continue;
      if (checkFirst.test(clause) && /(?:是否|能否|有无|以判断|以验证)/.test(clause.slice(0, claim))) continue;
      // Feasibility requirements and trial instructions can refer to a field-confirmed adjustment window.
      if (/(?:须|应|需|先)(?:核实|确认|证实).{0,12}(?:存在可调整|确实可|可以调整)/.test(clause)) continue;
      if (/^(?:在|从|选|缩短|调整|试调).{0,38}已确认可调整/.test(clause)) continue;
      return true;
    }
    return false;
  });
}
