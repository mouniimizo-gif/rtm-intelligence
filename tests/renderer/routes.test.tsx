import { describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import type { RouteMapProps } from '../../src/renderer/src/components/routes/RouteMap'
import type { RouteOverview, RoutePlanDetail, RoutePlanSummary } from '../../src/shared/types'
import { DEFAULT_ROUTE_SETTINGS } from '../../src/shared/routeSchema'
import { dayStops, hoursMinutes, loadLevel, parseLatLng, preferredPlan, settingsSummary, workingDaysLabel, workloadSpread } from '../../src/renderer/src/lib/routeLogic'
import { installMockApi } from './mockApi'

// Leaflet needs a real browser; the map is covered by the end-to-end test.
const mapProps: { current: RouteMapProps | null } = { current: null }
vi.mock('../../src/renderer/src/components/routes/RouteMap', () => ({
  RouteMap: (props: RouteMapProps) => {
    mapProps.current = props
    return <div data-testid="route-map">stops: {props.stops.map((s) => s.sequence).join(',')}</div>
  }
}))

const { RoutePlanningPage } = await import('../../src/renderer/src/pages/RoutePlanningPage')

const summary = (over: Partial<RoutePlanSummary> = {}): RoutePlanSummary => ({
  id: 5, territoryId: 1, territoryCode: 'T01', territoryName: 'جنوب الجيزة', ownerName: 'Ahmed', territoryColor: '#257de0',
  territoryPlanId: 1, territoryPlanName: 'Cairo 2027', territoryPlanVersion: 1, territoryPlanStatus: 'active',
  version: 1, status: 'draft', basedOnId: null, notes: null, createdAt: '2026-12-15T10:00:00Z', generatedAt: '2026-12-15T10:00:00Z',
  activatedAt: null, archivedAt: null, customerCount: 3, visitCount: 6, ...over
})

const OVERVIEW = (plans: RoutePlanSummary[]): RouteOverview => ({
  territoryPlan: { id: 1, name: 'Cairo 2027', version: 1 },
  territories: [
    { territoryId: 1, code: 'T01', name: 'جنوب الجيزة', ownerName: 'Ahmed', color: '#257de0', activeCustomers: 3, prospects: 1, plans },
    { territoryId: 2, code: 'T02', name: 'North', ownerName: null, color: '#f47230', activeCustomers: 0, prospects: 0, plans: [] }
  ],
  outdated: []
})

const settings = { ...DEFAULT_ROUTE_SETTINGS, workingDays: [6, 0] }
const customer = (id: number, cls: 'A' | 'B' | null) => ({
  id, code: `C${id}`, name: `Outlet ${id}`, classification: cls, status: 'active' as const, typeName: 'Kiosk', address: null, district: null,
  lat: 30 + id / 100, lng: 31, frequency: cls === 'A' ? 4 : 1, visitMinutes: 20, clusterCode: null as string | null
})
const DETAIL = (p: RoutePlanSummary): RoutePlanDetail => ({
  plan: p,
  settings,
  clusterCount: 0,
  clustersOnSeveralDays: [],
  territory: { id: 1, planId: 1, code: 'T01', name: 'جنوب الجيزة', ownerName: 'Ahmed', color: '#257de0', notes: null, geometry: null, copiedFromId: null, createdAt: '', updatedAt: '' },
  customers: [customer(1, 'A'), customer(2, 'B'), customer(3, null)],
  visits: [
    { customerId: 1, week: 1, weekday: 6, sequence: 2, manual: false },
    { customerId: 2, week: 1, weekday: 6, sequence: 1, manual: false },
    { customerId: 1, week: 2, weekday: 6, sequence: 1, manual: false },
    { customerId: 3, week: 2, weekday: 0, sequence: 1, manual: false },
    { customerId: 1, week: 3, weekday: 6, sequence: 1, manual: false },
    { customerId: 1, week: 4, weekday: 6, sequence: 1, manual: false }
  ],
  days: [1, 2, 3, 4].flatMap((week) => [6, 0].map((weekday) => ({ week, weekday, visits: week === 1 && weekday === 6 ? 2 : weekday === 6 || (week === 2 && weekday === 0) ? 1 : 0, minutes: 20, straightKm: 1.2, roadKm: null, legsWithoutRoad: 0, overVisits: false, overMinutes: false }))),
  summary: { eligibleCustomers: 3, plannedCustomers: 3, notVisited: 0, visitsPerCycle: 6, workingDays: 8, avgVisitsPerDay: 0.8, minDayVisits: 0, maxDayVisits: 2, requiredVisits: 6, capacityVisits: 200, totalStraightKm: 9.6, totalRoadKm: null, daysOverLimit: 0 },
  changes: { missing: [], extra: [] },
  roads: null
})

function setup(plans: RoutePlanSummary[]) {
  const api = installMockApi()
  api.settings.get = vi.fn(async () => ({ ok: true as const, data: { tileProvider: { name: 'x', url: 'https://t/{z}/{x}/{y}.png', attribution: 'x', maxZoom: 19 }, routingServiceUrl: null, basemapEnabled: false, autoBackupDaily: true, categoryColors: {} } }))
  api.routes.overview = vi.fn(async () => ({ ok: true as const, data: OVERVIEW(plans) }))
  api.routes.get = vi.fn(async (id: number) => ({ ok: true as const, data: DETAIL(plans.find((p) => p.id === id) ?? plans[0]) }))
  return api
}

const renderPage = () => render(<MemoryRouter><RoutePlanningPage /></MemoryRouter>)

describe('route logic helpers', () => {
  it('orders a day, picks the plan to show and parses coordinates', () => {
    const d = DETAIL(summary())
    expect(dayStops(d, 1, 6).map((s) => s.customer.id)).toEqual([2, 1])
    expect(workloadSpread(d)).toBe(100)
    expect(preferredPlan(OVERVIEW([summary({ id: 1, status: 'archived' }), summary({ id: 2, status: 'draft' }), summary({ id: 3, status: 'active' })]).territories[0])?.id).toBe(3)
    expect(parseLatLng('٣٠٫٠٤, 31.2')).toEqual({ lat: 30.04, lng: 31.2 })
    expect(parseLatLng('nonsense')).toBeNull()
  })

  it('colours a day by visits or time, whichever is fuller', () => {
    const limits = { maxVisitsPerDay: 25, dayMinutes: 420 }
    const day = (visits: number, minutes: number, over = false) => ({ week: 1, weekday: 6, visits, minutes, straightKm: 0, roadKm: null, legsWithoutRoad: 0, overVisits: over, overMinutes: false })
    expect(loadLevel(undefined, limits)).toBe('empty')
    expect(loadLevel(day(30, 0, true), limits)).toBe('over')
    expect(loadLevel(day(10, 100), limits)).toBe('low')
    expect(loadLevel(day(15, 300), limits)).toBe('ok')
    expect(loadLevel(day(23, 300), limits)).toBe('high')
    expect(loadLevel(day(15, 400), limits)).toBe('high')
  })

  it('sums up the plan settings in short words', () => {
    expect(workingDaysLabel([4, 6, 0, 1, 2, 3])).toBe('Sat to Thu')
    expect(workingDaysLabel([6, 1, 3])).toBe('Sat, Mon, Wed')
    expect([hoursMinutes(420), hoursMinutes(405), hoursMinutes(20)]).toEqual(['7h', '6h 45m', '20m'])
    const strip = settingsSummary({ ...DEFAULT_ROUTE_SETTINGS, start: { lat: 30, lng: 31, label: 'Depot' }, keepClustersTogether: true })
    expect(strip.map((x) => `${x.label}: ${x.value}`)).toEqual([
      'Days: Sat to Thu', 'Start: Depot', 'Max: 25 visits, 7h at outlets', 'Frequency: A weekly · B every 2 weeks · C every 4 weeks', 'Clusters: kept on one day'
    ])
  })
})

describe('RoutePlanningPage', () => {
  it('explains that an active territory plan is needed', async () => {
    const api = installMockApi()
    api.settings.get = vi.fn(async () => ({ ok: false as const, error: { code: 'INTERNAL_ERROR' as const, message: 'x' } }))
    renderPage()
    expect(await screen.findByText('No active territory plan')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: /Territory Management/ })).toBeInTheDocument()
  })

  it('creates a journey plan for a territory with the chosen settings', async () => {
    const api = setup([])
    api.routes.create = vi.fn(async () => ({ ok: true as const, data: summary() }))
    renderPage()
    expect(await screen.findByText('No journey plan for T01 yet')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: /Create journey plan/ }))
    const dialog = await screen.findByRole('dialog')
    fireEvent.change(within(dialog).getByLabelText('Visit frequency Class B'), { target: { value: '4' } })
    fireEvent.click(within(dialog).getByLabelText('Friday'))
    fireEvent.change(within(dialog).getByLabelText(/Start point \(optional\)/), { target: { value: 'not a point' } })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Create draft' }))
    expect(await within(dialog).findByText(/Start point: enter latitude, longitude/)).toBeInTheDocument()
    fireEvent.change(within(dialog).getByLabelText(/Start point \(optional\)/), { target: { value: '30.05, 31.2' } })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Create draft' }))
    await waitFor(() => expect(api.routes.create).toHaveBeenCalled())
    const req = vi.mocked(api.routes.create).mock.calls[0][0]
    expect(req.territoryId).toBe(1)
    expect(req.settings?.frequency.B).toBe(4)
    expect(req.settings?.workingDays).toEqual([6, 0, 1, 2, 3, 4, 5])
    expect(req.settings?.start).toEqual({ lat: 30.05, lng: 31.2, label: '' })
  })

  it('shows the 4-week calendar and the ordered route of a day, and moves an outlet in a draft', async () => {
    const api = setup([summary()])
    api.routes.moveCustomer = vi.fn(async () => ({ ok: true as const, data: summary() }))
    renderPage()
    expect(await screen.findByText('4-week calendar')).toBeInTheDocument()
    expect(screen.getByText(/straight-line distances, not road distances/)).toBeInTheDocument()
    // Week 1 Saturday is selected first: Outlet 2 then Outlet 1.
    await waitFor(() => expect(screen.getByTestId('route-map')).toHaveTextContent('stops: 1,2'))
    const route = screen.getByRole('complementary', { name: 'Day route' })
    const items = within(route).getAllByRole('listitem')
    expect(items[0]).toHaveTextContent('Outlet 2')
    expect(items[1]).toHaveTextContent('Outlet 1')

    fireEvent.click(screen.getByRole('button', { name: 'Week 2 Sunday: 1 visits' }))
    expect(await within(route).findByText('Outlet 3')).toBeInTheDocument()
    fireEvent.click(within(route).getByText('Outlet 3'))
    fireEvent.change(await screen.findByLabelText(/Move to another day/), { target: { value: '6' } })
    await waitFor(() => expect(api.routes.moveCustomer).toHaveBeenCalledWith({ id: 5, customerId: 3, fromWeekday: 0, toWeekday: 6 }))
  })

  it('switches territory with the selector and says how many have no plan', async () => {
    setup([summary()])
    renderPage()
    const select = await screen.findByLabelText('Territory and salesman')
    expect(within(select).getByRole('option', { name: /T02 – North · No salesman · 0 outlets · No journey plan/ })).toBeInTheDocument()
    expect(screen.getByText(/1 of 2 territories has no journey plan yet/)).toBeInTheDocument()
    fireEvent.change(select, { target: { value: '2' } })
    expect(await screen.findByText('No journey plan for T02 yet')).toBeInTheDocument()
    // The page remembers the last territory: go back for the next tests.
    fireEvent.change(select, { target: { value: '1' } })
    expect(await screen.findByText('4-week calendar')).toBeInTheDocument()
  })

  it('activates a draft after confirmation', async () => {
    const api = setup([summary()])
    api.routes.activate = vi.fn(async () => ({ ok: true as const, data: { plan: summary({ status: 'active' }), archivedIds: [], backupFileName: 'rtm-backup-x.db' } }))
    renderPage()
    fireEvent.click(await screen.findByRole('button', { name: /^Activate$/ }))
    const dialog = await screen.findByRole('dialog')
    expect(dialog).toHaveTextContent('A backup of the database is taken first')
    fireEvent.click(within(dialog).getByRole('button', { name: 'Activate journey plan' }))
    await waitFor(() => expect(api.routes.activate).toHaveBeenCalledWith(5))
    expect(await screen.findByText(/is now the active journey plan/)).toBeInTheDocument()
  })

  it('treats active plans as fixed and offers a new version', async () => {
    const api = setup([summary({ status: 'active', activatedAt: '2026-12-15T11:00:00Z' })])
    api.routes.createVersion = vi.fn(async () => ({ ok: true as const, data: summary({ id: 6, version: 2 }) }))
    renderPage()
    expect(await screen.findByText(/It is fixed/)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Regenerate/ })).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: /Settings/ }))
    expect(await screen.findByText(/This journey plan is fixed/)).toBeInTheDocument()
    expect(screen.getByLabelText('Visit frequency Class A')).toBeDisabled()
    fireEvent.click(screen.getAllByRole('button', { name: 'Close' }).at(-1)!)
    fireEvent.click(screen.getByRole('button', { name: /New version/ }))
    await waitFor(() => expect(api.routes.createVersion).toHaveBeenCalledWith(5))
  })
})

describe('keep clusters together setting', () => {
  it('can be switched on in the settings dialog and is saved with the plan settings', async () => {
    installMockApi()
    const { RouteSettingsDialog } = await import('../../src/renderer/src/components/routes/RouteSettingsDialog')
    const onSubmit = vi.fn(async () => null)
    render(<RouteSettingsDialog title="Settings" initial={DEFAULT_ROUTE_SETTINGS} editable submitLabel="Save" clusterCount={4} onClose={() => {}} onSubmit={onSubmit} />)
    expect(screen.getByText(/this territory has 4/)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('checkbox', { name: /Keep each outlet cluster on the same day/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(onSubmit).toHaveBeenCalled())
    expect((onSubmit.mock.calls[0] as unknown[])[0]).toMatchObject({ keepClustersTogether: true })
  })
})
