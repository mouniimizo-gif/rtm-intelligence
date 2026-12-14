/**
 * File-level Excel operations (no dialogs, so they can be tested directly).
 * The IPC handlers show the Open/Save dialogs and call these with the chosen paths.
 */
import fs from 'node:fs'
import path from 'node:path'
import type Database from 'better-sqlite3'
import type { CustomerFilter, DuplicateMode, ImportBatch, ImportPreview, ImportResult } from '@shared/types'
import { iterateCustomers } from '../../db/repositories/customers'
import { listCustomerTypes } from '../../db/repositories/customerTypes'
import { createBackup } from '../backup'
import { buildPreview, commitImport, parseCustomerWorkbook, readWorkbook } from './customerImport'
import { ImportSessionStore } from './sessions'
import { buildErrorReportWorkbook, buildExportWorkbook, buildTemplateWorkbook, toBuffer } from './workbooks'

/** Writes via a temporary file and rename, so a failure never leaves a half-written file behind. */
async function writeFileSafely(filePath: string, data: Buffer): Promise<void> {
  const tmp = `${filePath}.${process.pid}.tmp`
  await fs.promises.writeFile(tmp, data)
  await fs.promises.rename(tmp, filePath)
}

export class CustomerExcelService {
  readonly sessions = new ImportSessionStore()

  constructor(
    private readonly db: Database.Database,
    private readonly backupDir: string
  ) {}

  async writeTemplate(filePath: string): Promise<void> {
    await writeFileSafely(filePath, await toBuffer(buildTemplateWorkbook(listCustomerTypes(this.db))))
  }

  async previewFile(filePath: string): Promise<ImportPreview> {
    const buffer = await fs.promises.readFile(filePath)
    const wb = await readWorkbook(buffer)
    const session = parseCustomerWorkbook(this.db, wb, path.basename(filePath))
    this.sessions.add(session)
    return buildPreview(session)
  }

  commit(token: string, mode: DuplicateMode): ImportResult {
    const session = this.sessions.get(token)
    return commitImport(this.db, session, mode, () => createBackup(this.db, this.backupDir, 'pre-import'))
  }

  async writeErrorReport(token: string, filePath: string): Promise<number> {
    const { wb, count } = buildErrorReportWorkbook(this.sessions.get(token))
    await writeFileSafely(filePath, await toBuffer(wb))
    return count
  }

  discard(token: string): void {
    this.sessions.delete(token)
  }

  async writeExport(filter: CustomerFilter, filePath: string): Promise<number> {
    const { wb, count } = buildExportWorkbook(iterateCustomers(this.db, filter), this.describeFilter(filter))
    await writeFileSafely(filePath, await toBuffer(wb))
    return count
  }

  listBatches(): ImportBatch[] {
    const rows = this.db
      .prepare(
        `SELECT id, file_name, imported_at, duplicate_mode, total_rows, inserted, updated, skipped_existing, error_rows, backup_file
         FROM import_batches ORDER BY id DESC LIMIT 50`
      )
      .all() as {
      id: number
      file_name: string
      imported_at: string
      duplicate_mode: DuplicateMode
      total_rows: number
      inserted: number
      updated: number
      skipped_existing: number
      error_rows: number
      backup_file: string | null
    }[]
    return rows.map((r) => ({
      id: r.id,
      fileName: r.file_name,
      importedAt: r.imported_at,
      duplicateMode: r.duplicate_mode,
      totalRows: r.total_rows,
      inserted: r.inserted,
      updated: r.updated,
      skippedExisting: r.skipped_existing,
      errorRows: r.error_rows,
      backupFileName: r.backup_file
    }))
  }

  describeFilter(f: CustomerFilter): string {
    const parts: string[] = []
    if (f.search?.trim()) parts.push(`Search "${f.search.trim()}"`)
    if (f.customerTypeIds?.length) {
      const names = listCustomerTypes(this.db).filter((t) => f.customerTypeIds?.includes(t.id)).map((t) => t.name)
      parts.push(`Type: ${names.join(', ')}`)
    }
    if (f.classifications?.length) parts.push(`Class: ${f.classifications.map((c) => (c === 'none' ? 'Unclassified' : c)).join(', ')}`)
    if (f.statuses?.length) parts.push(`Status: ${f.statuses.join(', ')}`)
    if (f.governorate) parts.push(`Governorate: ${f.governorate}`)
    if (f.district) parts.push(`District: ${f.district}`)
    if (f.coordinates === 'with') parts.push('With coordinates')
    if (f.coordinates === 'without') parts.push('Without coordinates')
    return parts.length ? parts.join('; ') : 'All customers'
  }
}
