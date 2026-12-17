/**
 * Journey plan (route plan) settings: validation shared by the settings form (renderer)
 * and the IPC layer (main), so the two can never disagree.
 */
import { z } from 'zod'
import { ROUTE_FREQUENCIES, ROUTE_LIMITS, WEEKDAYS } from './constants'
import { cleanMultilineText, cleanText } from './text'

/** Visits per 4-week cycle (one of ROUTE_FREQUENCIES). Also used by Auto Allocation. */
export const routeFrequencySchema = z
  .number()
  .int()
  .refine((n) => (ROUTE_FREQUENCIES as readonly number[]).includes(n), 'Choose a frequency from the list')

/** Minutes per visit. Also used by Auto Allocation. */
export const visitMinutesSchema = z
  .number()
  .int('Whole minutes only')
  .min(1, 'At least 1 minute')
  .max(ROUTE_LIMITS.maxVisitMinutes, `At most ${ROUTE_LIMITS.maxVisitMinutes} minutes`)

/** Position of a weekday in the working week (Saturday first). */
export function weekOrder(day: number): number {
  return WEEKDAYS.findIndex((w) => w.day === day)
}

export const routeStartSchema = z
  .object({
    lat: z.number().finite().min(-90).max(90),
    lng: z.number().finite().min(-180).max(180),
    label: z
      .string()
      .transform(cleanText)
      .pipe(z.string().max(ROUTE_LIMITS.startLabel, `Label must be at most ${ROUTE_LIMITS.startLabel} characters`))
      .optional()
      .default('')
  })
  .strict()

export const routeSettingsSchema = z
  .object({
    /** Working days as JavaScript day numbers (0 = Sunday … 6 = Saturday), kept in week order (Saturday first). */
    workingDays: z
      .array(z.number().int().min(0).max(6))
      .min(1, 'Choose at least one working day')
      .max(7)
      .refine((d) => new Set(d).size === d.length, 'Each working day only once')
      .transform((d) => [...d].sort((a, b) => weekOrder(a) - weekOrder(b))),
    /** Visits per 4-week cycle, by customer class. */
    frequency: z.object({ A: routeFrequencySchema, B: routeFrequencySchema, C: routeFrequencySchema, none: routeFrequencySchema }).strict(),
    /** Minutes spent at the outlet per visit (travel not included), by class. */
    visitMinutes: z.object({ A: visitMinutesSchema, B: visitMinutesSchema, C: visitMinutesSchema, none: visitMinutesSchema }).strict(),
    maxVisitsPerDay: z
      .number()
      .int('Whole number only')
      .min(1, 'At least 1 visit')
      .max(ROUTE_LIMITS.maxVisitsPerDay, `At most ${ROUTE_LIMITS.maxVisitsPerDay} visits`),
    /** Time available for visits per day, in minutes (travel not included). */
    dayMinutes: z
      .number()
      .int('Whole minutes only')
      .min(ROUTE_LIMITS.minDayMinutes, `At least ${ROUTE_LIMITS.minDayMinutes} minutes`)
      .max(ROUTE_LIMITS.maxDayMinutes, `At most ${ROUTE_LIMITS.maxDayMinutes} minutes`),
    /** Also plan visits to prospects (active customers are always planned). */
    includeProspects: z.boolean(),
    /** Where the salesman starts the day (home or depot). Optional. */
    start: routeStartSchema.nullable(),
    /** Count the way back to the start point in the day's distance. */
    returnToStart: z.boolean(),
    /**
     * Keep the outlets of each outlet cluster on the same weekday (one block). A cluster too big
     * for one day is split across consecutive days. Missing in plans saved before v0.10 = false.
     */
    keepClustersTogether: z.boolean().optional().default(false)
  })
  .strict()
  .superRefine((s, ctx) => {
    const most = Math.max(s.frequency.A, s.frequency.B, s.frequency.C, s.frequency.none)
    const daysNeeded = most / 4
    if (daysNeeded > 1 && s.workingDays.length < daysNeeded) {
      ctx.addIssue({
        code: 'custom',
        path: ['workingDays'],
        message: `A frequency of ${daysNeeded} visits a week needs at least ${daysNeeded} working days`
      })
    }
  })

export type RouteSettings = z.output<typeof routeSettingsSchema>
export type RouteSettingsInput = z.input<typeof routeSettingsSchema>

/** Defaults for a new journey plan (typical FMCG retail coverage; adjust per channel). */
export const DEFAULT_ROUTE_SETTINGS: RouteSettings = {
  workingDays: [6, 0, 1, 2, 3, 4], // Saturday – Thursday
  frequency: { A: 4, B: 2, C: 1, none: 1 },
  visitMinutes: { A: 30, B: 20, C: 15, none: 15 },
  maxVisitsPerDay: 25,
  dayMinutes: 420,
  includeProspects: false,
  start: null,
  returnToStart: false,
  keepClustersTogether: false
}

export const routeNotesSchema = z
  .string()
  .nullable()
  .optional()
  .transform((v) => {
    if (v === null || v === undefined) return null
    const cleaned = cleanMultilineText(v)
    return cleaned === '' ? null : cleaned
  })
  .pipe(z.string().max(ROUTE_LIMITS.notes, `Notes must be at most ${ROUTE_LIMITS.notes} characters`).nullable())

export type ClassKey = 'A' | 'B' | 'C' | 'none'

/** The settings key for a customer's classification (unclassified → none). */
export function classKey(classification: string | null): ClassKey {
  return classification === 'A' || classification === 'B' || classification === 'C' ? classification : 'none'
}
