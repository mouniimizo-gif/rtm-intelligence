/**
 * Preload bridge. Runs in a sandbox with contextIsolation, and exposes ONLY the
 * fixed, typed functions below to the UI as `window.rtm`. The UI never gets direct
 * access to ipcRenderer, Node.js or the database.
 */
import { contextBridge, ipcRenderer } from 'electron'
import { IPC_CHANNELS, type IpcChannel } from '../shared/ipc-channels'
import type { RtmApi } from '../shared/ipc-contract'

function invoke<T>(channel: IpcChannel, request?: unknown): Promise<T> {
  return ipcRenderer.invoke(channel, request) as Promise<T>
}

const api: RtmApi = {
  app: { getInfo: () => invoke(IPC_CHANNELS.appGetInfo) },
  dashboard: { getSummary: () => invoke(IPC_CHANNELS.dashboardGetSummary) },
  customerTypes: {
    list: () => invoke(IPC_CHANNELS.customerTypesList),
    create: (req) => invoke(IPC_CHANNELS.customerTypesCreate, req),
    update: (req) => invoke(IPC_CHANNELS.customerTypesUpdate, req)
  },
  customers: {
    list: (query) => invoke(IPC_CHANNELS.customersList, query),
    get: (id) => invoke(IPC_CHANNELS.customersGet, { id }),
    create: (values) => invoke(IPC_CHANNELS.customersCreate, values),
    update: (req) => invoke(IPC_CHANNELS.customersUpdate, req),
    facets: () => invoke(IPC_CHANNELS.customersFacets),
    exportToExcel: (filter) => invoke(IPC_CHANNELS.customersExport, filter)
  },
  import: {
    saveTemplate: () => invoke(IPC_CHANNELS.importSaveTemplate),
    preview: () => invoke(IPC_CHANNELS.importPreview),
    commit: (req) => invoke(IPC_CHANNELS.importCommit, req),
    saveErrorReport: (token) => invoke(IPC_CHANNELS.importSaveErrorReport, { token }),
    discard: (token) => invoke(IPC_CHANNELS.importDiscard, { token }),
    listBatches: () => invoke(IPC_CHANNELS.importListBatches)
  },
  settings: {
    get: () => invoke(IPC_CHANNELS.settingsGet),
    update: (patch) => invoke(IPC_CHANNELS.settingsUpdate, patch)
  },
  backup: {
    create: (label) => invoke(IPC_CHANNELS.backupCreate, label ? { label } : {}),
    list: () => invoke(IPC_CHANNELS.backupList),
    restore: (fileName) => invoke(IPC_CHANNELS.backupRestore, { fileName }),
    cancelRestore: () => invoke(IPC_CHANNELS.backupCancelRestore)
  },
  system: {
    restart: () => invoke(IPC_CHANNELS.appRestart),
    openFolder: (folder) => invoke(IPC_CHANNELS.systemOpenFolder, { folder })
  },
  database: {
    info: () => invoke(IPC_CHANNELS.databaseInfo),
    check: () => invoke(IPC_CHANNELS.databaseCheck)
  },
  map: {
    points: (filter) => invoke(IPC_CHANNELS.mapPoints, filter)
  },
  boundaries: {
    list: () => invoke(IPC_CHANNELS.boundariesList),
    get: (id) => invoke(IPC_CHANNELS.boundariesGet, { id }),
    importFile: (req) => invoke(IPC_CHANNELS.boundariesImport, req),
    remove: (id) => invoke(IPC_CHANNELS.boundariesRemove, { id })
  },
  plans: {
    list: () => invoke(IPC_CHANNELS.plansList),
    get: (id) => invoke(IPC_CHANNELS.plansGet, { id }),
    create: (req) => invoke(IPC_CHANNELS.plansCreate, req),
    createVersion: (fromPlanId) => invoke(IPC_CHANNELS.plansCreateVersion, { fromPlanId }),
    update: (req) => invoke(IPC_CHANNELS.plansUpdate, req),
    deleteDraft: (id) => invoke(IPC_CHANNELS.plansDeleteDraft, { id }),
    activate: (id) => invoke(IPC_CHANNELS.plansActivate, { id }),
    analyze: (id) => invoke(IPC_CHANNELS.plansAnalyze, { id }),
    updateAssignments: (id) => invoke(IPC_CHANNELS.plansUpdateAssignments, { id })
  },
  allocation: {
    info: () => invoke(IPC_CHANNELS.allocationInfo),
    generate: (req) => invoke(IPC_CHANNELS.allocationGenerate, req)
  },
  territories: {
    create: (req) => invoke(IPC_CHANNELS.territoriesCreate, req),
    update: (req) => invoke(IPC_CHANNELS.territoriesUpdate, req),
    remove: (id) => invoke(IPC_CHANNELS.territoriesDelete, { id })
  },
  assignments: {
    pin: (req) => invoke(IPC_CHANNELS.assignmentsPin, req),
    history: (customerId) => invoke(IPC_CHANNELS.assignmentsHistory, { customerId })
  },
  routes: {
    overview: () => invoke(IPC_CHANNELS.routesOverview),
    get: (id) => invoke(IPC_CHANNELS.routesGet, { id }),
    create: (req) => invoke(IPC_CHANNELS.routesCreate, req),
    update: (req) => invoke(IPC_CHANNELS.routesUpdate, req),
    generate: (id) => invoke(IPC_CHANNELS.routesGenerate, { id }),
    moveCustomer: (req) => invoke(IPC_CHANNELS.routesMoveCustomer, req),
    createVersion: (fromId) => invoke(IPC_CHANNELS.routesCreateVersion, { fromId }),
    activate: (id) => invoke(IPC_CHANNELS.routesActivate, { id }),
    deleteDraft: (id) => invoke(IPC_CHANNELS.routesDeleteDraft, { id }),
    exportToExcel: (id) => invoke(IPC_CHANNELS.routesExport, { id })
  },
  roads: {
    status: () => invoke(IPC_CHANNELS.roadsStatus),
    update: () => invoke(IPC_CHANNELS.roadsUpdate),
    cancelUpdate: () => invoke(IPC_CHANNELS.roadsCancelUpdate)
  },
  coverage: {
    get: (req) => invoke(IPC_CHANNELS.coverageGet, req),
    exportToExcel: (req) => invoke(IPC_CHANNELS.coverageExport, req)
  },
  clusters: {
    overview: () => invoke(IPC_CHANNELS.clustersOverview),
    get: (territoryId) => invoke(IPC_CHANNELS.clustersGet, { territoryId }),
    autoSplit: (req) => invoke(IPC_CHANNELS.clustersAutoSplit, req),
    create: (req) => invoke(IPC_CHANNELS.clustersCreate, req),
    move: (req) => invoke(IPC_CHANNELS.clustersMove, req),
    removeMembers: (req) => invoke(IPC_CHANNELS.clustersRemoveMembers, req),
    update: (req) => invoke(IPC_CHANNELS.clustersUpdate, req),
    remove: (id) => invoke(IPC_CHANNELS.clustersDelete, { id }),
    copyPrevious: (territoryId) => invoke(IPC_CHANNELS.clustersCopyPrevious, { territoryId }),
    exportToExcel: (territoryId) => invoke(IPC_CHANNELS.clustersExport, { territoryId })
  }
}

contextBridge.exposeInMainWorld('rtm', Object.freeze(api))
