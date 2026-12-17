/** Outlet clusters export to Excel: one row per outlet, grouped by cluster in visiting order, for the field team. */
import fs from 'node:fs'
import ExcelJS from 'exceljs'
import type { ClusterCustomer, ClusterDetail } from '@shared/types'
import { haversineKm } from '../routes/engine'
import { orderWithinCluster } from './engine'

const HEADER_FILL: ExcelJS.Fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1757AC' } }

function styleHeader(ws: ExcelJS.Worksheet): void {
  const row = ws.getRow(1)
  row.font = { bold: true, color: { argb: 'FFFFFFFF' } }
  row.height = 22
  row.eachCell((cell) => {
    cell.fill = HEADER_FILL
  })
  ws.views = [{ state: 'frozen', ySplit: 1 }]
}

export function buildClusterWorkbook(detail: ClusterDetail): ExcelJS.Workbook {
  const { territory, territoryPlan, clusters, customers } = detail
  const wb = new ExcelJS.Workbook()
  wb.creator = 'RTM Intelligence'
  wb.created = new Date()

  const ws = wb.addWorksheet('Clusters')
  ws.columns = [
    { header: 'Cluster', key: 'cluster', width: 10 },
    { header: 'Cluster Name', key: 'clusterName', width: 22 },
    { header: 'Order', key: 'seq', width: 7 },
    { header: 'Customer Code', key: 'code', width: 16, style: { numFmt: '@' } },
    { header: 'Customer Name', key: 'name', width: 34 },
    { header: 'Class', key: 'cls', width: 7 },
    { header: 'Customer Type', key: 'type', width: 18 },
    { header: 'Status', key: 'status', width: 10 },
    { header: 'Address', key: 'address', width: 36 },
    { header: 'District', key: 'district', width: 18 },
    { header: 'Latitude', key: 'lat', width: 12, style: { numFmt: '0.000000' } },
    { header: 'Longitude', key: 'lng', width: 12, style: { numFmt: '0.000000' } },
    { header: 'Straight-line km from previous outlet', key: 'km', width: 18, style: { numFmt: '0.00' } },
    { header: 'Note', key: 'note', width: 30 }
  ]
  styleHeader(ws)
  const add = (c: ClusterCustomer, cluster: string, clusterName: string, seq: number | null, prev: ClusterCustomer | null) => {
    ws.addRow({
      cluster,
      clusterName,
      seq,
      code: c.code,
      name: c.name,
      cls: c.classification ?? '',
      type: c.typeName,
      status: c.status,
      address: c.address ?? '',
      district: c.district ?? '',
      lat: c.lat,
      lng: c.lng,
      km: prev ? Math.round(haversineKm(prev, c) * 100) / 100 : null,
      note: c.inScope ? '' : 'No longer in this territory (or closed / inactive)'
    })
  }
  for (const k of clusters) {
    const ordered = orderWithinCluster(customers.filter((c) => c.clusterId === k.id))
    ordered.forEach((c, i) => add(c, k.code, k.name ?? '', i + 1, i > 0 ? ordered[i - 1] : null))
  }
  for (const c of customers.filter((x) => x.clusterId === null)) add(c, '', 'Not in a cluster', null, null)
  ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: ws.columnCount } }

  const wsum = wb.addWorksheet('Summary')
  wsum.columns = [
    { header: 'Cluster', key: 'code', width: 10 },
    { header: 'Name', key: 'name', width: 22 },
    { header: 'Outlets', key: 'n', width: 9 },
    { header: 'A', key: 'a', width: 6 },
    { header: 'B', key: 'b', width: 6 },
    { header: 'C', key: 'c', width: 6 },
    { header: 'Not classified', key: 'none', width: 14 },
    { header: 'Straight-line km through the cluster', key: 'km', width: 20, style: { numFmt: '0.0' } },
    { header: 'Made', key: 'source', width: 14 },
    { header: 'Locked', key: 'locked', width: 8 },
    { header: 'Notes', key: 'notes', width: 30 }
  ]
  styleHeader(wsum)
  for (const k of clusters) {
    wsum.addRow({
      code: k.code,
      name: k.name ?? '',
      n: k.outletCount,
      a: k.classCounts.A,
      b: k.classCounts.B,
      c: k.classCounts.C,
      none: k.classCounts.none,
      km: k.straightKm,
      source: k.source === 'auto' ? 'Automatically' : 'By hand',
      locked: k.locked ? 'Yes' : 'No',
      notes: k.notes ?? ''
    })
  }

  const wa = wb.addWorksheet('About')
  wa.columns = [{ width: 30 }, { width: 70 }]
  const about: [string, string | number][] = [
    ['Territory', `${territory.code} – ${territory.name}`],
    ['Salesman / owner', territory.ownerName ?? '—'],
    ['Territory plan', `${territoryPlan.name} v${territoryPlan.version} (${territoryPlan.status})`],
    ['Exported', new Date().toISOString()],
    ['Clusters', clusters.length],
    ['Outlets in clusters', customers.filter((c) => c.clusterId !== null).length],
    ['Outlets not in a cluster', customers.filter((c) => c.clusterId === null).length],
    ['Order', 'Outlets in each cluster are listed in a short straight-line visiting order.'],
    ['Distances', 'All distances are STRAIGHT-LINE distances between outlets, not road distances. Travel time is not estimated.']
  ]
  for (const r of about) wa.addRow(r)
  wa.getColumn(1).font = { bold: true }
  return wb
}

/** Writes the workbook via a temporary file and rename. Returns the number of outlet rows. */
export async function writeClusterWorkbook(detail: ClusterDetail, filePath: string): Promise<number> {
  const wb = buildClusterWorkbook(detail)
  const data = Buffer.from(await wb.xlsx.writeBuffer())
  const tmp = `${filePath}.${process.pid}.tmp`
  await fs.promises.writeFile(tmp, data)
  await fs.promises.rename(tmp, filePath)
  return detail.customers.length
}
