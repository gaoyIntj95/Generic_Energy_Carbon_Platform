import type { BalancePeriod } from './balanceAiContract';

export function balancePeriodKey(period: BalancePeriod) {
  return period.grain === 'year' ? String(period.year) : period.year + '-' + String(period.month).padStart(2, '0');
}

export function isSiteObservation(text: string) {
  if (/[?？]|如果|假设|假如|是否|为什么|怎么|请核查|请分析|可能|据说/.test(text)) return false;
  return /^(?:现场说明|现场情况|核查结果)[：:]|(?:现场|巡检|现场核查).{0,8}(?:发现|记录|观察到)|(?:设备|空压机|风机).{0,14}(?:没有断电|未断电|仍通电|持续待机|未关闭|没有及时关闭)|增加.{0,8}(?:夜班|待机时间)/.test(text);
}

export function suggestSupplementObject(text: string, objects: ReadonlyArray<{ id: string; name: string }>) {
  const matches = objects.filter(object => object.name.length > 1 && text.includes(object.name));
  const specific = matches.filter(object => !matches.some(other => other.name !== object.name && other.name.includes(object.name)));
  return specific.length === 1 ? specific[0].id : '';
}

export function suggestSupplementPeriod(text: string, period: BalancePeriod) {
  if (/去年|前年|明年|最近|上个月|上月|下月|今月|本月|\d\s*[-—–、到至]\s*\d{1,2}\s*月/.test(text)) return '';
  const keys = new Set<string>();
  for (const match of text.matchAll(/\b(\d{4})-(0[1-9]|1[0-2])(?:-\d{2})?\b/g)) keys.add(match[1] + '-' + match[2]);
  for (const match of text.matchAll(/(?:(\d{4})\s*年\s*)?(\d{1,2})\s*月/g)) {
    const year = Number(match[1] ?? period.year);
    const month = Number(match[2]);
    if (month < 1 || month > 12) return '';
    keys.add(year + '-' + String(month).padStart(2, '0'));
  }
  if (!keys.size) {
    for (const match of text.matchAll(/(\d{4})\s*年(?:度)?/g)) keys.add(match[1]);
    if (!keys.size && /本期分析|本轮分析/.test(text)) keys.add(balancePeriodKey(period));
  }
  return keys.size === 1 ? [...keys][0] : '';
}
