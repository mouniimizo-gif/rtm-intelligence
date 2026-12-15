import { describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import type { CoverageFigures, CoverageGap, CoverageReport, CoverageRow } from '../../src/shared/types'
import { CoveragePage } from '../../src/renderer/src/pages/CoveragePage'
import { filterGaps, sortCoverageRows } from '../../src/renderer/src/lib/coverageLogic'
import { installMockApi } from './mockApi'

const fig = (over: Partial<CoverageFigures> = {}): CoverageFigures => ({
  outlets: 0, withCoordinates: 0, assigned: 0, covered: 0, visitsPerCycle: 0, classA: 0, classACovered: 0, potentialTotal: 0, potentialCovered: 0, unscored: 0, ...over
})
const row = (key: string, label: string, over: Partial<CoverageFigures> = {}, detail: string | null = null): CoverageRow => ({ key, label, detail, ...fig(over) })
const gap = (id: number, over: Partial<CoverageGap> = {}): CoverageGap => ({
  customerId: id, code: `C${id}`, name: `Outlet ${id}`, typeName: 'Kiosk', classification: 'A', potential: 100 - id, status: 'active',
  governorate: 'Cairo', district: null, territoryCodes: ['T02'], ownerName: null, stage: 'no_journey_plan', ...over
})

const REPORT = (over: Partial<CoverageReport> = {}): CoverageReport => ({
  generatedAt: '2026-12-15T10:00:00Z',
  includeProspects: false,
  territoryPlan: { id: 1, name: 'Cairo 2027', version: 1 },
  territoryCount: 2,
  territoriesWithJourneyPlan: 1,
  totals: fig({ outlets: 10, withCoordinates: 9, assigned: 8, covered: 6, visitsPerCycle: 18, classA: 4, classACovered: 3, potentialTotal: 500, potentialCovered: 400, unscored: 1 }),
  stages: { no_coordinates: 1, no_territory_plan: 0, outside: 1, overlap: 0, pending_assignment: 0, no_journey_plan: 2, not_in_journey_plan: 0, covered: 6 },
  dimensions: {
    territory: [
      row('t1', 'T01 – جنوب الجيزة', { outlets: 6, assigned: 6, covered: 6, potentialTotal: 300, potentialCovered: 300 }, 'Ahmed'),
      row('t2', 'T02 – North', { outlets: 2, assigned: 2, covered: 0, potentialTotal: 100 }),
      row('none', 'Not assigned', { outlets: 2, potentialTotal: 100 })
    ],
    governorate: [row('Cairo', 'Cairo', { outlets: 10 })],
    district: [row('x', 'Unspecified', { outlets: 10 }, 'Cairo')],
    customerType: [row('ct1', 'Kiosk', { outlets: 10 })],
    classification: [row('A', 'Class A', { outlets: 4 }), row('B', 'Class B'), row('C', 'Class C'), row('none', 'Not classified')]
  },
  gaps: [gap(1), gap(2), gap(3, { stage: 'outside', territoryCodes: [], name: 'مكتبة الأمل' }), gap(4, { stage: 'no_coordinates', territoryCodes: [] })],
  gapsTruncated: false,
  ...over
})

function setup(report: CoverageReport = REPORT()) {
  const api = installMockApi()
  api.coverage.get = vi.fn(async (req) => ({ ok: true as const, data: { ...report, includeProspects: req.includeProspects } }))
  api.coverage.exportToExcel = vi.fn(async () => ({ ok: true as const, data: { cancelled: false as const, filePath: 'C:\\out\\cov.xlsx', rowCount: 4 } }))
  render(<MemoryRouter><CoveragePage /></MemoryRouter>)
  return api
}

describe('coverage logic', () => {
  const rows = REPORT().dimensions.territory
  it('sorts by potential gap, then uncovered outlets', () => {
    expect(sortCoverageRows(rows, 'gap', 'desc').map((r) => r.key)).toEqual(['none', 't2', 't1'])
    expect(sortCoverageRows(rows, 'covered', 'asc').map((r) => r.key)).toEqual(['none', 't2', 't1'])
    expect(sortCoverageRows(rows, 'label', 'asc')[0].key).toBe('none')
  })
  it('filters gaps by reason and by search with Arabic letter variants folded', () => {
    const gaps = REPORT().gaps
    expect(filterGaps(gaps, 'no_journey_plan', '')).toHaveLength(2)
    expect(filterGaps(gaps, 'all', 'مكتبه الامل').map((g) => g.customerId)).toEqual([3])
    expect(filterGaps(gaps, 'all', 'c4').map((g) => g.customerId)).toEqual([4])
  })
})

describe('Coverage Analytics page', () => {
  it('shows the KPIs, the reasons and the breakdown', async () => {
    const api = setup()
    expect(await screen.findByText('Covered by journey plans')).toBeInTheDocument()
    expect(api.coverage.get).toHaveBeenCalledWith({ includeProspects: false })
    expect(screen.getByText('60.0%')).toBeInTheDocument() // 6 of 10 covered
    expect(screen.getAllByText('80.0%')).toHaveLength(2) // assigned and potential covered
    expect(screen.getByText(/4 of 10 outlets are not covered/)).toBeInTheDocument()
    const table = screen.getByRole('region', { name: 'Coverage breakdown' })
    const firstRow = within(table).getAllByRole('row')[1]
    expect(firstRow).toHaveTextContent('Not assigned') // highest potential gap first
    expect(within(table).getByText('Ahmed')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'District' }))
    expect(within(table).getByRole('columnheader', { name: 'Governorate' })).toBeInTheDocument()
  })

  it('lists uncovered outlets and filters them by reason', async () => {
    setup()
    const gaps = await screen.findByRole('region', { name: 'Uncovered outlets' })
    expect(within(gaps).getAllByRole('row')).toHaveLength(1 + 4)
    fireEvent.click(screen.getByRole('button', { name: 'Outside all territories: 1 outlets' }))
    expect(within(gaps).getAllByRole('row')).toHaveLength(1 + 1)
    expect(within(gaps).getByText('مكتبة الأمل')).toBeInTheDocument()
    fireEvent.change(screen.getByLabelText('Reason'), { target: { value: 'all' } })
    fireEvent.change(screen.getByLabelText('Search uncovered outlets'), { target: { value: 'C2' } })
    expect(within(gaps).getAllByRole('row')).toHaveLength(1 + 1)
  })

  it('reloads with prospects and exports to Excel', async () => {
    const api = setup()
    await screen.findByText('Covered by journey plans')
    fireEvent.click(screen.getByLabelText('Include prospects'))
    await waitFor(() => expect(api.coverage.get).toHaveBeenLastCalledWith({ includeProspects: true }))
    fireEvent.click(screen.getByRole('button', { name: /Export to Excel/ }))
    expect(await screen.findByText(/Saved the coverage report with 4 gap rows/)).toBeInTheDocument()
    expect(api.coverage.exportToExcel).toHaveBeenCalledWith({ includeProspects: true })
    fireEvent.click(screen.getByLabelText('Include prospects')) // reset the remembered choice
  })

  it('explains an empty scope and a missing territory plan', async () => {
    setup(REPORT({ totals: fig(), gaps: [] }))
    expect(await screen.findByText('No outlets in scope')).toBeInTheDocument()
  })

  it('warns when there is no active territory plan', async () => {
    setup(REPORT({ territoryPlan: null }))
    expect(await screen.findByText(/There is no active territory plan/)).toBeInTheDocument()
  })
})
