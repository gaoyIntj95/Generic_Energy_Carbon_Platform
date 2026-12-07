// Validate the year format without imposing a rolling business-year range.
export function isDataYear(value: string): boolean {
  return /^[1-9]\d*$/.test(value) && Number.isSafeInteger(Number(value));
}
