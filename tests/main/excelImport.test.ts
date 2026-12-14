import fs from 'node:fs'
import path from 'node:path'
import ExcelJS from 'exceljs'
import { describe, expect, it } from 'vitest'
import type Database from 'better-sqlite3'
import { CustomerExcelService } from '../../src/main/services/excel/service'
import { listBackups } from '../../src/main/services/backup'
import { listCustomers } from '../../src/main/db/repositories/customers'
import { updateCustomerType } from '../../src/main/db/repositories/customerTypes'
import { freshDb, tempDir } from './helpers'

const HEADERS = ['Customer Code', 'Customer Name', 'Customer Type', 'Classification', 'Potential Score', 'Status', 'Address', 'Governorate', 'District', 'Latitude', 'Longitude', 'Phone', 'Notes']

async function writeXlsx(dir: string, name: string, rows: unknown[][], opts: { headers?: string[]; sheet?: string; leadingRows?: unknown[][] } = {}): Promise<string> {
  const wb = new ExcelJS.Workbook()
  const ws = wb.addWorksheet(opts.sheet ?? 'Sheet1')
  for (const r of opts.leadingRows ?? []) ws.addRow(r)
  ws.addRow(opts.headers ?? HEADERS)
  for (const r of rows) ws.addRow(r)
  const file = path.join(dir, name)
  await wb.xlsx.writeFile(file)
  return file
}

async function readSheet(file: string, sheet: number | string = 1): Promise<unknown[][]> {
  const wb = new ExcelJS.Workbook()
  await wb.xlsx.readFile(file)
  const ws = typeof sheet === 'number' ? wb.worksheets[sheet - 1] : wb.getWorksheet(sheet)!
  const out: unknown[][] = []
  ws.eachRow((row) => out.push((row.values as unknown[]).slice(1)))
  return out
}

function setup(): { db: Database.Database; svc: CustomerExcelService; dir: string; backupDir: string } {
  const db = freshDb()
  const dir = tempDir()
  const backupDir = path.join(dir, 'backups')
  return { db, svc: new CustomerExcelService(db, backupDir), dir, backupDir }
}

const row = (code: string, name: string, extra: Partial<Record<number, unknown>> = {}) => {
  const r: unknown[] = [code, name, 'Kiosk', 'B', 50, 'active', 'Street 1', 'Cairo', 'Maadi', 29.96, 31.25, '01001234567', null]
  for (const [i, v] of Object.entries(extra)) r[Number(i)] = v
  return r
}

describe('Excel import', () => {
  it('previews without writing anything, then imports valid rows with a backup first', async () => {
    const { db, svc, dir, backupDir } = setup()
    const file = await writeXlsx(dir, 'outlets.xlsx', [
      row('CAI-1', 'سوبر ماركت الأمل'),
      row('CAI-2', 'Cafe Riche', { 2: 'cafe', 3: 'a', 5: 'Prospect' }),
      row('CAI-3', 'Bad type', { 2: 'Hypermarket' }),
      row('CAI-4', 'Bad class', { 3: 'D' }),
      row('CAI-5', 'Half coords', { 10: null }),
      row('', 'No code'),
      [' ', null, '  '], // blank row (only spaces) – ignored
      row('CAI-6', 'Bad number', { 9: 'north' })
    ])
    const p = await svc.previewFile(file)
    expect(p).toMatchObject({ fileName: 'outlets.xlsx', totalRows: 7, newRows: 2, existingRows: 0, errorRows: 5 })
    expect(listCustomers(db).total).toBe(0) // nothing written yet
    expect(listBackups(backupDir)).toHaveLength(0)
    const msgs = p.issues.map((i) => `${i.row}|${i.column}|${i.message}`)
    expect(msgs).toEqual(expect.arrayContaining([
      expect.stringMatching(/^4\|Customer Type\|Unknown customer type "Hypermarket"/),
      expect.stringMatching(/^5\|Classification\|.*must be A, B or C/),
      expect.stringMatching(/^6\|Longitude\|Enter both latitude and longitude/),
      expect.stringMatching(/^7\|Customer Code\|Customer code is required/),
      expect.stringMatching(/^9\|Latitude\|"north" is not a number/)
    ]))

    const result = svc.commit(p.token, 'skip')
    expect(result).toMatchObject({ inserted: 2, updated: 0, skippedExisting: 0, errorRows: 5 })
    expect(result.backupFileName).toContain('pre-import')
    expect(listBackups(backupDir)).toHaveLength(1)
    const rows = listCustomers(db).rows
    expect(rows.map((r) => [r.customerCode, r.name, r.customerTypeName, r.classification, r.status])).toEqual([
      ['CAI-1', 'سوبر ماركت الأمل', 'Kiosk', 'B', 'active'],
      ['CAI-2', 'Cafe Riche', 'Cafe', 'A', 'prospect']
    ])
    expect(svc.listBatches()[0]).toMatchObject({ fileName: 'outlets.xlsx', inserted: 2, errorRows: 5, duplicateMode: 'skip' })
    // The same preview cannot be imported twice.
    expect(() => svc.commit(p.token, 'skip')).toThrow(/already been imported/)
  })

  it('rejects every copy of a code that appears twice in the file', async () => {
    const { svc, dir } = setup()
    const file = await writeXlsx(dir, 'dups.xlsx', [row('X-1', 'A'), row('x-1', 'B'), row('X-2', 'C')])
    const p = await svc.previewFile(file)
    expect(p).toMatchObject({ newRows: 1, errorRows: 2 })
    expect(p.issues.filter((i) => /appears 2 times/.test(i.message)).map((i) => i.row)).toEqual([2, 3])
  })

  it('skips or updates existing codes; in update mode empty cells keep current values', async () => {
    const { db, svc, dir } = setup()
    const first = await svc.previewFile(await writeXlsx(dir, 'a.xlsx', [row('E-1', 'Original', { 12: 'keep me' })]))
    svc.commit(first.token, 'skip')

    const second = await writeXlsx(dir, 'b.xlsx', [row('e-1', 'Renamed', { 3: null, 4: null, 5: null, 6: null, 9: null, 10: null, 12: null }), row('E-2', 'New one')])
    const skip = await svc.previewFile(second)
    expect(skip).toMatchObject({ newRows: 1, existingRows: 1 })
    expect(svc.commit(skip.token, 'skip')).toMatchObject({ inserted: 1, skippedExisting: 1, updated: 0 })
    expect(listCustomers(db, { search: 'E-1' }).rows[0].name).toBe('Original')

    const upd = await svc.previewFile(second)
    expect(svc.commit(upd.token, 'update')).toMatchObject({ inserted: 0, updated: 2 })
    const e1 = listCustomers(db, { search: 'E-1' }).rows[0]
    expect(e1).toMatchObject({ customerCode: 'E-1', name: 'Renamed', classification: 'B', potentialScore: 50, status: 'active', address: 'Street 1', latitude: 29.96, notes: 'keep me' })
    // search index follows the new name
    expect(listCustomers(db, { search: 'renamed' }).total).toBe(1)
  })

  it('understands Arabic headers and digits, a "Coordinates" column, header on a later row, and restores phone zeros', async () => {
    const { db, svc, dir } = setup()
    const file = await writeXlsx(
      dir,
      'arabic.xlsx',
      [['ك-١', 'كشك النور', 'كشك'.length ? 'Kiosk' : '', '٣٠٫٠٤٤٤, ٣١٫٢٣٥٧', 1001234567, 'الجيزة']],
      { headers: ['كود العميل', 'اسم العميل', 'نوع العميل', 'Coordinates', 'Mobile', 'المحافظة'], leadingRows: [['Outlet list Dec 2026']] }
    )
    const p = await svc.previewFile(file)
    expect(p).toMatchObject({ totalRows: 1, newRows: 1, errorRows: 0, warningRows: 1 })
    expect(p.issues[0].message).toMatch(/leading 0 was restored/)
    svc.commit(p.token, 'skip')
    expect(listCustomers(db).rows[0]).toMatchObject({ customerCode: 'ك-1', name: 'كشك النور', latitude: 30.0444, longitude: 31.2357, phone: '01001234567', governorate: 'الجيزة' })
  })

  it('warns (but imports) for locations outside Egypt and possible duplicate outlets', async () => {
    const { svc, dir } = setup()
    const p0 = await svc.previewFile(await writeXlsx(dir, 'base.xlsx', [row('D-1', 'Kiosk Salam')]))
    svc.commit(p0.token, 'skip')
    const p = await svc.previewFile(await writeXlsx(dir, 'w.xlsx', [
      row('D-2', 'kiosk  salam'), // same name + location as D-1
      row('P-1', 'Paris shop', { 9: 48.85, 10: 2.35 }),
      row('S-1', 'Swapped', { 9: 32.5, 10: 29.9 })
    ]))
    expect(p.errorRows).toBe(0)
    expect(p.warningRows).toBe(3)
    expect(p.issues.map((i) => i.message)).toEqual(expect.arrayContaining([
      'Possible duplicate of existing customer D-1 (same name and location)',
      'Location is outside Egypt',
      expect.stringMatching(/swapped/)
    ]))
  })

  it('rejects deactivated types, and gives clear errors for bad files', async () => {
    const { db, svc, dir } = setup()
    const cafe = (db.prepare("SELECT id FROM customer_types WHERE code='CAFE'").get() as { id: number }).id
    updateCustomerType(db, { id: cafe, isActive: false })
    const p = await svc.previewFile(await writeXlsx(dir, 't.xlsx', [row('T-1', 'x', { 2: 'Cafe' })]))
    expect(p.issues[0].message).toMatch(/deactivated/)

    const xls = path.join(dir, 'old.xls')
    fs.writeFileSync(xls, Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0, 0, 0, 0]))
    await expect(svc.previewFile(xls)).rejects.toThrow(/not an .xlsx file/)

    const noHeader = await writeXlsx(dir, 'nh.xlsx', [[1, 2, 3]], { headers: ['foo', 'bar', 'baz'] })
    await expect(svc.previewFile(noHeader)).rejects.toThrow(/No customer header row/)

    const missing = await writeXlsx(dir, 'm.xlsx', [['a', 'b']], { headers: ['Customer Code', 'Customer Name', 'Governorate'] })
    await expect(svc.previewFile(missing)).rejects.toThrow(/Required column is missing: Customer Type/)

    const empty = await writeXlsx(dir, 'e.xlsx', [])
    await expect(svc.previewFile(empty)).rejects.toThrow(/no customer rows/)
  })

  it('lists unrecognised columns as ignored and never imports when nothing is valid', async () => {
    const { svc, dir } = setup()
    const p = await svc.previewFile(await writeXlsx(dir, 'x.xlsx', [['', 'n', 'Kiosk', 'zzz']], { headers: ['Customer Code', 'Customer Name', 'Customer Type', 'Salesman'] }))
    expect(p.ignoredColumns).toEqual(['Salesman'])
    expect(() => svc.commit(p.token, 'skip')).toThrow(/no valid rows/)
  })

  it('writes an error report whose first sheet can be fixed and imported directly', async () => {
    const { db, svc, dir } = setup()
    const p = await svc.previewFile(await writeXlsx(dir, 'r.xlsx', [row('R-1', 'Good'), row('R-2', 'Bad', { 2: 'Spaceship' })]))
    const reportPath = path.join(dir, 'report.xlsx')
    expect(await svc.writeErrorReport(p.token, reportPath)).toBe(1)
    const fix = await readSheet(reportPath, 1)
    expect(fix[0]).toEqual([...HEADERS, 'Import Errors', 'Excel Row'])
    expect(fix[1][0]).toBe('R-2')
    expect(String(fix[1][13])).toMatch(/Customer Type: Unknown customer type "Spaceship"/)
    expect(fix[1][14]).toBe(3)

    // The user fixes the type in the report and imports the report itself.
    const wb = new ExcelJS.Workbook()
    await wb.xlsx.readFile(reportPath)
    wb.worksheets[0].getCell('C2').value = 'Grocery'
    await wb.xlsx.writeFile(reportPath)
    const again = await svc.previewFile(reportPath)
    expect(again).toMatchObject({ newRows: 1, errorRows: 0, ignoredColumns: [] })
    svc.commit(again.token, 'skip')
    expect(listCustomers(db, { search: 'R-2' }).rows[0].customerTypeName).toBe('Grocery')
  })
})

describe('Excel template and export', () => {
  it('template has the right headers, lists and drop-downs, and a filled template imports cleanly', async () => {
    const { db, svc, dir } = setup()
    const file = path.join(dir, 'template.xlsx')
    await svc.writeTemplate(file)
    const wb = new ExcelJS.Workbook()
    await wb.xlsx.readFile(file)
    expect(wb.worksheets.map((w) => w.name)).toEqual(['Customers', 'Lists', 'Instructions'])
    const ws = wb.getWorksheet('Customers')!
    expect((ws.getRow(1).values as unknown[]).slice(1, 4)).toEqual(['Customer Code *', 'Customer Name *', 'Customer Type *'])
    expect(ws.rowCount).toBe(1) // no example rows that could be imported by mistake
    const lists = await readSheet(file, 'Lists')
    expect(lists.slice(1).map((r) => r[0])).toEqual(['Kiosk', 'Grocery', 'Supermarket', 'Convenience Store', 'HORECA', 'Restaurant', 'Cafe', 'Other'])

    ws.addRow(['N-001', 'بقالة الخير', 'Grocery', 'C', 20, null, null, 'Alexandria', null, 31.2001, 29.9187, '0123456789', null])
    await wb.xlsx.writeFile(file)
    const p = await svc.previewFile(file)
    expect(p).toMatchObject({ sheetName: 'Customers', newRows: 1, errorRows: 0, warningRows: 0, missingOptionalColumns: [] })
    svc.commit(p.token, 'skip')
    expect(listCustomers(db).rows[0]).toMatchObject({ customerCode: 'N-001', status: 'active', governorate: 'Alexandria' })
  })

  it('exports filtered customers, and the export can be re-imported (round trip)', async () => {
    const { db, svc, dir } = setup()
    const p = await svc.previewFile(await writeXlsx(dir, 'src.xlsx', [
      row('Z-1', 'مخبز الفردوس', { 6: 'شارع ٩، المعادي\nالدور الأول' }),
      row('Z-2', 'Second', { 7: 'Giza' }),
      row('Z-3', 'No coords', { 9: null, 10: null, 3: null })
    ]))
    svc.commit(p.token, 'skip')

    const out = path.join(dir, 'export.xlsx')
    expect(await svc.writeExport({ governorate: 'Cairo' }, out)).toBe(2)
    const rows = await readSheet(out, 'Customers')
    expect(rows[0].slice(0, 3)).toEqual(['Customer Code', 'Customer Name', 'Customer Type'])
    expect(rows[0].slice(13)).toEqual(['Territory (active plan)', 'Internal ID', 'Created At', 'Updated At'])
    expect(rows.slice(1).map((r) => r[0])).toEqual(['Z-1', 'Z-3'])
    const info = await readSheet(out, 'Export Info')
    expect(info.find((r) => r[0] === 'Filter')?.[1]).toBe('Governorate: Cairo')

    // Re-import into a new, empty database: identical customers come back.
    const fresh = setup()
    const back = await fresh.svc.previewFile(out)
    expect(back).toMatchObject({ newRows: 2, errorRows: 0, ignoredColumns: [] })
    fresh.svc.commit(back.token, 'skip')
    const strip = (c: ReturnType<typeof listCustomers>['rows'][number]) => ({ ...c, id: 0, uid: '', createdAt: '', updatedAt: '' })
    expect(listCustomers(fresh.db, {}).rows.map(strip)).toEqual(listCustomers(db, { governorate: 'Cairo' }).rows.map(strip))
  })

  it('imports 10,000 rows in one go', async () => {
    const { db, svc, dir } = setup()
    const rows = Array.from({ length: 10_000 }, (_, i) => row(`BULK-${i}`, i % 2 ? `Outlet ${i}` : `كشك ${i}`, { 9: 30 + (i % 500) / 10000, 10: 31 + (i % 300) / 10000 }))
    const file = await writeXlsx(dir, 'bulk.xlsx', rows)
    const t0 = performance.now()
    const p = await svc.previewFile(file)
    expect(p).toMatchObject({ totalRows: 10_000, newRows: 10_000, errorRows: 0 })
    expect(svc.commit(p.token, 'skip').inserted).toBe(10_000)
    expect(listCustomers(db).total).toBe(10_000)
    console.log(`10,000-row import: ${Math.round(performance.now() - t0)} ms`)
  }, 60_000)
})
