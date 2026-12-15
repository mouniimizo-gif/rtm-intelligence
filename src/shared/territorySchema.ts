/**
 * Territory validation rules, shared by the territory form (renderer) and the IPC layer (main).
 */
import { z } from 'zod'
import { TERRITORY_LIMITS } from './constants'
import { cleanMultilineText, cleanText } from './text'

const position = z
  .array(z.number().finite())
  .min(2)
  .max(3)
  .refine(([lng, lat]) => lng >= -180 && lng <= 180 && lat >= -90 && lat <= 90, 'Coordinates must be longitude/latitude (WGS84)')
  .transform(([lng, lat]) => [lng, lat])

const ring = z
  .array(position)
  .min(4, 'A territory shape needs at least 3 corners')
  .refine((r) => r[0][0] === r[r.length - 1][0] && r[0][1] === r[r.length - 1][1], 'Each shape ring must be closed')

const polygonCoords = z.array(ring).min(1).max(1000)

export const territoryGeometrySchema = z
  .discriminatedUnion('type', [
    z.object({ type: z.literal('Polygon'), coordinates: polygonCoords }).strict(),
    z.object({ type: z.literal('MultiPolygon'), coordinates: z.array(polygonCoords).min(1).max(5000) }).strict()
  ])
  .refine((g) => countPositions(g) <= TERRITORY_LIMITS.maxPositions, `The shape has too many corners (maximum ${TERRITORY_LIMITS.maxPositions.toLocaleString('en-US')})`)

function countPositions(g: { type: 'Polygon' | 'MultiPolygon'; coordinates: unknown }): number {
  const polys = (g.type === 'Polygon' ? [g.coordinates] : g.coordinates) as number[][][][]
  let n = 0
  for (const p of polys) for (const r of p) n += r.length
  return n
}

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

export const territoryCodeSchema = z
  .string()
  .transform((v) => cleanText(v).toUpperCase())
  .pipe(
    z
      .string()
      .min(1, 'Code is required')
      .max(TERRITORY_LIMITS.code, `Code must be at most ${TERRITORY_LIMITS.code} characters`)
      .regex(/^[A-Z0-9][A-Z0-9._-]*$/, 'Code may contain only letters A–Z, digits, dot, dash and underscore')
  )

export const territoryColorSchema = z.string().regex(/^#[0-9a-fA-F]{6}$/, 'Colour must be like #1a2b3c').transform((v) => v.toLowerCase())

/** Attributes a person edits on a territory (the shape is separate). */
export const territoryAttributesSchema = z
  .object({
    code: territoryCodeSchema,
    name: requiredText('Name', TERRITORY_LIMITS.name),
    ownerName: optionalText('Salesman / owner', TERRITORY_LIMITS.ownerName),
    color: territoryColorSchema,
    notes: optionalText('Notes', TERRITORY_LIMITS.notes, true)
  })
  .strict()

export type TerritoryAttributes = z.output<typeof territoryAttributesSchema>
export type TerritoryAttributesInput = z.input<typeof territoryAttributesSchema>

export const planNameSchema = requiredText('Plan name', TERRITORY_LIMITS.planName)
export const planNotesSchema = optionalText('Notes', 1000, true)
