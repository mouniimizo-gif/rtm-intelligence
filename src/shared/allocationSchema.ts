/**
 * Auto Allocation settings: validation shared by the dialog (renderer) and the IPC layer (main).
 */
import { z } from 'zod'
import { ALLOCATION_BALANCE, ALLOCATION_LIMITS } from './constants'
import { DEFAULT_ROUTE_SETTINGS, routeFrequencySchema, visitMinutesSchema } from './routeSchema'
import { planNameSchema } from './territorySchema'

export const autoAllocationSchema = z
  .object({
    /** Name of the NEW draft plan that is created. */
    planName: planNameSchema,
    territoryCount: z
      .number()
      .int('Whole number only')
      .min(ALLOCATION_LIMITS.minTerritories, `At least ${ALLOCATION_LIMITS.minTerritories} territories`)
      .max(ALLOCATION_LIMITS.maxTerritories, `At most ${ALLOCATION_LIMITS.maxTerritories} territories`),
    balanceBy: z.enum(ALLOCATION_BALANCE),
    /** Allowed deviation from the average load, in percent. */
    tolerancePct: z
      .number()
      .int('Whole number only')
      .min(ALLOCATION_LIMITS.minTolerancePct, `At least ${ALLOCATION_LIMITS.minTolerancePct} %`)
      .max(ALLOCATION_LIMITS.maxTolerancePct, `At most ${ALLOCATION_LIMITS.maxTolerancePct} %`),
    /** Count prospects in the balance (active outlets always count; inactive never do). */
    includeProspects: z.boolean(),
    /** Visits per 4-week cycle by class (workload balance). */
    frequency: z.object({ A: routeFrequencySchema, B: routeFrequencySchema, C: routeFrequencySchema, none: routeFrequencySchema }).strict(),
    /** Minutes per visit by class (workload balance). */
    visitMinutes: z.object({ A: visitMinutesSchema, B: visitMinutesSchema, C: visitMinutesSchema, none: visitMinutesSchema }).strict(),
    /** Take salesman names and key-account pins over from the active plan. */
    keepFromActivePlan: z.boolean()
  })
  .strict()

export type AutoAllocationSettings = z.output<typeof autoAllocationSchema>
export type AutoAllocationInput = z.input<typeof autoAllocationSchema>

export const DEFAULT_ALLOCATION_SETTINGS: Omit<AutoAllocationSettings, 'planName' | 'territoryCount'> = {
  balanceBy: 'workload',
  tolerancePct: 5,
  includeProspects: false,
  frequency: { ...DEFAULT_ROUTE_SETTINGS.frequency },
  visitMinutes: { ...DEFAULT_ROUTE_SETTINGS.visitMinutes },
  keepFromActivePlan: true
}
