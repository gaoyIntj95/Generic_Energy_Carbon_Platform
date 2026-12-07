// Add the decimal values represented by finite inputs without binary intermediate
// rounding. This does not round source data or introduce a business tolerance.
function decimal(value: number) {
  if (!Number.isFinite(value)) throw new RangeError('Expected a finite import amount');
  const [mantissa, exponent = '0'] = value.toString().split('e');
  const scale = (mantissa.split('.')[1]?.length ?? 0) - Number(exponent);
  const coefficient = BigInt(mantissa.replace('.', ''));
  return { coefficient: scale < 0 ? coefficient * 10n ** BigInt(-scale) : coefficient, scale: Math.max(0, scale) };
}
function total(values: readonly number[]) {
  const parts = values.map(decimal);
  const scale = Math.max(0, ...parts.map(part => part.scale));
  return { coefficient: parts.reduce((sum, part) => sum + part.coefficient * 10n ** BigInt(scale - part.scale), 0n), scale };
}
export function sumImportAmounts(values: readonly number[]): number {
  const sum = total(values);
  return Number(`${sum.coefficient}e-${sum.scale}`);
}
export function compareImportAmounts(left: number | readonly number[], right: number | readonly number[]): number {
  const a = total(typeof left === 'number' ? [left] : left);
  const b = total(typeof right === 'number' ? [right] : right);
  const scale = Math.max(a.scale, b.scale);
  const difference = a.coefficient * 10n ** BigInt(scale - a.scale) - b.coefficient * 10n ** BigInt(scale - b.scale);
  return difference < 0n ? -1 : difference > 0n ? 1 : 0;
}
