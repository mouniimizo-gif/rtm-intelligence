/** Journey plan export to Excel: one row per visit, for the field team. */
import fs from 'node:fs'
import ExcelJS from 'exceljs'
import { ROUTE_FREQUENCY_LABELS, WEEKDAYS, type RouteFrequency } from '@shared/constants'
import type { RoutePlanDetail } from '@shared/types'
import { haversineKm } from './engine'

const HEADER_FILL: ExcelJS.Fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1757AC' } }

const dayName = (d: number) => WEEKDAYS.find((w) => w.day === d)?.name ?? String(d)

function styleHeader(ws: ExcelJS.Worksheet, rowNumber = 1): void {
  const row = ws.getRow(rowNumber)
  row.font = { bold: true, color: { argb: 'FFFFFFFF' } }
  row.height = 22
  row.eachCell((cell) => {
    cell.fill = HEADER_FILL
  })
  ws.views = [{ state: 'frozen', ySplit: rowNumber }]
}

export function buildRouteWorkbook(detail: RoutePlanDetail): ExcelJS.Workbook {
  const { plan, settings, customers, visits, days, summary, roads } = detail
  const byId = new Map(customers.map((c) => [c.id, c]))
  const wb = new ExcelJS.Workbook()
  wb.creator = 'RTM Intelligence'
  wb.created = new Date()

  // ---- Journey plan: one row per visit ----
  const ws = wb.addWorksheet('Journey plan')
  ws.columns = [
    { header: 'Week', key: 'week', width: 7 },
    { header: 'Day', key: 'day', width: 12 },
    { header: 'Order', key: 'seq', width: 7 },
    { header: 'Customer Code', key: 'code', width: 16, style: { numFmt: '@' } },
    { header: 'Customer Name', key: 'name', width: 34 },
    { header: 'Class', key: 'cls', width: 7 },
    { header: 'Customer Type', key: 'type', width: 18 },
    { header: 'Frequency', key: 'freq', width: 16 },
    { header: 'Visit Minutes', key: 'min', width: 13 },
    { header: 'Address', key: 'address', width: 36 },
    { header: 'District', key: 'district', width: 18 },
    { header: 'Latitude', key: 'lat', width: 12, style: { numFmt: '0.000000' } },
    { header: 'Longitude', key: 'lng', width: 12, style: { numFmt: '0.000000' } },
    { header: roads ? 'Road km from previous stop' : 'Straight-line km from previous stop', key: 'km', width: 18, style: { numFmt: '0.0' } },
    { header: 'Cluster', key: 'cluster', width: 10 },
    ...(roads ? [{ header: 'Distance Note', key: 'note', width: 30 }] : [])
  ]
  styleHeader(ws)
  const ordered = [...visits].sort(
    (a, b) => a.week - b.week || settings.workingDays.indexOf(a.weekday) - settings.workingDays.indexOf(b.weekday) || a.sequence - b.sequence
  )
  let prev: { lat: number; lng: number } | null = null
  let prevKey = ''
  for (const v of ordered) {
    const c = byId.get(v.customerId)
    if (!c) continue
    const key = `${v.week}:${v.weekday}`
    if (key !== prevKey) prev = settings.start
    prevKey = key
    ws.addRow({
      week: v.week,
      day: dayName(v.weekday),
      seq: v.sequence,
      code: c.code,
      name: c.name,
      cls: c.classification ?? '',
      type: c.typeName,
      freq: ROUTE_FREQUENCY_LABELS[c.frequency as RouteFrequency] ?? String(c.frequency),
      min: c.visitMinutes,
      address: c.address ?? '',
      district: c.district ?? '',
      lat: c.lat,
      lng: c.lng,
      km: v.km ?? (prev ? Math.round(haversineKm(prev, c) * 10) / 10 : null),
      cluster: c.clusterCode ?? '',
      ...(roads ? { note: v.kmByRoad === false ? 'Straight line: no road found' : '' } : {})
    })
    prev = c
  }
  ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: ws.columnCount } }

  // ---- Days: workload per day ----
  const wd = wb.addWorksheet('Days')
  wd.columns = [
    { header: 'Week', key: 'week', width: 7 },
    { header: 'Day', key: 'day', width: 12 },
    { header: 'Visits', key: 'visits', width: 9 },
    { header: 'Visit Minutes', key: 'minutes', width: 14 },
    ...(roads ? [{ header: 'Road km', key: 'roadKm', width: 12, style: { numFmt: '0.0' } }] : []),
    { header: 'Straight-line km', key: 'km', width: 16, style: { numFmt: '0.0' } },
    { header: 'Over Limit', key: 'over', width: 26 }
  ]
  styleHeader(wd)
  for (const d of days) {
    const over = [d.overVisits ? 'too many visits' : '', d.overMinutes ? 'too many minutes' : ''].filter(Boolean).join(', ')
    wd.addRow({ week: d.week, day: dayName(d.weekday), visits: d.visits, minutes: d.minutes, km: d.straightKm, ...(roads ? { roadKm: d.roadKm } : {}), over })
  }

  // ---- About: plan, settings and the distance note ----
  const wa = wb.addWorksheet('About')
  wa.columns = [{ width: 34 }, { width: 70 }]
  const rows: [string, string | number][] = [
    ['Territory', `${plan.territoryCode} – ${plan.territoryName}`],
    ['Salesman / owner', plan.ownerName ?? '—'],
    ['Journey plan', `Version ${plan.version} (${plan.status})`],
    ['Territory plan', `${plan.territoryPlanName} v${plan.territoryPlanVersion}`],
    ['Exported', new Date().toISOString()],
    ['Working days', settings.workingDays.map(dayName).join(', ')],
    ['Frequency A / B / C / unclassified', (['A', 'B', 'C', 'none'] as const).map((k) => ROUTE_FREQUENCY_LABELS[settings.frequency[k] as RouteFrequency]).join(' / ')],
    ['Visit minutes A / B / C / unclassified', (['A', 'B', 'C', 'none'] as const).map((k) => settings.visitMinutes[k]).join(' / ')],
    ['Max visits per day', settings.maxVisitsPerDay],
    ['Visit time per day (minutes)', settings.dayMinutes],
    ['Keep each outlet cluster on the same day', settings.keepClustersTogether ? 'Yes' : 'No'],
    ['Start point', settings.start ? `${settings.start.label || 'Start'} (${settings.start.lat}, ${settings.start.lng})` : 'None'],
    ['Customers planned', summary.plannedCustomers],
    ['Visits per 4 weeks', summary.visitsPerCycle],
    ['Average visits per working day', summary.avgVisitsPerDay],
    [
      'Distances',
      roads
        ? `Road distances by car${roads.dataDate ? `, road data of ${roads.dataDate.slice(0, 10)}` : ''} (© OpenStreetMap contributors, ODbL). ` +
          (roads.legsWithoutRoad ? `${roads.legsWithoutRoad} legs have no road route: straight-line distance is used and marked. ` : '') +
          'Travel time and traffic are not estimated.'
        : 'All distances are STRAIGHT-LINE distances between outlets, not road distances. Travel time is not estimated.'
    ]
  ]
  for (const r of rows) wa.addRow(r)
  wa.getColumn(1).font = { bold: true }
  return wb
}

/** Writes the workbook via a temporary file and rename, so a failure never leaves a half-written file. */
export async function writeRouteWorkbook(detail: RoutePlanDetail, filePath: string): Promise<number> {
  const wb = buildRouteWorkbook(detail)
  const data = Buffer.from(await wb.xlsx.writeBuffer())
  const tmp = `${filePath}.${process.pid}.tmp`
  await fs.promises.writeFile(tmp, data)
  await fs.promises.rename(tmp, filePath)
  return detail.visits.length
}
