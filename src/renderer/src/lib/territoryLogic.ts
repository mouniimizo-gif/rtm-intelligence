/** Pure helpers for the Territory Management page (kept separate so they can be unit-tested). */
import booleanPointInPolygon from '@turf/boolean-point-in-polygon'
import type { Feature, MultiPolygon, Polygon, Position } from 'geojson'
import { TERRITORY_COLORS } from '@shared/constants'
import type { AssignmentState, MapPoints, PlanAnalysis, Territory, TerritoryGeometry } from '@shared/types'
import { NEUTRAL } from './mapColors'

export const OVERLAP_COLOR = '#191919'

export const STATE_LABELS: Record<AssignmentState, string> = {
  inside: 'Inside its territory',
  manual: 'Pinned manually',
  overlap: 'In overlapping territories (not assigned)',
  outside: 'Not in any territory',
  pending: 'Needs update (boundaries say otherwise)'
}

export interface PlanPoints {
  customerIds: number[]
  territoryIds: (number | null)[]
  states: AssignmentState[]
  lat: number[]
  lng: number[]
  codes: string[]
  names: string[]
  colors: string[]
}

/** Joins the plan analysis (who goes where) with the map points (where customers are). */
export function buildPlanPoints(analysis: PlanAnalysis, points: MapPoints, territories: Territory[]): PlanPoints {
  const byId = new Map<number, number>()
  points.ids.forEach((id, i) => byId.set(id, i))
  const colorOf = new Map(territories.map((t) => [t.id, t.color]))
  const out: PlanPoints = { customerIds: [], territoryIds: [], states: [], lat: [], lng: [], codes: [], names: [], colors: [] }
  const { customerIds, territoryIds, states } = analysis.assignment
  customerIds.forEach((id, k) => {
    const i = byId.get(id)
    if (i === undefined) return
    const tid = territoryIds[k]
    out.customerIds.push(id)
    out.territoryIds.push(tid)
    out.states.push(states[k])
    out.lat.push(points.lat[i])
    out.lng.push(points.lng[i])
    out.codes.push(points.codes[i])
    out.names.push(points.names[i])
    out.colors.push(states[k] === 'overlap' ? OVERLAP_COLOR : tid !== null ? colorOf.get(tid) ?? NEUTRAL : NEUTRAL)
  })
  return out
}

/** Next free code like T01, T02… (keeps the pattern of the existing codes when it can). */
export function suggestCode(territories: Territory[]): string {
  const used = new Set(territories.map((t) => t.code))
  for (let n = territories.length + 1; n < 10_000; n++) {
    const code = `T${String(n).padStart(2, '0')}`
    if (!used.has(code)) return code
  }
  return ''
}

/** First palette colour not used yet (or cycles). */
export function suggestColor(territories: Territory[]): string {
  const used = new Set(territories.map((t) => t.color.toLowerCase()))
  return TERRITORY_COLORS.find((c) => !used.has(c)) ?? TERRITORY_COLORS[territories.length % TERRITORY_COLORS.length]
}

/** Combines boundary areas into one territory shape (a MultiPolygon when there are several). */
export function mergeAreas(features: Feature<Polygon | MultiPolygon>[]): TerritoryGeometry | null {
  const polygons: Position[][][] = []
  for (const f of features) {
    if (f.geometry.type === 'Polygon') polygons.push(f.geometry.coordinates)
    else polygons.push(...f.geometry.coordinates)
  }
  if (polygons.length === 0) return null
  return polygons.length === 1 ? { type: 'Polygon', coordinates: polygons[0] } : { type: 'MultiPolygon', coordinates: polygons }
}

/** [[south, west], [north, east]] of shapes, or null. */
export function boundsOf(geometries: (TerritoryGeometry | null)[]): [[number, number], [number, number]] | null {
  let s = Infinity, w = Infinity, n = -Infinity, e = -Infinity
  for (const g of geometries) {
    if (!g) continue
    const polys = g.type === 'Polygon' ? [g.coordinates] : g.coordinates
    for (const p of polys) for (const [lng, lat] of p[0] ?? []) {
      s = Math.min(s, lat); n = Math.max(n, lat); w = Math.min(w, lng); e = Math.max(e, lng)
    }
  }
  return s === Infinity ? null : [[s, w], [n, e]]
}

export function pointBounds(lat: number[], lng: number[]): [[number, number], [number, number]] | null {
  if (lat.length === 0) return null
  let s = Infinity, w = Infinity, n = -Infinity, e = -Infinity
  for (let i = 0; i < lat.length; i++) {
    s = Math.min(s, lat[i]); n = Math.max(n, lat[i]); w = Math.min(w, lng[i]); e = Math.max(e, lng[i])
  }
  return [[s, w], [n, e]]
}

/** How many of the given points lie inside a shape (for the "new territory" summary). */
export function countInside(geometry: TerritoryGeometry, lat: number[], lng: number[]): number {
  let n = 0
  for (let i = 0; i < lat.length; i++) if (booleanPointInPolygon([lng[i], lat[i]], geometry)) n++
  return n
}
