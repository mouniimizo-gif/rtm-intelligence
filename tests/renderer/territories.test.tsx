import { describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import type { TerritoryMapProps } from '../../src/renderer/src/components/territories/TerritoryMap'
import type { MapPointsResult, PlanAnalysis, Territory, TerritoryPlanSummary } from '../../src/shared/types'
import { buildPlanPoints, mergeAreas, OVERLAP_COLOR, suggestCode, suggestColor } from '../../src/renderer/src/lib/territoryLogic'
import { NEUTRAL } from '../../src/renderer/src/lib/mapColors'
import { installMockApi } from './mockApi'

// Leaflet / Geoman need a real browser; drawing is covered by the end-to-end test.
const mapProps: { current: TerritoryMapProps | null } = { current: null }
vi.mock('../../src/renderer/src/components/territories/TerritoryMap', () => ({
  TerritoryMap: (props: TerritoryMapProps) => {
    mapProps.current = props
    return (
      <div data-testid="map">
        <span>mode: {props.mode}</span>
        <span>points: {props.points?.lat.length ?? 0}</span>
        <button type="button" onClick={() => props.onPointClick(0)}>click first point</button>
        <button type="button" onClick={() => props.onShapeDrawn({ type: 'Polygon', coordinates: [[[31, 30], [31.2, 30], [31.2, 30.2], [31, 30]]] })}>draw shape</button>
      </div>
    )
  }
}))

const { TerritoriesPage } = await import('../../src/renderer/src/pages/TerritoriesPage')

const square = { type: 'Polygon' as const, coordinates: [[[31, 30], [31.1, 30], [31.1, 30.1], [31, 30.1], [31, 30]]] }
const plan = (over: Partial<TerritoryPlanSummary> = {}): TerritoryPlanSummary => ({
  id: 1, name: 'Cairo 2027', version: 1, status: 'draft', source: 'manual', basedOnPlanId: null, notes: null,
  createdAt: '2026-12-14T10:00:00Z', activatedAt: null, archivedAt: null, territoryCount: 2, ...over
})
const territory = (id: number, code: string, color: string): Territory => ({
  id, planId: 1, code, name: `منطقة ${code}`, ownerName: id === 1 ? 'Ahmed' : null, color, notes: null, geometry: square, copiedFromId: null, createdAt: '', updatedAt: ''
})
const TERRITORIES = [territory(1, 'T01', '#257de0'), territory(2, 'T02', '#f47230')]
const ANALYSIS: PlanAnalysis = {
  planId: 1, status: 'draft',
  assignment: { customerIds: [7, 8, 9], territoryIds: [1, null, null], states: ['inside', 'overlap', 'outside'] },
  territories: [
    { territoryId: 1, customers: 1, activeCustomers: 1, classA: 1, classB: 0, classC: 0, potentialSum: 80 },
    { territoryId: 2, customers: 0, activeCustomers: 0, classA: 0, classB: 0, classC: 0, potentialSum: 0 }
  ],
  assigned: 1, unassigned: 2, inOverlap: 1, manualPins: 0, withoutCoordinates: 4, pendingChanges: 0,
  overlaps: [{ territoryAId: 1, territoryBId: 2, areaKm2: 1.5 }]
}
const POINTS: MapPointsResult = {
  points: { ids: [7, 8, 9], codes: ['C7', 'C8', 'C9'], names: ['سوبر ماركت', 'Cafe', 'Kiosk'], lat: [30.05, 30.06, 31], lng: [31.05, 31.06, 32], typeIds: [1, 1, 1], classifications: ['A', null, null], statuses: ['active', 'active', 'active'] },
  totalMatching: 3, withoutCoordinates: 0, outOfBounds: 0, truncated: false
}

function setup(p: TerritoryPlanSummary = plan(), analysis: PlanAnalysis = ANALYSIS) {
  const api = installMockApi()
  api.settings.get = vi.fn(async () => ({ ok: true as const, data: { tileProvider: { name: 'x', url: 'https://t/{z}/{x}/{y}.png', attribution: 'x', maxZoom: 19 }, routingServiceUrl: null, basemapEnabled: false, autoBackupDaily: true, categoryColors: {} } }))
  api.map.points = vi.fn(async () => ({ ok: true as const, data: POINTS }))
  api.plans.list = vi.fn(async () => ({ ok: true as const, data: [p] }))
  api.plans.get = vi.fn(async () => ({ ok: true as const, data: { plan: p, territories: TERRITORIES } }))
  api.plans.analyze = vi.fn(async () => ({ ok: true as const, data: { ...analysis, status: p.status } }))
  return api
}

const renderPage = () => render(<MemoryRouter><TerritoriesPage /></MemoryRouter>)

describe('TerritoriesPage', () => {
  it('offers to create the first plan when there is none', async () => {
    const api = installMockApi()
    api.settings.get = vi.fn(async () => ({ ok: false as const, error: { code: 'INTERNAL_ERROR' as const, message: 'x' } }))
    api.plans.create = vi.fn(async () => ({ ok: true as const, data: plan() }))
    api.plans.get = vi.fn(async () => ({ ok: true as const, data: { plan: plan(), territories: [] } }))
    api.plans.analyze = vi.fn(async () => ({ ok: true as const, data: ANALYSIS }))
    renderPage()
    fireEvent.click(await screen.findByRole('button', { name: /Create the first plan/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Create draft' }))
    expect(await screen.findByText('Enter a plan name.')).toBeInTheDocument()
    fireEvent.change(screen.getByLabelText(/Plan name/), { target: { value: 'Cairo 2027' } })
    fireEvent.click(screen.getByRole('button', { name: 'Create draft' }))
    await waitFor(() => expect(api.plans.create).toHaveBeenCalledWith({ name: 'Cairo 2027', notes: '' }))
    await waitFor(() => expect(api.plans.get).toHaveBeenCalledWith(1))
  })

  it('shows a draft with its territories, counts, overlaps and coloured points', async () => {
    setup()
    renderPage()
    expect(await screen.findByText('points: 3')).toBeInTheDocument()
    expect(screen.getByText(/Draft: changes are not live/)).toBeInTheDocument()
    const list = screen.getByRole('region', { name: 'Territories' })
    expect(within(list).getByText('T01').closest('button')).toHaveTextContent('Ahmed')
    const summary = screen.getByRole('region', { name: 'Plan summary' })
    expect(within(summary).getByText('In overlapping territories').parentElement).toHaveTextContent('1')
    expect(within(summary).getByText(/4 customers have no coordinates/)).toBeInTheDocument()
    expect(within(summary).getByText(/1 pair of territories overlap/)).toBeInTheDocument()
    expect(mapProps.current?.points?.colors).toEqual(['#257de0', OVERLAP_COLOR, NEUTRAL])
  })

  it('opens the territory form after a shape is drawn, with a suggested code and the count inside', async () => {
    const api = setup()
    api.territories.create = vi.fn(async () => ({ ok: true as const, data: territory(3, 'T03', '#00b894') }))
    renderPage()
    await screen.findByText('points: 3')
    fireEvent.click(screen.getByRole('button', { name: /Draw territory/ }))
    expect(screen.getByText('mode: draw')).toBeInTheDocument()
    fireEvent.click(screen.getByText('draw shape'))
    const dialog = await screen.findByRole('dialog', { name: 'New territory' })
    expect(within(dialog).getByText('The new shape contains 2 customers.')).toBeInTheDocument()
    expect(within(dialog).getByLabelText(/Code/)).toHaveValue('T03')
    fireEvent.change(within(dialog).getByLabelText(/^Name/), { target: { value: 'مصر الجديدة' } })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save territory' }))
    await waitFor(() => expect(api.territories.create).toHaveBeenCalledWith(expect.objectContaining({ planId: 1, code: 'T03', name: 'مصر الجديدة', color: '#00b894' })))
    expect(await screen.findByText(/Added territory T03/)).toBeInTheDocument()
  })

  it('validates the territory form before saving', async () => {
    setup()
    renderPage()
    await screen.findByText('points: 3')
    fireEvent.click(screen.getByText('draw shape'))
    const dialog = await screen.findByRole('dialog', { name: 'New territory' })
    fireEvent.change(within(dialog).getByLabelText(/Code/), { target: { value: 'T 1' } })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save territory' }))
    expect(await within(dialog).findByText(/Code may contain only/)).toBeInTheDocument()
    expect(within(dialog).getByText('Name is required')).toBeInTheDocument()
  })

  it('asks for confirmation before activating and explains what happens', async () => {
    const api = setup()
    api.plans.activate = vi.fn(async () => ({ ok: true as const, data: { plan: plan({ status: 'active' }), previousPlanId: null, backupFileName: 'b.db', assignments: { added: 1, closed: 0, unchanged: 0, assigned: 1, unassigned: 2, inOverlap: 1 } } }))
    renderPage()
    await screen.findByText('points: 3')
    fireEvent.click(screen.getByRole('button', { name: /Activate plan/ }))
    const dialog = await screen.findByRole('dialog', { name: 'Activate plan' })
    expect(within(dialog).getByText(/1 customers are inside overlapping territories/)).toBeInTheDocument()
    expect(within(dialog).getByText(/A backup of the database is taken first/)).toBeInTheDocument()
    fireEvent.click(within(dialog).getByRole('button', { name: 'Activate plan' }))
    expect(await screen.findByText(/is now the active plan/)).toBeInTheDocument()
    expect(api.plans.activate).toHaveBeenCalledWith(1)
  })

  it('active plan: shapes are locked, pending changes can be applied, customers can be pinned', async () => {
    const api = setup(plan({ status: 'active', activatedAt: '2026-12-14T10:00:00Z' }), { ...ANALYSIS, pendingChanges: 5 })
    api.plans.updateAssignments = vi.fn(async () => ({ ok: true as const, data: { added: 3, closed: 2, unchanged: 1, assigned: 4, unassigned: 0, inOverlap: 0 } }))
    api.customers.get = vi.fn(async () => ({ ok: true as const, data: { id: 7, uid: 'u', customerCode: 'C7', name: 'سوبر ماركت', customerTypeId: 1, customerTypeName: 'Kiosk', classification: 'A' as const, potentialScore: 80, status: 'active' as const, address: null, governorate: null, district: null, latitude: 30.05, longitude: 31.05, phone: null, notes: null, territoryName: 'T01', createdAt: '', updatedAt: '' } }))
    api.assignments.pin = vi.fn(async () => ({ ok: true as const, data: null }))
    renderPage()
    expect(await screen.findByText(/Shapes are locked/)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Draw territory/ })).toBeNull()
    expect(screen.queryByRole('button', { name: /Delete draft/ })).toBeNull()

    fireEvent.click(await screen.findByRole('button', { name: 'Update assignments' }))
    await waitFor(() => expect(api.plans.updateAssignments).toHaveBeenCalledWith(1))
    expect(await screen.findByText(/3 added, 2 ended/)).toBeInTheDocument()

    fireEvent.click(screen.getByText('click first point'))
    const panel = await screen.findByRole('region', { name: 'Selected customer' })
    fireEvent.change(within(panel).getByLabelText(/Assign manually/), { target: { value: '2' } })
    fireEvent.change(within(panel).getByLabelText(/Reason/), { target: { value: 'Key account' } })
    fireEvent.click(within(panel).getByRole('button', { name: 'Pin to territory' }))
    await waitFor(() => expect(api.assignments.pin).toHaveBeenCalledWith({ planId: 1, customerId: 7, territoryId: 2, reason: 'Key account' }))
  })

  it('archived plans are read-only', async () => {
    setup(plan({ status: 'archived', archivedAt: '2026-12-14T10:00:00Z' }))
    renderPage()
    expect(await screen.findByText(/Archived plan \(read-only\)/)).toBeInTheDocument()
    fireEvent.click(within(screen.getByRole('region', { name: 'Territories' })).getByText('T01'))
    const panel = await screen.findByRole('region', { name: 'Selected territory' })
    expect(within(panel).queryByRole('button', { name: /Edit/ })).toBeNull()
    expect(screen.queryByRole('button', { name: /Activate plan/ })).toBeNull()
  })
})

describe('territory helpers', () => {
  it('suggests the next free code and an unused colour', () => {
    expect(suggestCode(TERRITORIES)).toBe('T03')
    expect(suggestCode([])).toBe('T01')
    expect(suggestColor(TERRITORIES)).toBe('#00b894')
  })

  it('merges boundary areas into one shape', () => {
    const f = (coords: number[][][]) => ({ type: 'Feature' as const, properties: {}, geometry: { type: 'Polygon' as const, coordinates: coords } })
    expect(mergeAreas([f(square.coordinates)])).toEqual(square)
    expect(mergeAreas([f(square.coordinates), f(square.coordinates)])?.type).toBe('MultiPolygon')
    expect(mergeAreas([])).toBeNull()
  })

  it('joins the plan analysis with the map points and skips customers that are not on the map', () => {
    const res = buildPlanPoints({ ...ANALYSIS, assignment: { customerIds: [9, 99], territoryIds: [2, 1], states: ['manual', 'inside'] } }, POINTS.points, TERRITORIES)
    expect(res).toMatchObject({ customerIds: [9], codes: ['C9'], colors: ['#f47230'], states: ['manual'] })
  })
})
