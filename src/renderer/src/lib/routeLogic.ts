/** Pure helpers for the Route Planning page (kept separate so they can be unit-tested). */
import { ROUTE_FREQUENCY_LABELS, WEEKDAYS, type RouteFrequency } from '@shared/constants'
import type { RouteCustomer, RouteDayStats, RoutePlanDetail, RoutePlanSummary, RouteTerritoryRow, RouteVisit } from '@shared/types'

export const STATUS_TEXT = { draft: 'Draft', active: 'Active', archived: 'Archived' } as const

export function dayShort(day: number): string {
  return WEEKDAYS.find((w) => w.day === day)?.short ?? String(day)
}

export function dayName(day: number): string {
  return WEEKDAYS.find((w) => w.day === day)?.name ?? String(day)
}

export function frequencyLabel(f: number): string {
  return ROUTE_FREQUENCY_LABELS[f as RouteFrequency] ?? `${f} per 4 weeks`
}

export function routePlanLabel(p: RoutePlanSummary): string {
  return `v${p.version} (${STATUS_TEXT[p.status]})`
}

/** The plan to show for a territory: active first, then the newest draft, then the newest. */
export function preferredPlan(row: RouteTerritoryRow): RoutePlanSummary | null {
  return row.plans.find((p) => p.status === 'active') ?? row.plans.find((p) => p.status === 'draft') ?? row.plans[0] ?? null
}

/** Weeks (rows) × working days (columns) of day statistics. */
export function dayGrid(detail: RoutePlanDetail): { weeks: number[]; days: number[]; cell: (week: number, day: number) => RouteDayStats | undefined } {
  const days = detail.settings.workingDays
  const map = new Map(detail.days.map((d) => [`${d.week}:${d.weekday}`, d]))
  return { weeks: [1, 2, 3, 4], days, cell: (week, day) => map.get(`${week}:${day}`) }
}

export interface DayStop {
  visit: RouteVisit
  customer: RouteCustomer
}

/** The ordered stops of one day. */
export function dayStops(detail: RoutePlanDetail, week: number, weekday: number): DayStop[] {
  const byId = new Map(detail.customers.map((c) => [c.id, c]))
  return detail.visits
    .filter((v) => v.week === week && v.weekday === weekday)
    .sort((a, b) => a.sequence - b.sequence)
    .flatMap((visit) => {
      const customer = byId.get(visit.customerId)
      return customer ? [{ visit, customer }] : []
    })
}

/** Workload spread: how much busier the busiest day is than the quietest (in %). */
export function workloadSpread(detail: RoutePlanDetail): number | null {
  const { minDayVisits, maxDayVisits } = detail.summary
  if (maxDayVisits === 0) return null
  return Math.round(((maxDayVisits - minDayVisits) / maxDayVisits) * 100)
}

/** Parses "30.0444, 31.2357" (also Arabic digits) into a point, or null. */
export function parseLatLng(text: string): { lat: number; lng: number } | null {
  const latin = text.replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660)).replace(/٫/g, '.')
  const m = latin.trim().match(/^(-?\d+(?:\.\d+)?)\s*[,;\s]\s*(-?\d+(?:\.\d+)?)$/)
  if (!m) return null
  const lat = Number(m[1])
  const lng = Number(m[2])
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) return null
  return { lat, lng }
}

/** Colour for a day cell by load (share of the plan's max visits per day). */
export function loadLevel(d: RouteDayStats | undefined, maxVisitsPerDay: number): 'empty' | 'low' | 'ok' | 'high' | 'over' {
  if (!d || d.visits === 0) return 'empty'
  if (d.overVisits || d.overMinutes) return 'over'
  const share = d.visits / maxVisitsPerDay
  if (share >= 0.9) return 'high'
  if (share < 0.5) return 'low'
  return 'ok'
}
