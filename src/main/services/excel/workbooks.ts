/** Builds the Excel files the app writes: import template, customer export and error report. */
import ExcelJS from 'exceljs'
import { CLASSIFICATIONS, CUSTOMER_STATUSES } from '@shared/constants'
import { ERROR_REPORT_HEADERS, EXPORT_ONLY_HEADERS, IMPORT_COLUMNS, TEMPLATE_COLUMNS } from '@shared/importColumns'
import type { Customer, CustomerType } from '@shared/types'
import type { ImportSession } from './customerImport'
import { rawToText } from './cells'

const HEADER_FILL: ExcelJS.Fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1757AC' } }
const REQUIRED_FILL: ExcelJS.Fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF0F1B2D' } }
const TEMPLATE_ROWS = 20_000 // drop-down lists cover this many rows

function newWorkbook(): ExcelJS.Workbook {
  const wb = new ExcelJS.Workbook()
  wb.creator = 'RTM Intelligence'
  wb.created = new Date()
  return wb
}

function styleHeader(ws: ExcelJS.Worksheet, requiredCount = 0): void {
  const row = ws.getRow(1)
  row.font = { bold: true, color: { argb: 'FFFFFFFF' } }
  row.alignment = { vertical: 'middle' }
  row.height = 22
  row.eachCell((cell, col) => {
    cell.fill = col <= requiredCount ? REQUIRED_FILL : HEADER_FILL
  })
  ws.views = [{ state: 'frozen', ySplit: 1 }]
}

export async function toBuffer(wb: ExcelJS.Workbook): Promise<Buffer> {
  return Buffer.from(await wb.xlsx.writeBuffer())
}

export function buildTemplateWorkbook(types: CustomerType[]): ExcelJS.Workbook {
  const wb = newWorkbook()
  const ws = wb.addWorksheet('Customers')
  // Required columns come first and are marked with *.
  ws.columns = TEMPLATE_COLUMNS.map((c) => ({
    header: c.required ? `${c.header} *` : c.header,
    key: c.key,
    width: c.width,
    style: c.key === 'customerCode' || c.key === 'phone' ? { numFmt: '@' } : c.key === 'latitude' || c.key === 'longitude' ? { numFmt: '0.000000' } : {}
  }))
  styleHeader(ws, TEMPLATE_COLUMNS.filter((c) => c.required).length)

  const lists = wb.addWorksheet('Lists')
  lists.columns = [
    { header: 'Customer Type', width: 24 },
    { header: 'Classification', width: 14 },
    { header: 'Status', width: 12 }
  ]
  const activeTypes = types.filter((t) => t.isActive)
  const maxLen = Math.max(activeTypes.length, CLASSIFICATIONS.length, CUSTOMER_STATUSES.length)
  for (let i = 0; i < maxLen; i++) lists.addRow([activeTypes[i]?.name ?? null, CLASSIFICATIONS[i] ?? null, CUSTOMER_STATUSES[i] ?? null])
  styleHeader(lists)

  // ExcelJS supports range validations, but its type definitions omit `dataValidations`.
  const validations = (ws as unknown as { dataValidations: { add(range: string, v: ExcelJS.DataValidation): void } }).dataValidations
  const colLetter = (key: string) => ws.getColumn(key).letter
  const range = (key: string) => `${colLetter(key)}2:${colLetter(key)}${TEMPLATE_ROWS + 1}`
  const list = (formula: string, title: string) => ({
    type: 'list' as const,
    allowBlank: true,
    formulae: [formula],
    showErrorMessage: true,
    errorStyle: 'warning' as const,
    errorTitle: title,
    error: `Choose a value from the list (see the Lists sheet).`
  })
  validations.add(range('customerType'), list(`Lists!$A$2:$A$${activeTypes.length + 1}`, 'Customer Type'))
  validations.add(range('classification'), list(`Lists!$B$2:$B$${CLASSIFICATIONS.length + 1}`, 'Classification'))
  validations.add(range('status'), list(`Lists!$C$2:$C$${CUSTOMER_STATUSES.length + 1}`, 'Status'))
  const decimal = (min: number, max: number, title: string) => ({
    type: 'decimal' as const,
    operator: 'between' as const,
    allowBlank: true,
    formulae: [min, max],
    showErrorMessage: true,
    errorStyle: 'warning' as const,
    errorTitle: title,
    error: `Enter a number between ${min} and ${max}.`
  })
  validations.add(range('potentialScore'), decimal(0, 100, 'Potential Score'))
  validations.add(range('latitude'), decimal(-90, 90, 'Latitude'))
  validations.add(range('longitude'), decimal(-180, 180, 'Longitude'))

  const help = wb.addWorksheet('Instructions')
  help.columns = [
    { header: 'Column', width: 20 },
    { header: 'Required', width: 10 },
    { header: 'What to enter', width: 80 },
    { header: 'Example', width: 24 }
  ]
  for (const c of IMPORT_COLUMNS) help.addRow([c.header, c.required ? 'Yes' : 'No', c.description, c.example])
  styleHeader(help)
  help.addRow([])
  for (const line of [
    'Fill the "Customers" sheet: one row per outlet, starting on row 2. Do not rename the header row.',
    'Customer Code must be unique. A code that already exists in the app is either skipped or updated — you choose during import.',
    'When updating existing customers, empty cells never erase data that is already in the app.',
    'Arabic names and addresses are supported. Arabic digits (٠١٢٣) are converted automatically.',
    'Coordinates: decimal degrees (e.g. 30.0384, 31.2101). The app does not geocode addresses.',
    'Nothing is saved until you review the preview and click Import. A backup is made automatically before every import.'
  ]) {
    const r = help.addRow([line])
    help.mergeCells(`A${r.number}:D${r.number}`)
  }
  return wb
}

export function buildExportWorkbook(customers: Iterable<Customer>, filterDescription: string): { wb: ExcelJS.Workbook; count: number } {
  const wb = newWorkbook()
  const ws = wb.addWorksheet('Customers')
  ws.columns = [
    ...TEMPLATE_COLUMNS.map((c) => ({
      header: c.header,
      key: c.key,
      width: c.width,
      style: c.key === 'latitude' || c.key === 'longitude' ? { numFmt: '0.000000' } : c.key === 'customerCode' || c.key === 'phone' ? { numFmt: '@' } : {}
    })),
    { header: EXPORT_ONLY_HEADERS[0], key: 'territory', width: 22 },
    { header: EXPORT_ONLY_HEADERS[1], key: 'uid', width: 38 },
    { header: EXPORT_ONLY_HEADERS[2], key: 'createdAt', width: 22 },
    { header: EXPORT_ONLY_HEADERS[3], key: 'updatedAt', width: 22 }
  ]
  styleHeader(ws)
  let count = 0
  for (const c of customers) {
    ws.addRow({
      customerCode: c.customerCode,
      name: c.name,
      customerType: c.customerTypeName,
      classification: c.classification,
      potentialScore: c.potentialScore,
      status: c.status,
      address: c.address,
      governorate: c.governorate,
      district: c.district,
      latitude: c.latitude,
      longitude: c.longitude,
      phone: c.phone,
      notes: c.notes,
      territory: c.territoryName,
      uid: c.uid,
      createdAt: c.createdAt,
      updatedAt: c.updatedAt
    })
    count++
  }
  ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: ws.columnCount } }

  const info = wb.addWorksheet('Export Info')
  info.columns = [{ width: 22 }, { width: 80 }]
  info.addRows([
    ['Exported from', 'RTM Intelligence'],
    ['Exported at', new Date().toISOString()],
    ['Customers', count],
    ['Filter', filterDescription],
    ['Re-import', 'This file can be edited and imported again. Extra columns (territory, internal ID, dates) are ignored on import.']
  ])
  info.getColumn(1).font = { bold: true }
  return { wb, count }
}

/**
 * Error report: sheet 1 holds only the rows that were NOT imported, with the original
 * columns plus an "Import Errors" column, so it can be fixed and imported directly.
 */
export function buildErrorReportWorkbook(s: ImportSession): { wb: ExcelJS.Workbook; count: number } {
  const wb = newWorkbook()
  const fix = wb.addWorksheet('Customers to fix')
  const headers = [...s.headers]
  while (headers.length && !headers[headers.length - 1]) headers.pop()
  fix.addRow([...headers, ...ERROR_REPORT_HEADERS])
  styleHeader(fix)
  let count = 0
  for (const r of s.rows) {
    if (r.values) continue
    const errors = r.issues.filter((i) => i.severity === 'error').map((i) => (i.column ? `${i.column}: ${i.message}` : i.message))
    const cells = headers.map((_, i) => {
      const c = r.raw[i] ?? null
      return typeof c === 'number' ? c : rawToText(c)
    })
    const row = fix.addRow([...cells, errors.join(' | '), r.row])
    row.getCell(headers.length + 1).font = { color: { argb: 'FF9B1C1C' } }
    count++
  }
  headers.forEach((_, i) => (fix.getColumn(i + 1).width = 18))
  fix.getColumn(headers.length + 1).width = 70

  const all = wb.addWorksheet('Issues')
  all.columns = [
    { header: 'Excel Row', key: 'row', width: 10 },
    { header: 'Severity', key: 'severity', width: 10 },
    { header: 'Column', key: 'column', width: 18 },
    { header: 'Message', key: 'message', width: 90 }
  ]
  styleHeader(all)
  for (const r of s.rows) for (const i of r.issues) all.addRow(i)
  return { wb, count }
}
