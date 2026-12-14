/**
 * Customer validation rules. One definition used by the add/edit form (renderer),
 * the IPC layer (main) and the Excel import, so the rules can never drift apart.
 */
import { z } from 'zod'
import { CLASSIFICATIONS, CUSTOMER_STATUSES, EGYPT_BOUNDS } from './constants'
import { cleanMultilineText, cleanText, toLatinDigits } from './text'

export const CUSTOMER_LIMITS = {
  customerCode: 50,
  name: 200,
  address: 500,
  governorate: 100,
  district: 100,
  phone: 40,
  notes: 2000
} as const

const requiredText = (label: string, max: number) =>
  z
    .string()
    .transform(cleanText)
    .pipe(z.string().min(1, `${label} is required`).max(max, `${label} must be at most ${max} characters`))

const optionalText = (label: string, max: number, multiline = false) =>
  z
    .string()
    .nullable()
    .optional()
    .transform((v) => {
      if (v === null || v === undefined) return null
      const cleaned = multiline ? cleanMultilineText(v) : cleanText(v)
      return cleaned === '' ? null : cleaned
    })
    .pipe(z.string().max(max, `${label} must be at most ${max} characters`).nullable())

export const customerInputSchema = z
  .object({
    customerCode: z
      .string()
      .transform((v) => cleanText(toLatinDigits(v)))
      .pipe(
        z
          .string()
          .min(1, 'Customer code is required')
          .max(CUSTOMER_LIMITS.customerCode, `Customer code must be at most ${CUSTOMER_LIMITS.customerCode} characters`)
      ),
    name: requiredText('Customer name', CUSTOMER_LIMITS.name),
    customerTypeId: z.number({ error: 'Customer type is required' }).int().positive('Customer type is required'),
    classification: z.enum(CLASSIFICATIONS, { error: 'Classification must be A, B or C' }).nullable(),
    potentialScore: z
      .number({ error: 'Potential score must be a number' })
      .min(0, 'Potential score must be between 0 and 100')
      .max(100, 'Potential score must be between 0 and 100')
      .nullable(),
    status: z.enum(CUSTOMER_STATUSES, { error: `Status must be one of: ${CUSTOMER_STATUSES.join(', ')}` }),
    address: optionalText('Address', CUSTOMER_LIMITS.address, true),
    governorate: optionalText('Governorate', CUSTOMER_LIMITS.governorate),
    district: optionalText('District', CUSTOMER_LIMITS.district),
    latitude: z
      .number({ error: 'Latitude must be a number' })
      .min(-90, 'Latitude must be between -90 and 90')
      .max(90, 'Latitude must be between -90 and 90')
      .nullable(),
    longitude: z
      .number({ error: 'Longitude must be a number' })
      .min(-180, 'Longitude must be between -180 and 180')
      .max(180, 'Longitude must be between -180 and 180')
      .nullable(),
    phone: optionalText('Phone', CUSTOMER_LIMITS.phone),
    notes: optionalText('Notes', CUSTOMER_LIMITS.notes, true)
  })
  .strict()
  .superRefine((c, ctx) => {
    if ((c.latitude === null) !== (c.longitude === null)) {
      ctx.addIssue({
        code: 'custom',
        path: [c.latitude === null ? 'latitude' : 'longitude'],
        message: 'Enter both latitude and longitude, or leave both empty'
      })
    } else if (c.latitude === 0 && c.longitude === 0) {
      ctx.addIssue({ code: 'custom', path: ['latitude'], message: 'Coordinates 0, 0 are not a real location' })
    }
  })

/** What the UI / import sends (before cleaning). */
export type CustomerInput = z.input<typeof customerInputSchema>
/** Cleaned, validated values that are written to the database. */
export type CustomerValues = z.output<typeof customerInputSchema>

export const customerUpdateSchema = z.object({ id: z.number().int().positive(), values: customerInputSchema }).strict()

/** Non-blocking warnings about a customer's coordinates (shown in the form and the import preview). */
export function coordinateWarnings(lat: number | null, lng: number | null): string[] {
  if (lat === null || lng === null) return []
  const b = EGYPT_BOUNDS
  const inEgypt = (la: number, lo: number) => la >= b.minLat && la <= b.maxLat && lo >= b.minLng && lo <= b.maxLng
  if (inEgypt(lat, lng)) return []
  if (inEgypt(lng, lat)) return ['Latitude and longitude look swapped (the swapped point is in Egypt)']
  return ['Location is outside Egypt']
}

/**
 * Parses a number typed by a person or found in Excel: accepts Arabic digits,
 * a comma as decimal separator ("30,0512") and a trailing % for scores.
 * Returns undefined for blank input and NaN for something that is not a number.
 */
export function parseLooseNumber(value: unknown, allowPercent = false): number | undefined {
  if (value === null || value === undefined) return undefined
  if (typeof value === 'number') return Number.isFinite(value) ? value : Number.NaN
  if (typeof value !== 'string') return Number.NaN
  let s = cleanText(toLatinDigits(value)).replace(/\s/g, '')
  if (s === '') return undefined
  if (allowPercent && s.endsWith('%')) s = s.slice(0, -1)
  if (/^[+-]?\d+,\d+$/.test(s)) s = s.replace(',', '.')
  if (!/^[+-]?(\d+\.?\d*|\.\d+)$/.test(s)) return Number.NaN
  return Number(s)
}

/** Splits "30.0444, 31.2357" (as copied from Google Maps) into latitude and longitude. */
export function parseCoordinatePair(value: unknown): { lat: number; lng: number } | null | undefined {
  if (value === null || value === undefined) return undefined
  const s = cleanText(toLatinDigits(String(value)))
  if (s === '') return undefined
  const m = /^\(?\s*([+-]?\d+(?:\.\d+)?)\s*[,;\s]\s*([+-]?\d+(?:\.\d+)?)\s*\)?$/.exec(s)
  if (!m) return null
  return { lat: Number(m[1]), lng: Number(m[2]) }
}
