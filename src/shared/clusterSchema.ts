/**
 * Outlet clusters: validation shared by the screens (renderer) and the IPC layer (main).
 */
import { z } from 'zod'
import { CLUSTER_LIMITS } from './constants'
import { cleanMultilineText, cleanText } from './text'

const id = z.number().int().positive()

/** Outlets per cluster for the automatic split. Any whole number in the allowed range. */
export const clusterSizeSchema = z
  .number({ error: 'Enter a number' })
  .int('Whole number only')
  .min(CLUSTER_LIMITS.minSize, `At least ${CLUSTER_LIMITS.minSize} outlets`)
  .max(CLUSTER_LIMITS.maxSize, `At most ${CLUSTER_LIMITS.maxSize} outlets`)

export const clusterNameSchema = z
  .string()
  .nullable()
  .optional()
  .transform((v) => {
    if (v === null || v === undefined) return null
    const cleaned = cleanText(v)
    return cleaned === '' ? null : cleaned
  })
  .pipe(z.string().max(CLUSTER_LIMITS.name, `Name must be at most ${CLUSTER_LIMITS.name} characters`).nullable())

export const clusterNotesSchema = z
  .string()
  .nullable()
  .optional()
  .transform((v) => {
    if (v === null || v === undefined) return null
    const cleaned = cleanMultilineText(v)
    return cleaned === '' ? null : cleaned
  })
  .pipe(z.string().max(CLUSTER_LIMITS.notes, `Notes must be at most ${CLUSTER_LIMITS.notes} characters`).nullable())

const customerIds = z
  .array(id)
  .min(1, 'Select at least one outlet')
  .max(CLUSTER_LIMITS.maxSelection, `At most ${CLUSTER_LIMITS.maxSelection} outlets at once`)
  .transform((ids) => [...new Set(ids)])

export const CLUSTER_SPLIT_MODES = ['unclustered', 'redo'] as const
export type ClusterSplitMode = (typeof CLUSTER_SPLIT_MODES)[number]

export const clusterAutoSchema = z
  .object({
    territoryId: id,
    /** Outlets per cluster (the most; clusters are made as even as possible). */
    targetSize: clusterSizeSchema,
    /**
     * unclustered = only outlets that are not in a cluster yet (nothing existing changes);
     * redo = remove the clusters that are not locked and split everything outside locked clusters again.
     */
    mode: z.enum(CLUSTER_SPLIT_MODES),
    /** Also put prospects into clusters (active outlets always are). */
    includeProspects: z.boolean()
  })
  .strict()

export const clusterCreateSchema = z
  .object({ territoryId: id, customerIds, name: clusterNameSchema })
  .strict()

export const clusterMoveSchema = z.object({ clusterId: id, customerIds }).strict()

export const clusterRemoveMembersSchema = z.object({ territoryId: id, customerIds }).strict()

/** A colour picked by a person (#rrggbb), or null for the automatic colour. */
export const hexColorSchema = z.string().regex(/^#[0-9a-fA-F]{6}$/, 'Choose a colour').transform((c) => c.toLowerCase())

export const clusterUpdateSchema = z
  .object({
    id,
    name: clusterNameSchema.optional(),
    color: hexColorSchema.nullable().optional(),
    locked: z.boolean().optional(),
    notes: clusterNotesSchema.optional()
  })
  .strict()

export type ClusterAutoInput = z.output<typeof clusterAutoSchema>
