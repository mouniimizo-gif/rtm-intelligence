import { describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import type { MapViewProps } from '../../src/renderer/src/components/map/MapView'
import type { AppSettings, Customer, CustomerType, MapPointsResult } from '../../src/shared/types'
import { installMockApi } from './mockApi'

// Leaflet needs a real browser canvas; the map itself is covered by the end-to-end test.
// Here a stand-in records the props the page passes and lets a test "click" a point.
const mapProps: { current: MapViewProps | null } = { current: null }
vi.mock('../../src/renderer/src/components/map/MapView', () => ({
  MapView: (props: MapViewProps) => {
    mapProps.current = props
    return (
      <div data-testid="map">
        <span>points shown: {props.indices.length}</span>
        <span>basemap: {props.tiles.enabled ? 'on' : 'off'}</span>
        <button type="button" onClick={() => props.onPointClick(0)}>click first point</button>
      </div>
    )
  }
}))

const { GeoExplorerPage } = await import('../../src/renderer/src/pages/GeoExplorerPage')
const { CustomersPage } = await import('../../src/renderer/src/pages/CustomersPage')
const { setCustomerFilters } = await import('../../src/renderer/src/lib/customerFilters')

const TYPES: CustomerType[] = [
  { id: 1, code: 'KIOSK', name: 'Kiosk', sortOrder: 10, isActive: true },
  { id: 2, code: 'CAFE', name: 'Cafe', sortOrder: 20, isActive: true }
]

const SETTINGS: AppSettings = {
  tileProvider: { name: 'OSM', url: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png', attribution: '© OSM', maxZoom: 19 },
  routingServiceUrl: null,
  basemapEnabled: true,
  autoBackupDaily: true,
  categoryColors: {}
}

const RESULT: MapPointsResult = {
  points: {
    ids: [7, 8, 9],
    codes: ['CAI-7', 'CAI-8', 'GIZ-9'],
    names: ['سوبر ماركت النور', 'Cafe One', 'Kiosk Nine'],
    lat: [30.05, 30.06, 30.01],
    lng: [31.24, 31.25, 31.2],
    typeIds: [1, 2, 1],
    classifications: ['A', null, 'B'],
    statuses: ['active', 'active', 'prospect']
  },
  totalMatching: 5,
  withoutCoordinates: 2,
  outOfBounds: 1,
  truncated: false
}

const CUSTOMER: Customer = {
  id: 7, uid: 'u', customerCode: 'CAI-7', name: 'سوبر ماركت النور', customerTypeId: 1, customerTypeName: 'Kiosk', classification: 'A',
  potentialScore: 80, status: 'active', address: 'شارع ٩', governorate: 'Cairo', district: 'Maadi', latitude: 30.05, longitude: 31.24,
  phone: null, notes: null, territoryName: null, createdAt: '', updatedAt: ''
}

function setup(settings: AppSettings = SETTINGS) {
  const api = installMockApi()
  api.customerTypes.list = vi.fn(async () => ({ ok: true as const, data: TYPES }))
  api.settings.get = vi.fn(async () => ({ ok: true as const, data: settings }))
  api.map.points = vi.fn(async () => ({ ok: true as const, data: RESULT }))
  api.customers.get = vi.fn(async () => ({ ok: true as const, data: CUSTOMER }))
  return api
}

const renderMap = () => render(<MemoryRouter><GeoExplorerPage /></MemoryRouter>)

describe('GeoExplorerPage', () => {
  it('shows counts, data-quality warnings and a type legend', async () => {
    setup()
    renderMap()
    expect(await screen.findByText('points shown: 3')).toBeInTheDocument()
    const summary = screen.getByRole('region', { name: 'Map summary' })
    expect(within(summary).getByText('3')).toBeInTheDocument()
    expect(within(summary).getByText(/of 5 matching customers/)).toBeInTheDocument()
    expect(within(summary).getByText(/2 without coordinates/)).toBeInTheDocument()
    expect(within(summary).getByText(/1 located outside Egypt/)).toBeInTheDocument()
    const legend = screen.getByRole('region', { name: 'Legend' })
    expect(within(legend).getByText('Kiosk').closest('label')).toHaveTextContent('Kiosk2')
    expect(within(legend).getByText('Cafe').closest('label')).toHaveTextContent('Cafe1')
  })

  it('legend checkboxes hide and show a category', async () => {
    setup()
    renderMap()
    const legend = await screen.findByRole('region', { name: 'Legend' })
    await within(legend).findByText('Kiosk')
    fireEvent.click(within(legend).getByRole('checkbox', { name: /Kiosk/ }))
    expect(await screen.findByText('points shown: 1')).toBeInTheDocument()
    fireEvent.change(screen.getByLabelText('Colour customers by'), { target: { value: 'classification' } })
    expect(await screen.findByText('points shown: 3')).toBeInTheDocument()
    expect(within(legend).getByText('Not classified')).toBeInTheDocument()
  })

  it('uses the filters set on the Customers screen (shared filters)', async () => {
    const api = setup()
    act(() => setCustomerFilters({ governorate: 'Giza', classification: 'A', coordinates: 'without' }))
    renderMap()
    await waitFor(() => expect(api.map.points).toHaveBeenCalled())
    // The map ignores the coordinates filter; the rest is passed to the main process.
    expect(api.map.points).toHaveBeenLastCalledWith({ governorate: 'Giza', classifications: ['A'], customerTypeIds: undefined, statuses: undefined, district: undefined, search: undefined })
    expect(screen.queryByLabelText('Filter by coordinates')).toBeNull()
  })

  it('a filter changed on the map applies to the customer list too', async () => {
    const api = setup()
    const view = renderMap()
    await screen.findByText('points shown: 3')
    fireEvent.change(screen.getByLabelText('Filter by status'), { target: { value: 'prospect' } })
    await waitFor(() => expect(api.map.points).toHaveBeenLastCalledWith(expect.objectContaining({ statuses: ['prospect'] })))
    view.unmount()
    render(<MemoryRouter><CustomersPage /></MemoryRouter>)
    await waitFor(() => expect(api.customers.list).toHaveBeenLastCalledWith(expect.objectContaining({ statuses: ['prospect'] })))
  })

  it('clicking a point shows the customer details with Arabic text', async () => {
    const api = setup()
    renderMap()
    fireEvent.click(await screen.findByText('click first point'))
    const panel = await screen.findByRole('region', { name: 'Selected customer' })
    expect(api.customers.get).toHaveBeenCalledWith(7)
    expect(within(panel).getByText('سوبر ماركت النور')).toHaveAttribute('dir', 'auto')
    expect(within(panel).getByText('Cairo · Maadi')).toBeInTheDocument()
    expect(within(panel).getByRole('button', { name: /Edit customer/ })).toBeInTheDocument()
  })

  it('warns about the public OpenStreetMap server and explains missing boundaries', async () => {
    setup()
    renderMap()
    expect(await screen.findByText(/fair-use policy/)).toBeInTheDocument()
    expect(screen.getByText(/does not include governorate or district boundaries/)).toBeInTheDocument()
  })

  it('the basemap can be turned off (offline) and a bad tile URL is reported', async () => {
    const api = setup()
    api.settings.update = vi.fn(async (patch) =>
      patch.tileProvider?.url.startsWith('http://')
        ? { ok: false as const, error: { code: 'VALIDATION_ERROR' as const, message: 'tileProvider.url: Tile URL must use https' } }
        : { ok: true as const, data: { ...SETTINGS, ...patch } as AppSettings }
    )
    renderMap()
    fireEvent.click(await screen.findByRole('button', { name: /Map background/ }))
    const dialog = await screen.findByRole('dialog', { name: 'Map background (tiles)' })
    fireEvent.change(within(dialog).getByLabelText('Tile URL template'), { target: { value: 'http://tiles.local/{z}/{x}/{y}.png' } })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }))
    expect(await within(dialog).findByText(/must use https/)).toBeInTheDocument()

    fireEvent.change(within(dialog).getByLabelText('Tile URL template'), { target: { value: SETTINGS.tileProvider.url } })
    fireEvent.click(within(dialog).getByRole('checkbox'))
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }))
    expect(await screen.findByText('basemap: off')).toBeInTheDocument()
    expect(screen.queryByText(/fair-use policy/)).toBeNull()
  })

  it('boundary import requires a source / licence and confirmation before opening a file', async () => {
    const api = setup()
    renderMap()
    fireEvent.click(await screen.findByRole('button', { name: /Import/ }))
    const dialog = await screen.findByRole('dialog', { name: 'Import boundary layer' })
    fireEvent.change(within(dialog).getByLabelText(/Layer name/), { target: { value: 'Governorates' } })
    fireEvent.click(within(dialog).getByRole('button', { name: /Choose GeoJSON file/ }))
    expect(await within(dialog).findByText(/where the data comes from/)).toBeInTheDocument()
    expect(api.boundaries.importFile).not.toHaveBeenCalled()
  })

  it('shows a clear message when no customers match', async () => {
    const api = setup()
    api.map.points = vi.fn(async () => ({ ok: true as const, data: { ...RESULT, points: { ids: [], codes: [], names: [], lat: [], lng: [], typeIds: [], classifications: [], statuses: [] }, totalMatching: 0, withoutCoordinates: 0, outOfBounds: 0 } }))
    renderMap()
    expect(await screen.findByText('No customers match these filters.')).toBeInTheDocument()
  })
})
