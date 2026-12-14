/**
 * IPC channel names. Kept in a dependency-free file because the sandboxed preload
 * script can only load 'electron' at runtime, so it must not pull in zod.
 */
export const IPC_CHANNELS = {
  appGetInfo: 'app:get-info',
  dashboardGetSummary: 'dashboard:get-summary',
  customerTypesList: 'customer-types:list',
  settingsGet: 'settings:get',
  settingsUpdate: 'settings:update',
  backupCreate: 'backup:create',
  backupList: 'backup:list'
} as const

export type IpcChannel = (typeof IPC_CHANNELS)[keyof typeof IPC_CHANNELS]
