import { app } from 'electron'
import type Database from 'better-sqlite3'
import { APP_NAME } from '@shared/constants'
import { IPC_CHANNELS } from '@shared/ipc-contract'
import { getDashboardSummary } from '../db/repositories/dashboard'
import { listCustomerTypes } from '../db/repositories/customerTypes'
import { getSettings, updateSettings } from '../db/repositories/settings'
import { createBackup, listBackups } from '../services/backup'
import { registerHandler, type SenderCheck } from './register'

export interface HandlerContext {
  db: Database.Database
  dbPath: string
  backupDir: string
  schemaVersion: number
  preMigrationBackup: string | null
  isTrustedSender: SenderCheck
}

export function registerIpcHandlers(ctx: HandlerContext): void {
  const { db, isTrustedSender } = ctx

  registerHandler(
    IPC_CHANNELS.appGetInfo,
    () => ({
      name: APP_NAME,
      version: app.getVersion(),
      electronVersion: process.versions.electron,
      platform: process.platform,
      databasePath: ctx.dbPath,
      backupDirectory: ctx.backupDir,
      schemaVersion: ctx.schemaVersion,
      lastMigrationBackup: ctx.preMigrationBackup
    }),
    isTrustedSender
  )
  registerHandler(IPC_CHANNELS.dashboardGetSummary, () => getDashboardSummary(db), isTrustedSender)
  registerHandler(IPC_CHANNELS.customerTypesList, () => listCustomerTypes(db), isTrustedSender)
  registerHandler(IPC_CHANNELS.settingsGet, () => getSettings(db), isTrustedSender)
  registerHandler(IPC_CHANNELS.settingsUpdate, (patch) => updateSettings(db, patch), isTrustedSender)
  registerHandler(IPC_CHANNELS.backupCreate, (req) => createBackup(db, ctx.backupDir, req.label), isTrustedSender)
  registerHandler(IPC_CHANNELS.backupList, () => listBackups(ctx.backupDir), isTrustedSender)
}
