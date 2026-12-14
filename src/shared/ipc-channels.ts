/**
 * IPC channel names. Kept in a dependency-free file because the sandboxed preload
 * script can only load 'electron' at runtime, so it must not pull in zod.
 */
export const IPC_CHANNELS = {
  appGetInfo: 'app:get-info',
  dashboardGetSummary: 'dashboard:get-summary',
  customerTypesList: 'customer-types:list',
  customerTypesCreate: 'customer-types:create',
  customerTypesUpdate: 'customer-types:update',
  customersList: 'customers:list',
  customersGet: 'customers:get',
  customersCreate: 'customers:create',
  customersUpdate: 'customers:update',
  customersFacets: 'customers:facets',
  customersExport: 'customers:export',
  importSaveTemplate: 'import:save-template',
  importPreview: 'import:preview',
  importCommit: 'import:commit',
  importSaveErrorReport: 'import:save-error-report',
  importDiscard: 'import:discard',
  importListBatches: 'import:list-batches',
  settingsGet: 'settings:get',
  settingsUpdate: 'settings:update',
  backupCreate: 'backup:create',
  backupList: 'backup:list',
  mapPoints: 'map:points',
  boundariesList: 'boundaries:list',
  boundariesGet: 'boundaries:get',
  boundariesImport: 'boundaries:import',
  boundariesRemove: 'boundaries:remove'
} as const

export type IpcChannel = (typeof IPC_CHANNELS)[keyof typeof IPC_CHANNELS]
