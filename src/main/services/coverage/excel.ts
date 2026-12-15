/** Coverage Analytics export to Excel: summary, one sheet per breakdown, and the full gap list. */
import fs from 'node:fs'
import ExcelJS from 'exceljs'
import {
  COVERAGE_DIMENSION_LABELS,
  COVERAGE_DIMENSIONS,
  COVERAGE_STAGE_ACTIONS,
  COVERAGE_STAGE_LABELS,
  COVERAGE_STAGES
} from '@shared/constants'
import { share } from '@shared/coverage'
import type { CoverageFigures } from '@shared/types'
import type { CoverageData } from '../../db/repositories/coverage'

const HEADER_FILL: ExcelJS.Fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1757AC' } }
const PCT = '0.0"%"'

function styleHeader(ws: ExcelJS.Worksheet): void {
  const row = ws.getRow(1)
  row.font = { bold: true, color: { argb: 'FFFFFFFF' } }
  row.height = 22
  row.eachCell((cell) => {
    cell.fill = HEADER_FILL
  })
  ws.views = [{ state: 'frozen', ySplit: 1 }]
  ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: ws.columnCount } }
}

const FIGURE_COLUMNS: Partial<ExcelJS.Column>[] = [
  { header: 'Outlets', key: 'outlets', width: 10 },
  { header: 'With Coordinates', key: 'withCoordinates', width: 13 },
  { header: 'Assigned to Territory', key: 'assigned', width: 13 },
  { header: 'Assigned %', key: 'assignedPct', width: 11, style: { numFmt: PCT } },
  { header: 'In Journey Plan', key: 'covered', width: 12 },
  { header: 'Covered %', key: 'coveredPct', width: 11, style: { numFmt: PCT } },
  { header: 'Visits per 4 Weeks', key: 'visitsPerCycle', width: 12 },
  { header: 'Class A Outlets', key: 'classA', width: 11 },
  { header: 'Class A Covered %', key: 'classAPct', width: 12, style: { numFmt: PCT } },
  { header: 'Potential Total', key: 'potentialTotal', width: 12 },
  { header: 'Potential Covered %', key: 'potentialPct', width: 13, style: { numFmt: PCT } },
  { header: 'Potential Gap', key: 'potentialGap', width: 12 },
  { header: 'Outlets Without Potential Score', key: 'unscored', width: 14 }
]

function figureValues(f: CoverageFigures) {
  return {
    outlets: f.outlets,
    withCoordinates: f.withCoordinates,
    assigned: f.assigned,
    assignedPct: share(f.assigned, f.outlets),
    covered: f.covered,
    coveredPct: share(f.covered, f.outlets),
    visitsPerCycle: f.visitsPerCycle,
    classA: f.classA,
    classAPct: share(f.classACovered, f.classA),
    potentialTotal: f.potentialTotal,
    potentialPct: share(f.potentialCovered, f.potentialTotal),
    potentialGap: Math.round((f.potentialTotal - f.potentialCovered) * 10) / 10,
    unscored: f.unscored
  }
}

export function buildCoverageWorkbook(data: CoverageData): ExcelJS.Workbook {
  const { result } = data
  const wb = new ExcelJS.Workbook()
  wb.creator = 'RTM Intelligence'
  wb.created = new Date()

  // ---- Summary ----
  const ws = wb.addWorksheet('Summary')
  ws.columns = [{ width: 46 }, { width: 16 }, { width: 12 }, { width: 70 }]
  const t = result.totals
  const head: [string, string | number | null][] = [
    ['Coverage report', new Date(data.generatedAt).toLocaleString('en-GB')],
    ['Outlets in scope', data.includeProspects ? 'Active customers and prospects' : 'Active customers'],
    ['Territory plan', data.territoryPlan ? `${data.territoryPlan.name} v${data.territoryPlan.version}` : 'No active territory plan'],
    ['Territories with an active journey plan', `${data.territories.filter((x) => x.hasJourneyPlan).length} of ${data.territories.length}`],
    ['Outlets', t.outlets],
    ['Assigned to a territory', `${t.assigned} (${share(t.assigned, t.outlets) ?? 0}%)`],
    ['Covered by an active journey plan', `${t.covered} (${share(t.covered, t.outlets) ?? 0}%)`],
    ['Visits per 4 weeks', t.visitsPerCycle],
    ['Potential covered', `${t.potentialCovered} of ${t.potentialTotal} (${share(t.potentialCovered, t.potentialTotal) ?? 0}%)`]
  ]
  for (const r of head) ws.addRow(r)
  ws.getColumn(1).font = { bold: true }
  ws.addRow([])
  const stageHeader = ws.addRow(['Where outlets stand', 'Outlets', 'Share', 'What to do'])
  stageHeader.font = { bold: true, color: { argb: 'FFFFFFFF' } }
  stageHeader.eachCell((c) => {
    c.fill = HEADER_FILL
  })
  for (const s of COVERAGE_STAGES) {
    const row = ws.addRow([COVERAGE_STAGE_LABELS[s], result.stages[s], share(result.stages[s], t.outlets), COVERAGE_STAGE_ACTIONS[s]])
    row.getCell(3).numFmt = PCT
    row.getCell(1).font = { bold: false }
  }
  ws.addRow([])
  for (const note of [
    'Scope: closed and inactive customers are never counted.',
    'Covered = at least one visit in the ACTIVE journey plan of the outlet’s territory (active territory plan).',
    'Potential = sum of potential scores (0–100); outlets without a score count as 0 and are listed separately.',
    'Read-only report: nothing in the database was changed.'
  ]) {
    ws.addRow([note]).getCell(1).font = { italic: true, color: { argb: 'FF5B6472' } }
  }

  // ---- One sheet per breakdown ----
  for (const dim of COVERAGE_DIMENSIONS) {
    const sheet = wb.addWorksheet(`By ${COVERAGE_DIMENSION_LABELS[dim].toLowerCase()}`)
    const detailHeader = dim === 'territory' ? 'Salesman' : dim === 'district' ? 'Governorate' : null
    sheet.columns = [
      { header: COVERAGE_DIMENSION_LABELS[dim], key: 'label', width: 30 },
      ...(detailHeader ? [{ header: detailHeader, key: 'detail', width: 20 }] : []),
      ...FIGURE_COLUMNS
    ]
    styleHeader(sheet)
    for (const r of result.dimensions[dim]) sheet.addRow({ label: r.label, detail: r.detail ?? '', ...figureValues(r) })
  }

  // ---- Gaps: every uncovered outlet ----
  const wg = wb.addWorksheet('Gaps')
  wg.columns = [
    { header: 'Customer Code', key: 'code', width: 16, style: { numFmt: '@' } },
    { header: 'Customer Name', key: 'name', width: 34 },
    { header: 'Customer Type', key: 'type', width: 18 },
    { header: 'Class', key: 'cls', width: 7 },
    { header: 'Potential', key: 'potential', width: 10 },
    { header: 'Status', key: 'status', width: 10 },
    { header: 'Governorate', key: 'gov', width: 16 },
    { header: 'District', key: 'district', width: 18 },
    { header: 'Territory', key: 'territory', width: 14 },
    { header: 'Salesman', key: 'owner', width: 18 },
    { header: 'Reason', key: 'reason', width: 40 },
    { header: 'What to do', key: 'action', width: 60 }
  ]
  styleHeader(wg)
  for (const g of result.gaps) {
    wg.addRow({
      code: g.code,
      name: g.name,
      type: g.typeName,
      cls: g.classification ?? '',
      potential: g.potential,
      status: g.status,
      gov: g.governorate ?? '',
      district: g.district ?? '',
      territory: g.territoryCodes.join(', '),
      owner: g.ownerName ?? '',
      reason: COVERAGE_STAGE_LABELS[g.stage],
      action: COVERAGE_STAGE_ACTIONS[g.stage]
    })
  }
  return wb
}

/** Writes via a temporary file and rename, so a failure never leaves a half-written file. Returns the gap rows written. */
export async function writeCoverageWorkbook(data: CoverageData, filePath: string): Promise<number> {
  const wb = buildCoverageWorkbook(data)
  const buf = Buffer.from(await wb.xlsx.writeBuffer())
  const tmp = `${filePath}.${process.pid}.tmp`
  await fs.promises.writeFile(tmp, buf)
  await fs.promises.rename(tmp, filePath)
  return data.result.gaps.length
}
