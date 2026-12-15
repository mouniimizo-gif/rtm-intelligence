import type { AllocationBalance } from '@shared/constants'
import { formatNumber } from './format'

/** How the balanced figure is shown: workload in hours per 4-week cycle, otherwise a count/sum. */
export function formatLoad(balanceBy: AllocationBalance, value: number): string {
  if (balanceBy === 'workload') return `${formatNumber(Math.round((value / 60) * 10) / 10)} h`
  if (balanceBy === 'distance') return `${formatNumber(Math.round(value))} km`
  return formatNumber(Math.round(value))
}

export const LOAD_HEADING: Record<AllocationBalance, string> = {
  workload: 'Visit hours / 4 weeks',
  distance: 'Est. km / 4 weeks',
  outlets: 'Outlets counted',
  potential: 'Potential'
}

export function formatDeviation(pct: number): string {
  const r = Math.round(pct * 10) / 10
  return `${r > 0 ? '+' : r < 0 ? '−' : '±'}${Math.abs(r).toFixed(1)}%`
}

/** Default name for a new auto-allocated draft, e.g. "Auto allocation 2026-12-15 17.40". */
export function defaultAllocationName(now = new Date()): string {
  const p = (n: number) => String(n).padStart(2, '0')
  return `Auto allocation ${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())} ${p(now.getHours())}.${p(now.getMinutes())}`
}
