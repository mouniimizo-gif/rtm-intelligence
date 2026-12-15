/**
 * Coverage Analytics engine (pure functions, no database): decides where each outlet in scope
 * stands (no coordinates → … → covered by an active journey plan) and adds the figures up by
 * territory, governorate, district, customer type and class.
 */
import {
  CLASSIFICATIONS,
  COVERAGE_DIMENSIONS,
  COVERAGE_STAGES,
  type Classification,
  type CoverageDimension,
  type CoverageStage,
  type CustomerStatus
} from '@shared/constants'
import type { CoverageFigures, CoverageGap, CoverageRow } from '@shared/types'

export interface CoverageOutlet {
  id: number
  code: string
  name: string
  typeId: number
  typeName: string
  classification: Classification | null
  potential: number | null
  status: CustomerStatus
  governorate: string | null
  district: string | null
  hasCoordinates: boolean
  /** Territory of the open assignment in the active territory plan, or null. */
  territoryId: number | null
  /** Unassigned outlets with coordinates: territories of the active plan whose shape contains them. */
  containing: number[]
  /** Visits per 4-week cycle in the active journey plan of the outlet's territory. */
  visits: number
}

export interface CoverageTerritory {
  id: number
  code: string
  name: string
  ownerName: string | null
  hasJourneyPlan: boolean
}

export interface CoverageResult {
  totals: CoverageFigures
  stages: Record<CoverageStage, number>
  dimensions: Record<CoverageDimension, CoverageRow[]>
  /** All uncovered outlets, highest potential first. */
  gaps: CoverageGap[]
}

export function coverageStage(o: CoverageOutlet, hasTerritoryPlan: boolean, territories: Map<number, CoverageTerritory>): CoverageStage {
  if (!o.hasCoordinates) return 'no_coordinates'
  if (!hasTerritoryPlan) return 'no_territory_plan'
  if (o.territoryId === null || !territories.has(o.territoryId)) {
    if (o.containing.length > 1) return 'overlap'
    if (o.containing.length === 1) return 'pending_assignment'
    return 'outside'
  }
  if (!territories.get(o.territoryId)!.hasJourneyPlan) return 'no_journey_plan'
  return o.visits > 0 ? 'covered' : 'not_in_journey_plan'
}

export function emptyFigures(): CoverageFigures {
  return { outlets: 0, withCoordinates: 0, assigned: 0, covered: 0, visitsPerCycle: 0, classA: 0, classACovered: 0, potentialTotal: 0, potentialCovered: 0, unscored: 0 }
}

function add(f: CoverageFigures, o: CoverageOutlet, stage: CoverageStage, assigned: boolean): void {
  const covered = stage === 'covered'
  f.outlets++
  if (o.hasCoordinates) f.withCoordinates++
  if (assigned) f.assigned++
  if (covered) {
    f.covered++
    f.visitsPerCycle += o.visits
  }
  if (o.classification === 'A') {
    f.classA++
    if (covered) f.classACovered++
  }
  if (o.potential === null) f.unscored++
  else {
    f.potentialTotal += o.potential
    if (covered) f.potentialCovered += o.potential
  }
}

const UNSPECIFIED = 'Unspecified'
const clean = (s: string | null): string | null => (s && s.trim() ? s.trim() : null)
const CLASS_ORDER = (c: Classification | null): number => (c === null ? CLASSIFICATIONS.length : CLASSIFICATIONS.indexOf(c))

function groupKey(dim: CoverageDimension, o: CoverageOutlet, territories: Map<number, CoverageTerritory>): { key: string; label: string; detail: string | null } {
  switch (dim) {
    case 'territory': {
      const t = o.territoryId !== null ? territories.get(o.territoryId) : undefined
      return t ? { key: `t${t.id}`, label: `${t.code} – ${t.name}`, detail: t.ownerName } : { key: 'none', label: 'Not assigned', detail: null }
    }
    case 'governorate': {
      const g = clean(o.governorate)
      return { key: g ?? '', label: g ?? UNSPECIFIED, detail: null }
    }
    case 'district': {
      const g = clean(o.governorate)
      const d = clean(o.district)
      return { key: `${g ?? ''}\u0000${d ?? ''}`, label: d ?? UNSPECIFIED, detail: g }
    }
    case 'customerType':
      return { key: `ct${o.typeId}`, label: o.typeName, detail: null }
    case 'classification':
      return { key: o.classification ?? 'none', label: o.classification ? `Class ${o.classification}` : 'Not classified', detail: null }
  }
}

/** Rounds potential sums to one decimal (scores may have decimals). */
function tidy<T extends CoverageFigures>(f: T): T {
  f.potentialTotal = Math.round(f.potentialTotal * 10) / 10
  f.potentialCovered = Math.round(f.potentialCovered * 10) / 10
  return f
}

export function buildCoverage(outlets: CoverageOutlet[], territoryList: CoverageTerritory[], hasTerritoryPlan: boolean): CoverageResult {
  const territories = new Map(territoryList.map((t) => [t.id, t]))
  const totals = emptyFigures()
  const stages = Object.fromEntries(COVERAGE_STAGES.map((s) => [s, 0])) as Record<CoverageStage, number>
  const groups = Object.fromEntries(COVERAGE_DIMENSIONS.map((d) => [d, new Map<string, CoverageRow>()])) as Record<CoverageDimension, Map<string, CoverageRow>>
  const gaps: CoverageGap[] = []

  // Every territory of the active plan is listed, even one without outlets.
  for (const t of territoryList) groups.territory.set(`t${t.id}`, { key: `t${t.id}`, label: `${t.code} – ${t.name}`, detail: t.ownerName, ...emptyFigures() })
  // Classes are always listed, in A, B, C order.
  for (const c of CLASSIFICATIONS) groups.classification.set(c, { key: c, label: `Class ${c}`, detail: null, ...emptyFigures() })

  for (const o of outlets) {
    const stage = coverageStage(o, hasTerritoryPlan, territories)
    const assigned = hasTerritoryPlan && o.territoryId !== null && territories.has(o.territoryId)
    stages[stage]++
    add(totals, o, stage, assigned)
    for (const dim of COVERAGE_DIMENSIONS) {
      const g = groupKey(dim, o, territories)
      let row = groups[dim].get(g.key)
      if (!row) {
        row = { ...g, ...emptyFigures() }
        groups[dim].set(g.key, row)
      }
      add(row, o, stage, assigned)
    }
    if (stage !== 'covered') {
      const codes = assigned
        ? [territories.get(o.territoryId!)!.code]
        : o.containing.map((id) => territories.get(id)?.code).filter((c): c is string => Boolean(c))
      gaps.push({
        customerId: o.id,
        code: o.code,
        name: o.name,
        typeName: o.typeName,
        classification: o.classification,
        potential: o.potential,
        status: o.status,
        governorate: o.governorate,
        district: o.district,
        territoryCodes: codes,
        ownerName: assigned ? territories.get(o.territoryId!)!.ownerName : null,
        stage
      })
    }
  }

  gaps.sort(
    (a, b) =>
      (b.potential ?? -1) - (a.potential ?? -1) ||
      CLASS_ORDER(a.classification) - CLASS_ORDER(b.classification) ||
      a.code.localeCompare(b.code)
  )

  const dimensions = Object.fromEntries(
    COVERAGE_DIMENSIONS.map((dim) => {
      const rows = [...groups[dim].values()].map(tidy)
      if (dim === 'classification') {
        rows.sort((a, b) => (a.key === 'none' ? 1 : 0) - (b.key === 'none' ? 1 : 0) || a.key.localeCompare(b.key))
      } else {
        rows.sort((a, b) => b.outlets - a.outlets || a.label.localeCompare(b.label))
      }
      return [dim, rows]
    })
  ) as Record<CoverageDimension, CoverageRow[]>

  return { totals: tidy(totals), stages, dimensions, gaps }
}
