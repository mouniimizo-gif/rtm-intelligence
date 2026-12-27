import fs from 'node:fs/promises'
import path from 'node:path'
import { app, BrowserWindow, dialog, shell, type IpcMainInvokeEvent } from 'electron'
import type Database from 'better-sqlite3'
import { APP_NAME, BOUNDARY_LIMITS } from '@shared/constants'
import { IPC_CHANNELS } from '@shared/ipc-contract'
import type { RestoreOutcome, RoutePlanSummary, SaveFileResult } from '@shared/types'
import { getDashboardSummary } from '../db/repositories/dashboard'
import { createCustomerType, listCustomerTypes, updateCustomerType } from '../db/repositories/customerTypes'
import {
  createCustomer,
  getCustomer,
  getCustomerFacets,
  listCustomers,
  updateCustomer
} from '../db/repositories/customers'
import { getSettings, updateSettings } from '../db/repositories/settings'
import { getMapPoints } from '../db/repositories/mapPoints'
import { getBoundaryLayer, importBoundaryLayer, listBoundaryLayers, removeBoundaryLayer } from '../db/repositories/boundaries'
import {
  activatePlan,
  analyzePlan,
  assertActivatable,
  createPlan,
  createPlanVersion,
  createTerritory,
  customerAssignmentHistory,
  deleteDraftPlan,
  deleteTerritory,
  getPlan,
  getPlanDetail,
  listPlans,
  pinCustomer,
  updateAssignments,
  updatePlan,
  updateTerritory
} from '../db/repositories/territories'
import {
  activateRoutePlan,
  assertRouteActivatable,
  createRoutePlan,
  createRouteVersion,
  deleteDraftRoutePlan,
  generateRoutePlan,
  getRouteOverview,
  getRoutePlan,
  getRoutePlanDetail,
  moveCustomerDay,
  updateRoutePlan
} from '../db/repositories/routes'
import { generateAutoPlan, getAllocationInfo } from '../services/territories/allocation'
import { writeRouteWorkbook } from '../services/routes/excel'
import { orderByRoads, withRoadKm } from '../services/roads/journey'
import type { RoadService } from '../services/roads/service'
import { computeCoverage, getCoverageReport } from '../db/repositories/coverage'
import { writeCoverageWorkbook } from '../services/coverage/excel'
import {
  assertClusterDeletable,
  autoSplit,
  clustersRemovedByRedo,
  copyPreviousClusters,
  createCluster,
  deleteCluster,
  getClusterDetail,
  getClusterOverview,
  moveToCluster,
  removeFromClusters,
  updateCluster
} from '../db/repositories/clusters'
import { writeClusterWorkbook } from '../services/clusters/excel'
import { UserFacingError } from '../errors'
import { createBackup, listBackups } from '../services/backup'
import { cancelRestore, requestRestore } from '../services/restore'
import { checkDatabase, getDatabaseInfo } from '../db/repositories/databaseInfo'
import { CustomerExcelService } from '../services/excel/service'
import { registerHandler, type SenderCheck } from './register'

export interface HandlerContext {
  db: Database.Database
  dbPath: string
  backupDir: string
  schemaVersion: number
  preMigrationBackup: string | null
  lastRestore: RestoreOutcome | null
  autoBackup: string | null
  roads: RoadService
  isTrustedSender: SenderCheck
}

const XLSX_FILTER = [{ name: 'Excel workbook', extensions: ['xlsx'] }]

function stamp(d = new Date()): string {
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}`
}

/** Shows a Save dialog (attached to the calling window) and returns the chosen path, or null. */
async function askSavePath(event: IpcMainInvokeEvent, title: string, defaultName: string): Promise<string | null> {
  const win = BrowserWindow.fromWebContents(event.sender)
  const options = { title, defaultPath: path.join(app.getPath('documents'), defaultName), filters: XLSX_FILTER }
  const res = win ? await dialog.showSaveDialog(win, options) : await dialog.showSaveDialog(options)
  if (res.canceled || !res.filePath) return null
  return res.filePath.toLowerCase().endsWith('.xlsx') ? res.filePath : `${res.filePath}.xlsx`
}

const GEOJSON_FILTER = [{ name: 'GeoJSON', extensions: ['geojson', 'json'] }]

async function askOpenPath(event: IpcMainInvokeEvent, title: string, filters = XLSX_FILTER): Promise<string | null> {
  const win = BrowserWindow.fromWebContents(event.sender)
  const options = { title, defaultPath: app.getPath('documents'), filters, properties: ['openFile' as const] }
  const res = win ? await dialog.showOpenDialog(win, options) : await dialog.showOpenDialog(options)
  return res.canceled || res.filePaths.length === 0 ? null : res.filePaths[0]
}

export function registerIpcHandlers(ctx: HandlerContext): void {
  const { db, roads, isTrustedSender } = ctx
  const excel = new CustomerExcelService(db, ctx.backupDir)
  const cancelled: SaveFileResult = { cancelled: true }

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
      lastMigrationBackup: ctx.preMigrationBackup,
      lastRestore: ctx.lastRestore,
      autoBackup: ctx.autoBackup
    }),
    isTrustedSender
  )
  registerHandler(IPC_CHANNELS.dashboardGetSummary, () => getDashboardSummary(db), isTrustedSender)

  registerHandler(IPC_CHANNELS.customerTypesList, () => listCustomerTypes(db), isTrustedSender)
  registerHandler(IPC_CHANNELS.customerTypesCreate, (req) => createCustomerType(db, req.name), isTrustedSender)
  registerHandler(IPC_CHANNELS.customerTypesUpdate, (req) => updateCustomerType(db, req), isTrustedSender)

  registerHandler(IPC_CHANNELS.customersList, (query) => listCustomers(db, query), isTrustedSender)
  registerHandler(IPC_CHANNELS.customersGet, (req) => getCustomer(db, req.id), isTrustedSender)
  registerHandler(IPC_CHANNELS.customersCreate, (values) => createCustomer(db, values), isTrustedSender)
  registerHandler(IPC_CHANNELS.customersUpdate, (req) => updateCustomer(db, req.id, req.values), isTrustedSender)
  registerHandler(IPC_CHANNELS.customersFacets, () => getCustomerFacets(db), isTrustedSender)
  registerHandler(
    IPC_CHANNELS.customersExport,
    async (filter, event) => {
      const filePath = await askSavePath(event, 'Export customers to Excel', `RTM-Customers-${stamp()}.xlsx`)
      if (!filePath) return cancelled
      return { cancelled: false, filePath, rowCount: await excel.writeExport(filter, filePath) }
    },
    isTrustedSender
  )

  registerHandler(
    IPC_CHANNELS.importSaveTemplate,
    async (_req, event) => {
      const filePath = await askSavePath(event, 'Save customer import template', 'RTM-Customer-Import-Template.xlsx')
      if (!filePath) return cancelled
      await excel.writeTemplate(filePath)
      return { cancelled: false, filePath, rowCount: 0 }
    },
    isTrustedSender
  )
  registerHandler(
    IPC_CHANNELS.importPreview,
    async (_req, event) => {
      const filePath = await askOpenPath(event, 'Choose the Excel file to import')
      return filePath ? excel.previewFile(filePath) : null
    },
    isTrustedSender
  )
  registerHandler(IPC_CHANNELS.importCommit, (req) => excel.commit(req.token, req.duplicateMode), isTrustedSender)
  registerHandler(
    IPC_CHANNELS.importSaveErrorReport,
    async (req, event) => {
      const session = excel.sessions.get(req.token)
      const base = session.fileName.replace(/\.xlsx$/i, '')
      const filePath = await askSavePath(event, 'Save import error report', `${base}-errors.xlsx`)
      if (!filePath) return cancelled
      return { cancelled: false, filePath, rowCount: await excel.writeErrorReport(req.token, filePath) }
    },
    isTrustedSender
  )
  registerHandler(IPC_CHANNELS.importDiscard, (req) => (excel.discard(req.token), null), isTrustedSender)
  registerHandler(IPC_CHANNELS.importListBatches, () => excel.listBatches(), isTrustedSender)

  registerHandler(IPC_CHANNELS.settingsGet, () => getSettings(db), isTrustedSender)
  registerHandler(IPC_CHANNELS.settingsUpdate, (patch) => updateSettings(db, patch), isTrustedSender)
  registerHandler(IPC_CHANNELS.backupCreate, (req) => createBackup(db, ctx.backupDir, req.label), isTrustedSender)
  registerHandler(IPC_CHANNELS.backupList, () => listBackups(ctx.backupDir), isTrustedSender)
  registerHandler(IPC_CHANNELS.backupRestore, (req) => requestRestore(db, ctx.dbPath, ctx.backupDir, req.fileName), isTrustedSender)
  registerHandler(IPC_CHANNELS.backupCancelRestore, () => (cancelRestore(ctx.dbPath), null), isTrustedSender)
  registerHandler(
    IPC_CHANNELS.appRestart,
    () => {
      // Reply first, then restart: the database is closed cleanly on quit ('will-quit').
      setTimeout(() => {
        app.relaunch()
        app.quit()
      }, 200)
      return null
    },
    isTrustedSender
  )
  registerHandler(
    IPC_CHANNELS.systemOpenFolder,
    async (req) => {
      const folder = req.folder === 'data' ? path.dirname(ctx.dbPath) : ctx.backupDir
      await fs.mkdir(folder, { recursive: true })
      const error = await shell.openPath(folder)
      if (error) throw new UserFacingError('NOT_FOUND', `Could not open the folder: ${error}`)
      return null
    },
    isTrustedSender
  )
  registerHandler(
    IPC_CHANNELS.databaseInfo,
    () => getDatabaseInfo(db, { dbPath: ctx.dbPath, backupDir: ctx.backupDir, appVersion: app.getVersion(), electronVersion: process.versions.electron }),
    isTrustedSender
  )
  registerHandler(IPC_CHANNELS.databaseCheck, () => checkDatabase(db), isTrustedSender)

  registerHandler(IPC_CHANNELS.mapPoints, (filter) => getMapPoints(db, filter), isTrustedSender)
  registerHandler(IPC_CHANNELS.boundariesList, () => listBoundaryLayers(db), isTrustedSender)
  registerHandler(IPC_CHANNELS.boundariesGet, (req) => getBoundaryLayer(db, req.id), isTrustedSender)
  registerHandler(
    IPC_CHANNELS.boundariesImport,
    async (req, event) => {
      const filePath = await askOpenPath(event, 'Choose a boundary file (GeoJSON, WGS84)', GEOJSON_FILTER)
      if (!filePath) return null
      const { size } = await fs.stat(filePath)
      if (size > BOUNDARY_LIMITS.maxFileBytes) {
        const mb = Math.round(BOUNDARY_LIMITS.maxFileBytes / 1024 / 1024)
        throw new UserFacingError('VALIDATION_ERROR', `The file is larger than ${mb} MB. Simplify the boundaries (e.g. QGIS "Simplify") and try again.`)
      }
      const text = await fs.readFile(filePath, 'utf8')
      return importBoundaryLayer(db, { ...req, fileName: path.basename(filePath), text })
    },
    isTrustedSender
  )
  registerHandler(
    IPC_CHANNELS.boundariesRemove,
    (req) => {
      getBoundaryLayer(db, req.id) // NOT_FOUND before taking a backup
      createBackup(db, ctx.backupDir, 'pre-boundary-remove')
      removeBoundaryLayer(db, req.id)
      return null
    },
    isTrustedSender
  )

  // ---- territory management ----
  registerHandler(IPC_CHANNELS.plansList, () => listPlans(db), isTrustedSender)
  registerHandler(IPC_CHANNELS.plansGet, (req) => getPlanDetail(db, req.id), isTrustedSender)
  registerHandler(IPC_CHANNELS.plansCreate, (req) => createPlan(db, req), isTrustedSender)
  registerHandler(IPC_CHANNELS.plansCreateVersion, (req) => createPlanVersion(db, req.fromPlanId), isTrustedSender)
  registerHandler(IPC_CHANNELS.plansUpdate, (req) => updatePlan(db, req), isTrustedSender)
  registerHandler(
    IPC_CHANNELS.plansDeleteDraft,
    (req) => {
      const plan = getPlan(db, req.id)
      if (plan.status !== 'draft') throw new UserFacingError('CONFLICT', 'Only draft plans can be deleted.')
      const backup = createBackup(db, ctx.backupDir, 'pre-plan-delete')
      deleteDraftPlan(db, req.id)
      return { backupFileName: backup.fileName }
    },
    isTrustedSender
  )
  registerHandler(
    IPC_CHANNELS.plansActivate,
    (req) => {
      assertActivatable(db, req.id) // clear error before taking a backup
      const backup = createBackup(db, ctx.backupDir, 'pre-plan-activation')
      return { ...activatePlan(db, req.id), backupFileName: backup.fileName }
    },
    isTrustedSender
  )
  registerHandler(IPC_CHANNELS.plansAnalyze, (req) => analyzePlan(db, req.id), isTrustedSender)
  registerHandler(IPC_CHANNELS.plansUpdateAssignments, (req) => updateAssignments(db, req.id), isTrustedSender)
  // Auto Allocation only ADDS a new draft plan; nothing existing is changed, so no backup is needed.
  registerHandler(IPC_CHANNELS.allocationInfo, () => getAllocationInfo(db), isTrustedSender)
  registerHandler(IPC_CHANNELS.allocationGenerate, (req) => generateAutoPlan(db, req), isTrustedSender)
  registerHandler(IPC_CHANNELS.territoriesCreate, (req) => createTerritory(db, req), isTrustedSender)
  registerHandler(IPC_CHANNELS.territoriesUpdate, (req) => updateTerritory(db, req), isTrustedSender)
  registerHandler(IPC_CHANNELS.territoriesDelete, (req) => (deleteTerritory(db, req.id), null), isTrustedSender)
  registerHandler(IPC_CHANNELS.assignmentsPin, (req) => (pinCustomer(db, req), null), isTrustedSender)
  registerHandler(IPC_CHANNELS.assignmentsHistory, (req) => customerAssignmentHistory(db, req.customerId), isTrustedSender)

  // ---- route planning (journey plans) ----
  registerHandler(IPC_CHANNELS.routesOverview, () => getRouteOverview(db), isTrustedSender)
  registerHandler(IPC_CHANNELS.routesGet, (req) => withRoadKm(getRoutePlanDetail(db, req.id), roads), isTrustedSender)
  // Plans are made with straight-line distances first; the days are then re-ordered by road km
  // when a road map is available.
  const byRoads = async (plan: RoutePlanSummary, weekdays?: number[]): Promise<RoutePlanSummary> => {
    await orderByRoads(db, roads, plan.id, weekdays)
    return plan
  }
  registerHandler(IPC_CHANNELS.routesCreate, (req) => byRoads(createRoutePlan(db, req)), isTrustedSender)
  registerHandler(
    IPC_CHANNELS.routesUpdate,
    async (req) => {
      const plan = updateRoutePlan(db, req)
      return req.settings ? byRoads(plan) : plan // notes alone never change the visits
    },
    isTrustedSender
  )
  registerHandler(IPC_CHANNELS.routesGenerate, (req) => byRoads(generateRoutePlan(db, req.id)), isTrustedSender)
  registerHandler(IPC_CHANNELS.routesMoveCustomer, (req) => byRoads(moveCustomerDay(db, req), [req.fromWeekday, req.toWeekday]), isTrustedSender)
  registerHandler(IPC_CHANNELS.routesCreateVersion, (req) => {
      const outdated = getRoutePlan(db, req.fromId).territoryPlanStatus !== 'active'
      const plan = createRouteVersion(db, req.fromId)
      return outdated ? byRoads(plan) : plan // a copied plan keeps its order
    }, isTrustedSender)
  registerHandler(
    IPC_CHANNELS.routesActivate,
    (req) => {
      assertRouteActivatable(db, req.id) // clear error before taking a backup
      const backup = createBackup(db, ctx.backupDir, 'pre-route-activation')
      return { ...activateRoutePlan(db, req.id), backupFileName: backup.fileName }
    },
    isTrustedSender
  )
  registerHandler(
    IPC_CHANNELS.routesDeleteDraft,
    (req) => {
      const plan = getRoutePlan(db, req.id)
      if (plan.status !== 'draft') throw new UserFacingError('CONFLICT', 'Only draft journey plans can be deleted.')
      const backup = createBackup(db, ctx.backupDir, 'pre-route-delete')
      deleteDraftRoutePlan(db, req.id)
      return { backupFileName: backup.fileName }
    },
    isTrustedSender
  )
  registerHandler(
    IPC_CHANNELS.routesExport,
    async (req, event) => {
      const detail = await withRoadKm(getRoutePlanDetail(db, req.id), roads)
      const safeCode = detail.plan.territoryCode.replace(/[^A-Za-z0-9._-]/g, '_')
      const filePath = await askSavePath(event, 'Export journey plan to Excel', `RTM-Journey-${safeCode}-v${detail.plan.version}-${stamp()}.xlsx`)
      if (!filePath) return cancelled
      return { cancelled: false, filePath, rowCount: await writeRouteWorkbook(detail, filePath) }
    },
    isTrustedSender
  )

  // ---- road distances ----
  registerHandler(IPC_CHANNELS.roadsStatus, () => roads.status(), isTrustedSender)
  registerHandler(IPC_CHANNELS.roadsUpdate, () => roads.startUpdate(), isTrustedSender)
  registerHandler(IPC_CHANNELS.roadsCancelUpdate, () => roads.cancelUpdate(), isTrustedSender)

  // ---- coverage analytics (read-only) ----
  registerHandler(IPC_CHANNELS.coverageGet, (req) => getCoverageReport(db, req.includeProspects), isTrustedSender)
  registerHandler(
    IPC_CHANNELS.coverageExport,
    async (req, event) => {
      const filePath = await askSavePath(event, 'Export coverage report to Excel', `RTM-Coverage-${stamp()}.xlsx`)
      if (!filePath) return cancelled
      // Computed after the dialog closes, so the file reflects the data at the moment of saving.
      return { cancelled: false, filePath, rowCount: await writeCoverageWorkbook(computeCoverage(db, req.includeProspects), filePath) }
    },
    isTrustedSender
  )

  // ---- outlet clusters ----
  registerHandler(IPC_CHANNELS.clustersOverview, () => getClusterOverview(db), isTrustedSender)
  registerHandler(IPC_CHANNELS.clustersGet, (req) => getClusterDetail(db, req.territoryId), isTrustedSender)
  registerHandler(
    IPC_CHANNELS.clustersAutoSplit,
    (req) => {
      // Redo removes clusters: back up first (the user confirmed in the UI). Filling the outlets
      // that are not in a cluster only adds, so no backup is needed then.
      let backupFileName: string | null = null
      if (req.mode === 'redo') {
        getClusterDetail(db, req.territoryId) // NOT_FOUND before taking a backup
        if (clustersRemovedByRedo(db, req.territoryId) > 0) backupFileName = createBackup(db, ctx.backupDir, 'pre-cluster-redo').fileName
      }
      return { ...autoSplit(db, req), backupFileName }
    },
    isTrustedSender
  )
  registerHandler(IPC_CHANNELS.clustersCreate, (req) => createCluster(db, req), isTrustedSender)
  registerHandler(IPC_CHANNELS.clustersMove, (req) => (moveToCluster(db, req), null), isTrustedSender)
  registerHandler(IPC_CHANNELS.clustersRemoveMembers, (req) => removeFromClusters(db, req), isTrustedSender)
  registerHandler(IPC_CHANNELS.clustersUpdate, (req) => (updateCluster(db, req), null), isTrustedSender)
  registerHandler(
    IPC_CHANNELS.clustersDelete,
    (req) => {
      assertClusterDeletable(db, req.id) // clear error before taking a backup
      const backup = createBackup(db, ctx.backupDir, 'pre-cluster-delete')
      return { ...deleteCluster(db, req.id), backupFileName: backup.fileName }
    },
    isTrustedSender
  )
  registerHandler(IPC_CHANNELS.clustersCopyPrevious, (req) => copyPreviousClusters(db, req.territoryId), isTrustedSender)
  registerHandler(
    IPC_CHANNELS.clustersExport,
    async (req, event) => {
      const detail = getClusterDetail(db, req.territoryId)
      const safeCode = detail.territory.code.replace(/[^A-Za-z0-9._-]/g, '_')
      const filePath = await askSavePath(event, 'Export clusters to Excel', `RTM-Clusters-${safeCode}-${stamp()}.xlsx`)
      if (!filePath) return cancelled
      // Read again after the dialog closes, so the file reflects the data at the moment of saving.
      return { cancelled: false, filePath, rowCount: await writeClusterWorkbook(getClusterDetail(db, req.territoryId), filePath) }
    },
    isTrustedSender
  )
}
