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
    list: () => invoke(IPC_CHANNELS.backupList)
  },
  map: {
    points: (filter) => invoke(IPC_CHANNELS.mapPoints, filter)
  },
  boundaries: {
    list: () => invoke(IPC_CHANNELS.boundariesList),
    get: (id) => invoke(IPC_CHANNELS.boundariesGet, { id }),
    importFile: (req) => invoke(IPC_CHANNELS.boundariesImport, req),
    remove: (id) => invoke(IPC_CHANNELS.boundariesRemove, { id })
  }
}

contextBridge.exposeInMainWorld('rtm', Object.freeze(api))
