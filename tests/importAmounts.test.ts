import { describe, expect, it } from 'vitest';
import { compareImportAmounts, sumImportAmounts } from '../src/modules/data-management/importAmounts';
describe('decimal import quantities without a business tolerance',()=>{
  it('adds small decimal and exponent inputs without a binary tail',()=>{
    expect(sumImportAmounts([.1,.2])).toBe(.3);expect(compareImportAmounts([.1,.2],.3)).toBe(0);expect(compareImportAmounts([1e-8,2e-8],3e-8)).toBe(0);expect(sumImportAmounts([])).toBe(0);
  });
  it('preserves real differences and compares large sums before converting back to numbers',()=>{
    expect(compareImportAmounts([.1,.20000000000000004],.3)).toBe(1);expect(compareImportAmounts([1e20,1],1e20)).toBe(1);expect(compareImportAmounts(0,[.000000001])).toBe(-1);
  });
});
