/** Pure helpers for the Coverage Analytics page (sorting, filtering), unit-tested. */
import { normalizeForSearch } from '@shared/text'
import type { CoverageStage } from '@shared/constants'
import { share } from '@shared/coverage'
import type { CoverageGap, CoverageRow } from '@shared/types'

export type CoverageSortKey = 'label' | 'outlets' | 'assigned' | 'covered' | 'gap'

export const potentialGap = (r: CoverageRow): number => Math.round((r.potentialTotal - r.potentialCovered) * 10) / 10
export const uncovered = (r: CoverageRow): number => r.outlets - r.covered

/** Rows sorted by the chosen column. "gap" = uncovered potential, then uncovered outlets. */
export function sortCoverageRows(rows: CoverageRow[], key: CoverageSortKey, dir: 'asc' | 'desc'): CoverageRow[] {
  const sign = dir === 'asc' ? 1 : -1
  const pct = (part: number, whole: number) => share(part, whole) ?? -1
  const value = (r: CoverageRow): number[] => {
    switch (key) {
      case 'outlets':
        return [r.outlets]
      case 'assigned':
        return [pct(r.assigned, r.outlets), r.outlets]
      case 'covered':
        return [pct(r.covered, r.outlets), r.outlets]
      case 'gap':
        return [potentialGap(r), uncovered(r)]
      default:
        return []
    }
  }
  return [...rows].sort((a, b) => {
    if (key === 'label') return sign * a.label.localeCompare(b.label)
    const va = value(a), vb = value(b)
    for (let i = 0; i < va.length; i++) if (va[i] !== vb[i]) return sign * (va[i] - vb[i])
    return a.label.localeCompare(b.label)
  })
}

/** Gaps matching a reason (or all) and a search on code / name (Arabic letter variants folded). */
export function filterGaps(gaps: CoverageGap[], stage: CoverageStage | 'all', search: string): CoverageGap[] {
  const q = normalizeForSearch(search.trim())
  return gaps.filter(
    (g) => (stage === 'all' || g.stage === stage) && (!q || normalizeForSearch(`${g.code} ${g.name}`).includes(q))
  )
}
