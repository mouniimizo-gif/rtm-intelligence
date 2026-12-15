/**
 * Coverage Analytics: reads customers, the active territory plan, its assignments and the
 * active journey plans, and hands them to the pure coverage engine. Read-only: nothing is
 * written to the database.
 */
import type Database from 'better-sqlite3'
import { COVERAGE_LIMITS, type Classification, type CustomerStatus } from '@shared/constants'
import type { CoverageReport } from '@shared/types'
import { buildCoverage, type CoverageOutlet, type CoverageResult, type CoverageTerritory } from '../../services/coverage/engine'
import { placePoints } from '../../services/territories/assign'
import { listTerritories } from './territories'

interface OutletRow {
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
  lat: number | null
  lng: number | null
}

export interface CoverageData {
  generatedAt: string
  includeProspects: boolean
  territoryPlan: { id: number; name: string; version: number } | null
  territories: CoverageTerritory[]
  result: CoverageResult
}

/** Computes coverage for all outlets in scope (status active, plus prospects when asked). */
export function computeCoverage(db: Database.Database, includeProspects: boolean): CoverageData {
  const statuses = includeProspects ? `('active', 'prospect')` : `('active')`
  const rows = db
    .prepare(
      `SELECT c.id, c.customer_code AS code, c.name, c.customer_type_id AS typeId, ct.name AS typeName, c.classification,
              c.potential_score AS potential, c.status, c.governorate, c.district, c.latitude AS lat, c.longitude AS lng
       FROM customers c JOIN customer_types ct ON ct.id = c.customer_type_id
       WHERE c.status IN ${statuses}
       ORDER BY c.id`
    )
    .all() as OutletRow[]

  const territoryPlan =
    (db.prepare(`SELECT id, name, version FROM territory_plans WHERE status = 'active'`).get() as CoverageData['territoryPlan'] | undefined) ?? null

  let territories: CoverageTerritory[] = []
  const assignedTo = new Map<number, number>()
  const visits = new Map<string, number>()
  const containing = new Map<number, number[]>()

  if (territoryPlan) {
    const shapes = listTerritories(db, territoryPlan.id)
    const withJourney = new Set(
      (
        db
          .prepare(
            `SELECT r.territory_id FROM route_plans r JOIN territories t ON t.id = r.territory_id
             WHERE r.status = 'active' AND t.plan_id = ?`
          )
          .all(territoryPlan.id) as { territory_id: number }[]
      ).map((r) => r.territory_id)
    )
    territories = shapes.map((t) => ({ id: t.id, code: t.code, name: t.name, ownerName: t.ownerName, hasJourneyPlan: withJourney.has(t.id) }))

    for (const a of db
      .prepare('SELECT customer_id, territory_id FROM customer_territory_assignments WHERE plan_id = ? AND unassigned_at IS NULL')
      .all(territoryPlan.id) as { customer_id: number; territory_id: number }[]) {
      assignedTo.set(a.customer_id, a.territory_id)
    }

    for (const v of db
      .prepare(
        `SELECT r.territory_id, v.customer_id, COUNT(*) AS n
         FROM route_plan_visits v JOIN route_plans r ON r.id = v.route_plan_id
         JOIN territories t ON t.id = r.territory_id
         WHERE r.status = 'active' AND t.plan_id = ?
         GROUP BY r.territory_id, v.customer_id`
      )
      .all(territoryPlan.id) as { territory_id: number; customer_id: number; n: number }[]) {
      visits.set(`${v.territory_id}:${v.customer_id}`, v.n)
    }

    // Why is an outlet with coordinates not assigned? Check the shapes (Turf point-in-polygon).
    const unassigned = rows
      .filter((r) => r.lat !== null && r.lng !== null && !assignedTo.has(r.id))
      .map((r) => ({ id: r.id, lat: r.lat as number, lng: r.lng as number }))
    if (unassigned.length > 0) {
      const placement = placePoints(shapes.map((t) => ({ id: t.id, geometry: t.geometry })), unassigned)
      for (const [id, p] of placement) containing.set(id, p.containing)
    }
  }

  const outlets: CoverageOutlet[] = rows.map((r) => {
    const territoryId = assignedTo.get(r.id) ?? null
    return {
      id: r.id,
      code: r.code,
      name: r.name,
      typeId: r.typeId,
      typeName: r.typeName,
      classification: r.classification,
      potential: r.potential,
      status: r.status,
      governorate: r.governorate,
      district: r.district,
      hasCoordinates: r.lat !== null && r.lng !== null,
      territoryId,
      containing: containing.get(r.id) ?? [],
      visits: territoryId !== null ? (visits.get(`${territoryId}:${r.id}`) ?? 0) : 0
    }
  })

  return {
    generatedAt: new Date().toISOString(),
    includeProspects,
    territoryPlan,
    territories,
    result: buildCoverage(outlets, territories, territoryPlan !== null)
  }
}

/** The report for the screen: the gap list is capped (the Excel export has every row). */
export function getCoverageReport(db: Database.Database, includeProspects: boolean): CoverageReport {
  const data = computeCoverage(db, includeProspects)
  return toReport(data)
}

export function toReport(data: CoverageData): CoverageReport {
  const { result } = data
  return {
    generatedAt: data.generatedAt,
    includeProspects: data.includeProspects,
    territoryPlan: data.territoryPlan,
    territoryCount: data.territories.length,
    territoriesWithJourneyPlan: data.territories.filter((t) => t.hasJourneyPlan).length,
    totals: result.totals,
    stages: result.stages,
    dimensions: result.dimensions,
    gaps: result.gaps.slice(0, COVERAGE_LIMITS.maxGaps),
    gapsTruncated: result.gaps.length > COVERAGE_LIMITS.maxGaps
  }
}
