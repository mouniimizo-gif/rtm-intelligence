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
  customerTypes: { list: () => invoke(IPC_CHANNELS.customerTypesList) },
  settings: {
    get: () => invoke(IPC_CHANNELS.settingsGet),
    update: (patch) => invoke(IPC_CHANNELS.settingsUpdate, patch)
  },
  backup: {
    create: (label) => invoke(IPC_CHANNELS.backupCreate, label ? { label } : {}),
    list: () => invoke(IPC_CHANNELS.backupList)
  }
}

contextBridge.exposeInMainWorld('rtm', Object.freeze(api))
