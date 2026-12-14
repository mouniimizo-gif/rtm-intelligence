/**
 * Excel customer import: read → validate → preview (no database changes) → commit.
 *
 * Nothing is written until commit(), which first takes a safety backup and then applies
 * all valid rows in ONE transaction (all or nothing). Rows with errors are never imported.
 */
import { randomUUID } from 'node:crypto'
import ExcelJS from 'exceljs'
import type Database from 'better-sqlite3'
import { CLASSIFICATIONS, CUSTOMER_STATUSES, type CustomerStatus } from '@shared/constants'
import {
  coordinateWarnings,
  customerInputSchema,
  parseCoordinatePair,
  parseLooseNumber,
  type CustomerInput,
  type CustomerValues
} from '@shared/customerSchema'
import { IMPORT_COLUMNS, IMPORT_LIMITS, matchHeader, type ImportColumnKey } from '@shared/importColumns'
import { cleanText, codeKey, normalizeForSearch, toLatinDigits } from '@shared/text'
import type { DuplicateMode, ImportIssue, ImportPreview, ImportPreviewRow, ImportResult } from '@shared/types'
import { UserFacingError } from '../../errors'
import { buildSearchText, insertCustomerRow } from '../../db/repositories/customers'
import { cellToRaw, isBlank, rawToText, type RawCell } from './cells'

export interface ParsedRow {
  row: number
  /** Cell values in file column order (aligned with ImportSession.headers). */
  raw: RawCell[]
  values: CustomerValues | null
  /** False when the Status cell was empty (new customers then default to active; updates keep the old status). */
  statusProvided: boolean
  issues: ImportIssue[]
  existingId: number | null
  /** Cleaned customer code as typed (also for invalid rows), used for duplicate detection. */
  code: string | null
}

export interface ImportSession {
  token: string
  fileName: string
  sheetName: string
  createdAt: number
  headers: string[]
  rows: ParsedRow[]
  ignoredColumns: string[]
  missingOptionalColumns: string[]
  committed: boolean
}

const DATA_SHEET_SKIP = /^(instructions|lists|read ?me|issues|export info)$/i

export async function readWorkbook(buffer: Buffer): Promise<ExcelJS.Workbook> {
  if (buffer.length > IMPORT_LIMITS.maxFileBytes) {
    throw new UserFacingError('VALIDATION_ERROR', `The file is larger than ${IMPORT_LIMITS.maxFileBytes / 1024 / 1024} MB.`)
  }
  // .xlsx files are ZIP archives ("PK" signature). Old .xls files are not supported.
  if (buffer.length < 4 || buffer[0] !== 0x50 || buffer[1] !== 0x4b) {
    throw new UserFacingError(
      'VALIDATION_ERROR',
      'This is not an .xlsx file. In Excel, use File > Save As > "Excel Workbook (*.xlsx)" and try again.'
    )
  }
  const wb = new ExcelJS.Workbook()
  try {
    await wb.xlsx.load(buffer as unknown as ArrayBuffer)
  } catch {
    throw new UserFacingError('VALIDATION_ERROR', 'The Excel file could not be read. It may be damaged or password-protected.')
  }
  return wb
}

function pickSheet(wb: ExcelJS.Workbook): ExcelJS.Worksheet {
  const sheets = wb.worksheets.filter((s) => s.state !== 'hidden' && s.state !== 'veryHidden')
  const sheet =
    sheets.find((s) => /customers/i.test(s.name)) ?? sheets.find((s) => !DATA_SHEET_SKIP.test(s.name.trim())) ?? sheets[0]
  if (!sheet) throw new UserFacingError('VALIDATION_ERROR', 'The workbook has no worksheets.')
  return sheet
}

function rowCells(sheet: ExcelJS.Worksheet, rowNumber: number, columnCount: number): RawCell[] {
  const r = sheet.getRow(rowNumber)
  const out: RawCell[] = []
  for (let c = 1; c <= columnCount; c++) out.push(cellToRaw(r.getCell(c).value))
  return out
}

interface HeaderMap {
  headerRow: number
  headers: string[]
  columns: Partial<Record<ImportColumnKey, number>>
  ignored: string[]
}

function findHeader(sheet: ExcelJS.Worksheet): HeaderMap {
  const columnCount = Math.min(sheet.columnCount, 200)
  let best: HeaderMap | null = null
  let bestScore = 0
  for (let r = 1; r <= Math.min(10, sheet.rowCount); r++) {
    const headers = rowCells(sheet, r, columnCount).map((c) => cleanText(rawToText(c as RawCell) ?? ''))
    const columns: HeaderMap['columns'] = {}
    const ignored: string[] = []
    let score = 0
    headers.forEach((h, i) => {
      if (!h) return
      const key = matchHeader(h)
      if (key === 'export-only') return
      if (key === null) {
        ignored.push(h)
        return
      }
      if (columns[key] !== undefined) {
        throw new UserFacingError('VALIDATION_ERROR', `The column "${h}" appears more than once in the header row (row ${r}). Remove the extra column.`)
      }
      columns[key] = i
      score++
    })
    if (score > bestScore) {
      bestScore = score
      best = { headerRow: r, headers, columns, ignored }
    }
  }
  if (!best || bestScore < 2) {
    throw new UserFacingError(
      'VALIDATION_ERROR',
      `No customer header row was found on sheet "${sheet.name}". The first row should contain column names such as "Customer Code", "Customer Name" and "Customer Type". Download the template to see the expected layout.`
    )
  }
  const missing = IMPORT_COLUMNS.filter((c) => c.required && best.columns[c.key] === undefined).map((c) => c.header)
  if (missing.length) {
    throw new UserFacingError(
      'VALIDATION_ERROR',
      `Required column${missing.length > 1 ? 's are' : ' is'} missing: ${missing.join(', ')}. Download the template to see the expected layout.`
    )
  }
  return best
}

interface TypeRef { id: number; name: string; isActive: boolean }

function loadTypes(db: Database.Database): { lookup: Map<string, TypeRef>; activeNames: string[] } {
  const rows = db.prepare('SELECT id, code, name, is_active FROM customer_types ORDER BY sort_order').all() as {
    id: number
    code: string
    name: string
    is_active: number
  }[]
  const lookup = new Map<string, TypeRef>()
  for (const r of rows) {
    const ref = { id: r.id, name: r.name, isActive: r.is_active === 1 }
    lookup.set(normalizeForSearch(r.name), ref)
    lookup.set(normalizeForSearch(r.code), ref)
  }
  return { lookup, activeNames: rows.filter((r) => r.is_active === 1).map((r) => r.name) }
}

const FIELD_COLUMN: Record<string, ImportColumnKey> = {
  customerCode: 'customerCode',
  name: 'name',
  customerTypeId: 'customerType',
  classification: 'classification',
  potentialScore: 'potentialScore',
  status: 'status',
  address: 'address',
  governorate: 'governorate',
  district: 'district',
  latitude: 'latitude',
  longitude: 'longitude',
  phone: 'phone',
  notes: 'notes'
}

const headerOf = (key: ImportColumnKey) => IMPORT_COLUMNS.find((c) => c.key === key)?.header ?? key

/** Parses and validates a workbook. Reads the database (types, existing codes) but never writes to it. */
export function parseCustomerWorkbook(db: Database.Database, wb: ExcelJS.Workbook, fileName: string): ImportSession {
  const sheet = pickSheet(wb)
  const hdr = findHeader(sheet)
  const columnCount = hdr.headers.length
  const types = loadTypes(db)
  const col = hdr.columns
  const usingCoordinatesColumn = col.coordinates !== undefined
  const coordColumn = (k: 'latitude' | 'longitude'): ImportColumnKey =>
    col[k] === undefined && usingCoordinatesColumn ? 'coordinates' : k

  const rows: ParsedRow[] = []
  const lastRow = sheet.rowCount
  for (let r = hdr.headerRow + 1; r <= lastRow; r++) {
    const raw = rowCells(sheet, r, columnCount)
    if (raw.every(isBlank)) continue
    if (rows.length >= IMPORT_LIMITS.maxRows) {
      throw new UserFacingError('VALIDATION_ERROR', `The file has more than ${IMPORT_LIMITS.maxRows.toLocaleString('en-US')} customer rows. Split it into smaller files.`)
    }

    const issues: ImportIssue[] = []
    const errorColumns = new Set<string>()
    const addIssue = (key: ImportColumnKey | null, severity: ImportIssue['severity'], message: string) => {
      const column = key ? headerOf(key) : null
      if (severity === 'error') {
        if (column && errorColumns.has(column)) return // one error per column is enough
        if (column) errorColumns.add(column)
      }
      issues.push({ row: r, column, severity, message })
    }
    const cell = (key: ImportColumnKey): RawCell => (col[key] === undefined ? null : raw[col[key]])
    const text = (key: ImportColumnKey): string | null => {
      const c = cell(key)
      if (c !== null && typeof c === 'object') {
        addIssue(key, 'error', `Cell contains an Excel error (${c.excelError})`)
        return null
      }
      const t = rawToText(c)
      return t === null || cleanText(t) === '' ? null : t
    }
    const num = (key: ImportColumnKey, allowPercent = false): number | null => {
      const c = cell(key)
      if (c !== null && typeof c === 'object') {
        addIssue(key, 'error', `Cell contains an Excel error (${c.excelError})`)
        return null
      }
      const n = parseLooseNumber(c, allowPercent)
      if (n === undefined) return null
      if (Number.isNaN(n)) {
        addIssue(key, 'error', `"${rawToText(c)}" is not a number`)
        return null
      }
      return n
    }

    // Customer type: by name or code, ignoring case and Arabic spelling variants.
    let customerTypeId = 0
    const typeText = text('customerType')
    if (typeText) {
      const t = types.lookup.get(normalizeForSearch(typeText))
      if (!t) addIssue('customerType', 'error', `Unknown customer type "${cleanText(typeText)}". Use one of: ${types.activeNames.join(', ')}`)
      else if (!t.isActive) addIssue('customerType', 'error', `Customer type "${t.name}" is deactivated`)
      else customerTypeId = t.id
    } else {
      addIssue('customerType', 'error', 'Customer type is required')
    }

    let classification: CustomerInput['classification'] = null
    const classText = text('classification')
    if (classText) {
      const c = cleanText(classText).toUpperCase()
      if ((CLASSIFICATIONS as readonly string[]).includes(c)) classification = c as (typeof CLASSIFICATIONS)[number]
      else addIssue('classification', 'error', `Classification "${cleanText(classText)}" must be A, B or C`)
    }

    let status: CustomerStatus = 'active'
    const statusText = text('status')
    const statusProvided = statusText !== null
    if (statusText) {
      const s = cleanText(statusText).toLowerCase()
      if ((CUSTOMER_STATUSES as readonly string[]).includes(s)) status = s as CustomerStatus
      else addIssue('status', 'error', `Status "${cleanText(statusText)}" must be one of: ${CUSTOMER_STATUSES.join(', ')}`)
    }

    let latitude = col.latitude !== undefined ? num('latitude') : null
    let longitude = col.longitude !== undefined ? num('longitude') : null
    if (latitude === null && longitude === null && usingCoordinatesColumn) {
      const pairCell = cell('coordinates')
      const pair = parseCoordinatePair(pairCell !== null && typeof pairCell === 'object' ? null : pairCell)
      if (pair === null) addIssue('coordinates', 'error', `Could not read "${rawToText(pairCell as RawCell)}" as "latitude, longitude"`)
      else if (pair) ({ lat: latitude, lng: longitude } = pair)
    }

    let phone = text('phone')
    const phoneCell = cell('phone')
    if (typeof phoneCell === 'number' && /^1\d{9}$/.test(String(phoneCell))) {
      // Egyptian mobile typed as a number in Excel loses its leading 0 (01001234567 → 1001234567).
      phone = `0${phoneCell}`
      addIssue('phone', 'warning', `Phone was stored as a number in Excel; the leading 0 was restored (${phone})`)
    }

    const candidate: CustomerInput = {
      customerCode: text('customerCode') ?? '',
      name: text('name') ?? '',
      customerTypeId,
      classification,
      potentialScore: num('potentialScore', true),
      status,
      address: text('address'),
      governorate: text('governorate'),
      district: text('district'),
      latitude,
      longitude,
      phone,
      notes: text('notes')
    }

    let values: CustomerValues | null = null
    const parsed = customerInputSchema.safeParse(candidate)
    if (parsed.success) {
      values = parsed.data
    } else {
      for (const i of parsed.error.issues) {
        const field = String(i.path[0] ?? '')
        let key = FIELD_COLUMN[field] ?? null
        if (key === 'latitude' || key === 'longitude') key = coordColumn(key)
        if (field === 'customerTypeId' && errorColumns.has(headerOf('customerType'))) continue
        addIssue(key, 'error', i.message)
      }
    }
    if (issues.some((i) => i.severity === 'error')) values = null
    if (values) {
      for (const w of coordinateWarnings(values.latitude, values.longitude)) addIssue(coordColumn('latitude'), 'warning', w)
    }

    const code = cleanText(toLatinDigits(candidate.customerCode)) || null
    rows.push({ row: r, raw, values, statusProvided, issues, existingId: null, code })
  }

  if (rows.length === 0) {
    throw new UserFacingError('VALIDATION_ERROR', `Sheet "${sheet.name}" has a header row but no customer rows.`)
  }

  markDuplicateCodes(rows)
  markExisting(db, rows)
  markPossibleDuplicates(db, rows)

  return {
    token: randomUUID(),
    fileName,
    sheetName: sheet.name,
    createdAt: Date.now(),
    headers: hdr.headers,
    rows,
    ignoredColumns: hdr.ignored,
    missingOptionalColumns: IMPORT_COLUMNS.filter(
      (c) => !c.required && !c.importOnly && hdr.columns[c.key] === undefined &&
        !((c.key === 'latitude' || c.key === 'longitude') && usingCoordinatesColumn)
    ).map((c) => c.header),
    committed: false
  }
}

/** The same code twice in one file is ambiguous: every copy is rejected so the user decides. */
function markDuplicateCodes(rows: ParsedRow[]): void {
  const byCode = new Map<string, ParsedRow[]>()
  for (const r of rows) {
    if (!r.code) continue
    const k = codeKey(r.code)
    byCode.set(k, [...(byCode.get(k) ?? []), r])
  }
  for (const group of byCode.values()) {
    if (group.length < 2) continue
    const list = group.map((g) => g.row)
    const shown = list.length > 6 ? `${list.slice(0, 6).join(', ')} …` : list.join(', ')
    for (const r of group) {
      r.issues.push({
        row: r.row,
        column: headerOf('customerCode'),
        severity: 'error',
        message: `Customer code appears ${group.length} times in this file (rows ${shown}). Keep one row per code.`
      })
      r.values = null
    }
  }
}

function markExisting(db: Database.Database, rows: ParsedRow[]): void {
  const existing = new Map<string, number>()
  for (const r of db.prepare('SELECT id, customer_code FROM customers').iterate() as Iterable<{ id: number; customer_code: string }>) {
    existing.set(codeKey(r.customer_code), r.id)
  }
  for (const r of rows) if (r.values) r.existingId = existing.get(codeKey(r.values.customerCode)) ?? null
}

/** Warns when two different codes share the same name and (≈11 m) location: often the same outlet entered twice. */
function markPossibleDuplicates(db: Database.Database, rows: ParsedRow[]): void {
  const key = (name: string, lat: number, lng: number) => `${normalizeForSearch(name)}|${lat.toFixed(4)},${lng.toFixed(4)}`
  const inDb = new Map<string, string>()
  for (const c of db
    .prepare('SELECT customer_code, name, latitude, longitude FROM customers WHERE latitude IS NOT NULL')
    .iterate() as Iterable<{ customer_code: string; name: string; latitude: number; longitude: number }>) {
    inDb.set(key(c.name, c.latitude, c.longitude), c.customer_code)
  }
  const inFile = new Map<string, ParsedRow>()
  for (const r of rows) {
    const v = r.values
    if (!v || v.latitude === null || v.longitude === null) continue
    const k = key(v.name, v.latitude, v.longitude)
    const dbCode = inDb.get(k)
    if (dbCode && codeKey(dbCode) !== codeKey(v.customerCode)) {
      r.issues.push({ row: r.row, column: headerOf('customerCode'), severity: 'warning', message: `Possible duplicate of existing customer ${dbCode} (same name and location)` })
    }
    const first = inFile.get(k)
    if (first && first.values && codeKey(first.values.customerCode) !== codeKey(v.customerCode)) {
      r.issues.push({ row: r.row, column: headerOf('customerCode'), severity: 'warning', message: `Possible duplicate of row ${first.row} (same name and location, different code)` })
    } else if (!first) {
      inFile.set(k, r)
    }
  }
}

export function buildPreview(s: ImportSession): ImportPreview {
  const issues = s.rows.flatMap((r) => r.issues).sort((a, b) => a.row - b.row || (a.severity === 'error' ? -1 : 1))
  const valid = s.rows.filter((r) => r.values)
  const cellText = (r: ParsedRow, key: ImportColumnKey, hdrIndex = -1) => {
    const idx = hdrIndex >= 0 ? hdrIndex : s.headers.findIndex((h) => matchHeader(h) === key)
    return idx >= 0 ? cleanText(rawToText(r.raw[idx] ?? null) ?? '') : ''
  }
  const sample: ImportPreviewRow[] = s.rows.slice(0, IMPORT_LIMITS.sampleRows).map((r) => ({
    row: r.row,
    customerCode: r.values?.customerCode ?? cellText(r, 'customerCode'),
    name: r.values?.name ?? cellText(r, 'name'),
    customerType: cellText(r, 'customerType'),
    classification: r.values?.classification ?? cellText(r, 'classification'),
    governorate: r.values?.governorate ?? cellText(r, 'governorate'),
    district: r.values?.district ?? cellText(r, 'district'),
    latitude: r.values?.latitude ?? null,
    longitude: r.values?.longitude ?? null,
    action: !r.values ? 'error' : r.existingId !== null ? 'existing' : 'new',
    hasWarning: r.issues.some((i) => i.severity === 'warning')
  }))
  return {
    token: s.token,
    fileName: s.fileName,
    sheetName: s.sheetName,
    totalRows: s.rows.length,
    newRows: valid.filter((r) => r.existingId === null).length,
    existingRows: valid.filter((r) => r.existingId !== null).length,
    errorRows: s.rows.length - valid.length,
    warningRows: s.rows.filter((r) => r.values && r.issues.some((i) => i.severity === 'warning')).length,
    ignoredColumns: s.ignoredColumns,
    missingOptionalColumns: s.missingOptionalColumns,
    issues: issues.slice(0, IMPORT_LIMITS.maxIssuesShown),
    totalIssues: issues.length,
    sample
  }
}

/**
 * Applies the valid rows in one transaction. `takeBackup` runs first; if it fails,
 * nothing is imported.
 *  - skip:   existing codes are left exactly as they are.
 *  - update: existing codes get the file's values; EMPTY cells never erase existing data.
 */
export function commitImport(
  db: Database.Database,
  s: ImportSession,
  mode: DuplicateMode,
  takeBackup: () => { fileName: string }
): ImportResult {
  if (s.committed) throw new UserFacingError('CONFLICT', 'This file has already been imported. Choose the file again to import it again.')
  const valid = s.rows.filter((r) => r.values)
  if (valid.length === 0) throw new UserFacingError('VALIDATION_ERROR', 'There are no valid rows to import. Fix the errors and try again.')

  const backup = takeBackup()
  const findId = db.prepare('SELECT id FROM customers WHERE customer_code = ?')
  const update = db.prepare(
    `UPDATE customers SET
       name = @name, customer_type_id = @customerTypeId,
       classification = COALESCE(@classification, classification),
       potential_score = COALESCE(@potentialScore, potential_score),
       status = COALESCE(@status, status),
       address = COALESCE(@address, address),
       governorate = COALESCE(@governorate, governorate),
       district = COALESCE(@district, district),
       latitude = CASE WHEN @latitude IS NULL THEN latitude ELSE @latitude END,
       longitude = CASE WHEN @latitude IS NULL THEN longitude ELSE @longitude END,
       phone = COALESCE(@phone, phone),
       notes = COALESCE(@notes, notes)
     WHERE id = @id`
  )
  const readBack = db.prepare('SELECT customer_code, name, address, governorate, district, phone FROM customers WHERE id = ?')
  const setSearch = db.prepare('UPDATE customers SET search_text = ? WHERE id = ?')

  let inserted = 0
  let updated = 0
  let skippedExisting = 0
  const run = db.transaction(() => {
    for (const r of valid) {
      const v = r.values as CustomerValues
      // Re-checked here: the database may have changed since the preview.
      const existing = findId.get(v.customerCode) as { id: number } | undefined
      if (!existing) {
        insertCustomerRow(db, v)
        inserted++
      } else if (mode === 'skip') {
        skippedExisting++
      } else {
        update.run({ ...v, status: r.statusProvided ? v.status : null, id: existing.id })
        const b = readBack.get(existing.id) as { customer_code: string; name: string; address: string | null; governorate: string | null; district: string | null; phone: string | null }
        setSearch.run(buildSearchText({ customerCode: b.customer_code, name: b.name, address: b.address, governorate: b.governorate, district: b.district, phone: b.phone }), existing.id)
        updated++
      }
    }
    const info = db
      .prepare(
        `INSERT INTO import_batches (file_name, duplicate_mode, total_rows, inserted, updated, skipped_existing, error_rows, backup_file)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(s.fileName, mode, s.rows.length, inserted, updated, skippedExisting, s.rows.length - valid.length, backup.fileName)
    return Number(info.lastInsertRowid)
  })
  const batchId = run()
  s.committed = true
  return { batchId, inserted, updated, skippedExisting, errorRows: s.rows.length - valid.length, backupFileName: backup.fileName }
}
