import { describe, expect, it } from 'vitest';
import { formatConversion } from './statsFormat';

describe('formatConversion', () => {
  it('shows em dash when ratio is null or non-finite', () => {
    expect(formatConversion(null)).toBe('—');
    expect(formatConversion(undefined)).toBe('—');
    expect(formatConversion(Number.NaN)).toBe('—');
  });

  it('formats ratios as percents', () => {
    expect(formatConversion(0)).toBe('0%');
    expect(formatConversion(1)).toBe('100%');
    expect(formatConversion(0.65)).toBe('65%');
    expect(formatConversion(8 / 13)).toBe('61.5%');
  });
});
