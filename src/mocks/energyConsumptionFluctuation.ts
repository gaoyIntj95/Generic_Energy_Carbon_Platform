export interface ConsumptionMonth {
  month: number;
  physicalAmount: number | null;
  standardCoalAmount: number | null;
  closed: boolean;
}

export function analyzeConsumptionMonths(months: ConsumptionMonth[]) {
  const valid = months.filter((item) => item.closed && item.standardCoalAmount !== null);
  const average = valid.length ? valid.reduce((sum, item) => sum + item.standardCoalAmount!, 0) / valid.length : null;
  const canJudge = valid.length >= 3 && average !== null && average > 0;
  return {
    average,
    validMonthCount: valid.length,
    canJudge,
    months: months.map((item) => {
      const deviation = canJudge && item.closed && item.standardCoalAmount !== null
        ? (item.standardCoalAmount - average!) / average! * 100 : null;
      // 仅容忍浮点运算尾差，不使用页面舍入值判断阈值。
      const epsilon = Number.EPSILON * Math.max(1, Math.abs(deviation ?? 0)) * 16;
      const status = deviation === null ? '暂不判断' as const
        : deviation >= 12 - epsilon ? '偏高' as const
          : deviation <= -12 + epsilon ? '偏低' as const : '正常' as const;
      return { ...item, deviation, status };
    }),
  };
}
