import { describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import type { ClusterMapProps } from '../../src/renderer/src/components/clusters/ClusterMap'
import type { ClusterCustomer, ClusterDetail, ClusterOverview, OutletCluster } from '../../src/shared/types'
import { clusterStats, convexHull, customersInBox, splitPreview } from '../../src/renderer/src/lib/clusterLogic'
import { buildLegend } from '../../src/renderer/src/lib/mapColors'
import { installMockApi } from './mockApi'

// Leaflet needs a real browser; the map is covered by the end-to-end test.
const mapProps: { current: ClusterMapProps | null } = { current: null }
vi.mock('../../src/renderer/src/components/clusters/ClusterMap', () => ({
  ClusterMap: (props: ClusterMapProps) => {
    mapProps.current = props
    return <div data-testid="cluster-map">selected: {[...props.selected].join(',')}</div>
  }
}))

const { ClustersPage } = await import('../../src/renderer/src/pages/ClustersPage')

const OVERVIEW: ClusterOverview = {
  territoryPlan: { id: 1, name: 'Cairo 2027', version: 1 },
  territories: [
    { territoryId: 1, code: 'T01', name: 'Giza', ownerName: 'Ahmed', color: '#257de0', activeCustomers: 5, prospects: 0, clusterCount: 1, clusteredCustomers: 3 }
  ]
}

const customer = (id: number, clusterId: number | null, inScope = true): ClusterCustomer => ({
  id, code: `C${id}`, name: `Outlet ${id}`, classification: 'B', status: 'active', typeName: 'Kiosk', address: null, district: null,
  lat: 30 + id / 1000, lng: 31, clusterId, inScope
})

const cluster = (over: Partial<OutletCluster> = {}): OutletCluster => ({
  id: 10, code: 'C01', name: null, source: 'auto', locked: false, notes: null, color: '#257de0', customColor: false, outletCount: 3,
  classCounts: { A: 0, B: 3, C: 0, none: 0 }, straightKm: 1.4, radiusKm: 0.3, createdAt: '', updatedAt: '', ...over
})

const DETAIL = (over: Partial<ClusterDetail> = {}): ClusterDetail => ({
  territory: { id: 1, planId: 1, code: 'T01', name: 'Giza', ownerName: 'Ahmed', color: '#257de0', notes: null, geometry: null, copiedFromId: null, createdAt: '', updatedAt: '' },
  territoryPlan: { id: 1, name: 'Cairo 2027', version: 1, status: 'active' },
  editable: true,
  clusters: [cluster()],
  customers: [customer(1, 10), customer(2, 10), customer(3, 10), customer(4, null), customer(5, null)],
  previousClusters: 0,
  ...over
})

function setup(detail = DETAIL()) {
  const api = installMockApi()
  api.settings.get = vi.fn(async () => ({ ok: true as const, data: { tileProvider: { name: 'x', url: 'https://t/{z}/{x}/{y}.png', attribution: 'x', maxZoom: 19 }, routingServiceUrl: null, basemapEnabled: false, autoBackupDaily: true, categoryColors: {} } }))
  api.clusters.overview = vi.fn(async () => ({ ok: true as const, data: OVERVIEW }))
  api.clusters.get = vi.fn(async () => ({ ok: true as const, data: detail }))
  render(<MemoryRouter><ClustersPage /></MemoryRouter>)
  return api
}

describe('Outlet Clusters screen', () => {
  it('shows the territory, its clusters and the outlets not in a cluster', async () => {
    setup()
    expect(await screen.findByText('Outlets in clusters')).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: /T01 – Giza/ })).toBeInTheDocument()
    const list = screen.getByRole('region', { name: 'Cluster list' })
    expect(within(list).getByText('C01')).toBeInTheDocument()
    expect(within(screen.getByRole('region', { name: 'Outlets' })).getByText('Outlet 4')).toBeInTheDocument()
  })

  it('groups selected outlets into a new cluster', async () => {
    const api = setup()
    api.clusters.create = vi.fn(async () => ({ ok: true as const, data: { id: 11, code: 'C02' } }))
    await screen.findByText('Outlets in clusters')
    fireEvent.click(screen.getByRole('checkbox', { name: /Outlet 4/ }))
    fireEvent.click(screen.getByRole('checkbox', { name: /Outlet 5/ }))
    expect(screen.getByText('2 outlets selected')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: /New cluster/ }))
    const dialog = await screen.findByRole('dialog', { name: 'New cluster' })
    fireEvent.change(within(dialog).getByLabelText('Name (optional)'), { target: { value: 'Main street' } })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Create cluster' }))
    await waitFor(() => expect(api.clusters.create).toHaveBeenCalledWith({ territoryId: 1, customerIds: [4, 5], name: 'Main street' }))
    expect(await screen.findByText(/Created cluster C02 with 2 outlets/)).toBeInTheDocument()
  })

  it('selects outlets from the map and moves them to a cluster', async () => {
    const api = setup()
    api.clusters.move = vi.fn(async () => ({ ok: true as const, data: null }))
    await screen.findByText('Outlets in clusters')
    mapProps.current!.onBoxSelect([4, 5])
    expect(await screen.findByText('2 outlets selected')).toBeInTheDocument()
    fireEvent.change(screen.getByLabelText('Move selected outlets to cluster'), { target: { value: '10' } })
    await waitFor(() => expect(api.clusters.move).toHaveBeenCalledWith({ clusterId: 10, customerIds: [4, 5] }))
  })

  it('splits automatically with any size the user types', async () => {
    const api = setup()
    api.clusters.autoSplit = vi.fn(async () => ({ ok: true as const, data: { created: 1, clusteredCustomers: 2, removedClusters: 0, backupFileName: null } }))
    await screen.findByText('Outlets in clusters')
    fireEvent.click(screen.getByRole('button', { name: /Split automatically/ }))
    const dialog = await screen.findByRole('dialog', { name: /Split T01 automatically/ })
    const size = within(dialog).getByLabelText('Outlets per cluster (at most)')
    fireEvent.change(size, { target: { value: '1' } })
    expect(within(dialog).getByText(/At least 2 outlets/)).toBeInTheDocument()
    fireEvent.change(size, { target: { value: '12' } })
    expect(within(dialog).getByText(/2 outlets → 1 clusters of 2 outlets/)).toBeInTheDocument()

    // Redo asks for a confirmation first.
    fireEvent.click(within(dialog).getByRole('radio', { name: /Redo the split/ }))
    fireEvent.click(within(dialog).getByRole('button', { name: 'Redo the split' }))
    expect(await within(dialog).findByText(/Tick the box to confirm/)).toBeInTheDocument()
    expect(api.clusters.autoSplit).not.toHaveBeenCalled()

    fireEvent.click(within(dialog).getByRole('radio', { name: /Only outlets that are not in a cluster/ }))
    fireEvent.click(within(dialog).getByRole('button', { name: 'Split' }))
    await waitFor(() => expect(api.clusters.autoSplit).toHaveBeenCalledWith({ territoryId: 1, targetSize: 12, mode: 'unclustered', includeProspects: false }))
  })

  it('opens a cluster, renames, locks and recolours it', async () => {
    const api = setup()
    api.clusters.update = vi.fn(async () => ({ ok: true as const, data: null }))
    await screen.findByText('Outlets in clusters')
    fireEvent.click(within(screen.getByRole('region', { name: 'Cluster list' })).getByText('C01'))
    expect(await screen.findByRole('heading', { name: 'Cluster C01' })).toBeInTheDocument()
    const name = screen.getByLabelText('Cluster name')
    fireEvent.change(name, { target: { value: 'Downtown' } })
    fireEvent.blur(name)
    await waitFor(() => expect(api.clusters.update).toHaveBeenCalledWith({ id: 10, name: 'Downtown' }))
    fireEvent.click(screen.getByRole('button', { name: /Not locked/ }))
    await waitFor(() => expect(api.clusters.update).toHaveBeenCalledWith({ id: 10, locked: true }))
    fireEvent.change(screen.getByLabelText('Colour of cluster C01'), { target: { value: '#ff0000' } })
    await waitFor(() => expect(api.clusters.update).toHaveBeenCalledWith({ id: 10, color: '#ff0000' }), { timeout: 2000 })
  })

  it('is read-only for a replaced territory plan and offers to copy previous clusters', async () => {
    setup(DETAIL({ editable: false }))
    expect(await screen.findByText(/read-only history/)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Split automatically/ })).toBeNull()
    expect(screen.queryByRole('region', { name: 'Selection' })).toBeNull()
  })

  it('offers to copy clusters from the previous version of the territory', async () => {
    const api = setup(DETAIL({ clusters: [], customers: [customer(1, null)], previousClusters: 4 }))
    api.clusters.copyPrevious = vi.fn(async () => ({ ok: true as const, data: { created: 4, clusteredCustomers: 1, skippedClusters: 0 } }))
    fireEvent.click(await screen.findByRole('button', { name: /Copy 4 clusters from previous plan/ }))
    await waitFor(() => expect(api.clusters.copyPrevious).toHaveBeenCalledWith(1))
  })
})

describe('cluster helpers', () => {
  it('computes previews, stats, hulls and box selection', () => {
    expect(splitPreview(40, 7)).toEqual({ clusters: 6, smallest: 6, largest: 7 })
    expect(splitPreview(22, 7)).toEqual({ clusters: 4, smallest: 5, largest: 6 })
    expect(splitPreview(0, 7).clusters).toBe(0)
    expect(clusterStats(DETAIL({ customers: [...DETAIL().customers, customer(6, 10, false)] }))).toMatchObject({ clusters: 1, inScope: 5, clustered: 3, unclustered: 2, leftTerritory: 1 })
    const square = [{ lat: 0, lng: 0 }, { lat: 0, lng: 1 }, { lat: 1, lng: 1 }, { lat: 1, lng: 0 }, { lat: 0.5, lng: 0.5 }]
    expect(convexHull(square)).toHaveLength(4)
    expect(customersInBox([customer(1, null), customer(9, null)], 30, 30.9, 30.005, 31.1)).toEqual([1])
  })

  it('applies outlet colours chosen by the user to the map legend', () => {
    const points = { ids: [1, 2], lat: [30, 30], lng: [31, 31], typeIds: [1, 2], classifications: ['A', 'B'], statuses: ['active', 'active'] } as never
    const legend = buildLegend(points, 'classification', [], { 'classification:A': '#123456' })
    expect(legend.find((e) => e.key === 'A')!.color).toBe('#123456')
    expect(legend.find((e) => e.key === 'B')!.color).toBe('#f47230')
  })
})
