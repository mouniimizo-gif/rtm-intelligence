/** Pure helpers for the Route Planning page (kept separate so they can be unit-tested). */
import { ROUTE_FREQUENCY_LABELS, WEEKDAYS, type RouteFrequency } from '@shared/constants'
import type { RouteSettings } from '@shared/routeSchema'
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

export type LoadLevel = 'empty' | 'low' | 'ok' | 'high' | 'over'

/** Colour for a day cell: how full the day is, by visits or by time at outlets, whichever is fuller. */
export function loadLevel(d: RouteDayStats | undefined, limits: Pick<RouteSettings, 'maxVisitsPerDay' | 'dayMinutes'>): LoadLevel {
  if (!d || d.visits === 0) return 'empty'
  if (d.overVisits || d.overMinutes) return 'over'
  const share = Math.max(d.visits / limits.maxVisitsPerDay, d.minutes / limits.dayMinutes)
  if (share >= 0.9) return 'high'
  if (share < 0.5) return 'low'
  return 'ok'
}

export const LEVEL_LEGEND: { level: LoadLevel; label: string }[] = [
  { level: 'low', label: 'Under half full' },
  { level: 'ok', label: 'Balanced' },
  { level: 'high', label: 'Near the limit (90%+)' },
  { level: 'over', label: 'Over the limit' }
]

/** 405 → "6h 45m". */
export function hoursMinutes(minutes: number): string {
  const h = Math.floor(minutes / 60)
  const m = Math.round(minutes % 60)
  if (h === 0) return `${m}m`
  return m === 0 ? `${h}h` : `${h}h ${m}m`
}

/** "Sat to Thu" when the working days follow each other (Saturday first), otherwise "Sat, Mon, Wed". */
export function workingDaysLabel(days: number[]): string {
  const order = days.map((d) => WEEKDAYS.findIndex((w) => w.day === d)).sort((a, b) => a - b)
  const inARow = order.every((x, i) => i === 0 || x === order[i - 1] + 1)
  const names = order.map((x) => WEEKDAYS[x].short)
  return names.length > 2 && inARow ? `${names[0]} to ${names[names.length - 1]}` : names.join(', ')
}

/** The plan's settings in one line, for the strip above the calendar. */
export function settingsSummary(s: RouteSettings): { label: string; value: string }[] {
  const freq = (['A', 'B', 'C'] as const).map((c) => `${c} ${frequencyLabel(s.frequency[c]).toLowerCase()}`)
  if (s.frequency.none !== s.frequency.C) freq.push(`no class ${frequencyLabel(s.frequency.none).toLowerCase()}`)
  return [
    { label: 'Days', value: workingDaysLabel(s.workingDays) },
    { label: 'Start', value: s.start ? s.start.label || `${s.start.lat}, ${s.start.lng}` : 'first outlet' },
    { label: 'Max', value: `${s.maxVisitsPerDay} visits, ${hoursMinutes(s.dayMinutes)} at outlets` },
    { label: 'Frequency', value: freq.join(' · ') },
    ...(s.includeProspects ? [{ label: 'Prospects', value: 'included' }] : []),
    ...(s.keepClustersTogether ? [{ label: 'Clusters', value: 'kept on one day' }] : [])
  ]
}
