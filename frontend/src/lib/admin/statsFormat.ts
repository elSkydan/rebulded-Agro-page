/**
 * Display helpers for admin funnel stats (#61).
 * Conversions are API ratios in [0, 1] (or null when the denominator is 0).
 */

export function formatConversion(ratio: number | null | undefined): string {
  if (ratio == null || !Number.isFinite(ratio)) return '—';
  const pct = Math.round(ratio * 1000) / 10;
  return `${pct % 1 === 0 ? pct.toFixed(0) : pct.toFixed(1)}%`;
}

export const STATS_PERIOD_OPTIONS = [
  { value: 'today', label: 'Сьогодні' },
  { value: '7d', label: '7 днів' },
  { value: '30d', label: '30 днів' },
  { value: 'all', label: 'Увесь час' },
] as const;

export type StatsPeriodOption = (typeof STATS_PERIOD_OPTIONS)[number]['value'];

export const DEFAULT_STATS_PERIOD: StatsPeriodOption = '7d';
