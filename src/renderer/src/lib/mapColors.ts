import { CLASSIFICATIONS, CUSTOMER_STATUSES } from '@shared/constants'
import type { CustomerType, MapPoints } from '@shared/types'
import { STATUS_LABELS } from './labels'

export type ColorBy = 'type' | 'classification' | 'status'

export const COLOR_BY_LABELS: Record<ColorBy, string> = {
  type: 'Customer type',
  classification: 'Classification',
  status: 'Status'
}

/**
 * Categorical palette in a fixed, colour-vision-deficiency-checked order (blue, orange, aqua,
 * yellow, magenta, green, violet, red). Hues are assigned in this order and never cycled:
 * a 9th category folds into the neutral "Other" grey.
 */
export const CATEGORY_PALETTE = ['#257de0', '#f47230', '#00b894', '#f2a600', '#ee7fac', '#008a17', '#6a4ce2', '#ec4647'] as const
/** Context grey for "Other", "Not classified" and "Closed": lighter so it recedes behind the coloured categories. */
export const NEUTRAL = '#b8bec8'

export interface LegendEntry {
  key: string
  label: string
  color: string
  count: number
}

/** Category key of every point for the chosen colouring (same index as the points). */
export function categoryKeys(points: MapPoints, colorBy: ColorBy): string[] {
  switch (colorBy) {
    case 'type':
      return points.typeIds.map(String)
    case 'classification':
      return points.classifications.map((c) => c ?? 'none')
    case 'status':
      return points.statuses.slice()
  }
}

/**
 * Legend entries (in a stable order that does not depend on the filter, so a category keeps its
 * colour when others are filtered out) with counts for the current points.
 */
export function buildLegend(points: MapPoints, colorBy: ColorBy, types: CustomerType[], custom: Record<string, string> = {}): LegendEntry[] {
  const counts = new Map<string, number>()
  for (const k of categoryKeys(points, colorBy)) counts.set(k, (counts.get(k) ?? 0) + 1)

  let entries: Omit<LegendEntry, 'count'>[]
  if (colorBy === 'classification') {
    // Three classes: the first three palette slots stay distinguishable for every pair.
    entries = [
      ...CLASSIFICATIONS.map((c, i) => ({ key: c, label: `Class ${c}`, color: CATEGORY_PALETTE[i] })),
      { key: 'none', label: 'Not classified', color: NEUTRAL }
    ]
  } else if (colorBy === 'status') {
    const order = ['active', 'prospect', 'inactive'] as const
    entries = [
      ...order.map((s, i) => ({ key: s, label: STATUS_LABELS[s], color: CATEGORY_PALETTE[i] })),
      { key: 'closed', label: STATUS_LABELS.closed, color: NEUTRAL }
    ]
    // Keep any status added later visible in the legend.
    for (const s of CUSTOMER_STATUSES) if (!entries.some((e) => e.key === s)) entries.push({ key: s, label: STATUS_LABELS[s], color: NEUTRAL })
  } else {
    const sorted = [...types].sort((a, b) => a.sortOrder - b.sortOrder || a.id - b.id)
    entries = sorted.map((t, i) => ({
      key: String(t.id),
      label: t.name,
      color: i < CATEGORY_PALETTE.length ? CATEGORY_PALETTE[i] : NEUTRAL
    }))
    // Types created by an import after the type list was loaded.
    for (const k of counts.keys()) if (!entries.some((e) => e.key === k)) entries.push({ key: k, label: `Type #${k}`, color: NEUTRAL })
  }
  return entries.map((e) => ({ ...e, color: custom[colorKey(colorBy, e.key)] ?? e.color, count: counts.get(e.key) ?? 0 }))
}

/** Settings key of a colour a person chose for a legend entry (AppSettings.categoryColors). */
export function colorKey(colorBy: ColorBy, key: string): string {
  return `${colorBy}:${key}`
}
