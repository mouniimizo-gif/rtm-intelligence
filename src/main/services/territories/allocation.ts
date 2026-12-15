/**
 * Hook for the future "Automatic Territory Allocation" module.
 *
 * An allocator proposes territories; it never changes the active plan. Its suggestion is
 * saved as a NEW DRAFT plan (source = 'auto') that people review, edit with the normal
 * territory tools and activate like any other draft. That keeps one review path and the
 * same history rules for hand-drawn and generated plans.
 */
import type Database from 'better-sqlite3'
import { TERRITORY_COLORS } from '@shared/constants'
import type { TerritoryGeometry, TerritoryPlanSummary } from '@shared/types'
import { createPlan, createTerritory, getPlan } from '../../db/repositories/territories'

export interface AllocationCustomer {
  id: number
  lat: number
  lng: number
  classification: 'A' | 'B' | 'C' | null
  potentialScore: number | null
}

export interface AllocationRequest {
  customers: AllocationCustomer[]
  territoryCount: number
  /** What to balance: number of outlets, total potential, or estimated visit workload. */
  balanceBy: 'outlets' | 'potential' | 'workload'
}

export interface SuggestedTerritory {
  code: string
  name: string
  geometry: TerritoryGeometry
}

export interface AllocationSuggestion {
  planName: string
  notes: string
  territories: SuggestedTerritory[]
}

/** Implemented by the Auto Allocation module (not part of this release). */
export interface TerritoryAllocator {
  readonly id: string
  readonly label: string
  suggest(request: AllocationRequest): Promise<AllocationSuggestion>
}

/** Stores a suggestion as a new draft plan marked source = 'auto'. */
export function saveSuggestionAsDraft(db: Database.Database, suggestion: AllocationSuggestion): TerritoryPlanSummary {
  return db.transaction(() => {
    const plan = createPlan(db, { name: suggestion.planName, notes: suggestion.notes })
    db.prepare(`UPDATE territory_plans SET source = 'auto' WHERE id = ?`).run(plan.id)
    suggestion.territories.forEach((t, i) =>
      createTerritory(db, {
        planId: plan.id,
        code: t.code,
        name: t.name,
        ownerName: null,
        color: TERRITORY_COLORS[i % TERRITORY_COLORS.length],
        notes: null,
        geometry: t.geometry
      })
    )
    return getPlan(db, plan.id)
  })()
}
