import { vi } from 'vitest'
import type { RtmApi } from '../../src/shared/ipc-contract'
import type { DashboardSummary } from '../../src/shared/types'

export const EMPTY_SUMMARY: DashboardSummary = {
  totalCustomers: 0,
  activeCustomers: 0,
  customersWithCoordinates: 0,
  customersByType: [],
  customersByClassification: [
    { classification: 'A', count: 0 },
    { classification: 'B', count: 0 },
    { classification: 'C', count: 0 }
  ],
  topGovernorates: [],
  activePlan: null,
  territoriesInActivePlan: 0,
  assignedActiveCustomers: 0
}

export function installMockApi(summary: DashboardSummary | Error = EMPTY_SUMMARY): RtmApi {
  const api: RtmApi = {
    app: {
      getInfo: vi.fn(async () => ({
        ok: true as const,
        data: { name: 'RTM Intelligence', version: '0.1.0', electronVersion: 'test', platform: 'win32', databasePath: 'C:\\test\\rtm.db', backupDirectory: 'C:\\test\\backups', schemaVersion: 1, lastMigrationBackup: null, lastRestore: null, autoBackup: null }
      }))
    },
    dashboard: {
      getSummary: vi.fn(async () =>
        summary instanceof Error
          ? { ok: false as const, error: { code: 'INTERNAL_ERROR' as const, message: summary.message } }
          : { ok: true as const, data: summary }
      )
    },
    customerTypes: { list: vi.fn(async () => ({ ok: true as const, data: [] })), create: vi.fn(), update: vi.fn() },
    customers: {
      list: vi.fn(async () => ({ ok: true as const, data: { rows: [], total: 0, offset: 0, limit: 100 } })),
      get: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
      facets: vi.fn(async () => ({ ok: true as const, data: { governorates: [], districts: [] } })),
      exportToExcel: vi.fn()
    },
    import: {
      saveTemplate: vi.fn(),
      preview: vi.fn(),
      commit: vi.fn(),
      saveErrorReport: vi.fn(),
      discard: vi.fn(async () => ({ ok: true as const, data: null })),
      listBatches: vi.fn(async () => ({ ok: true as const, data: [] }))
    },
    settings: { get: vi.fn(), update: vi.fn() },
    backup: { create: vi.fn(), list: vi.fn(), restore: vi.fn(), cancelRestore: vi.fn() },
    system: { restart: vi.fn(), openFolder: vi.fn() },
    database: { info: vi.fn(), check: vi.fn() },
    map: {
      points: vi.fn(async () => ({
        ok: true as const,
        data: {
          points: { ids: [], codes: [], names: [], lat: [], lng: [], typeIds: [], classifications: [], statuses: [] },
          totalMatching: 0,
          withoutCoordinates: 0,
          outOfBounds: 0,
          truncated: false
        }
      }))
    },
    boundaries: {
      list: vi.fn(async () => ({ ok: true as const, data: [] })),
      get: vi.fn(),
      importFile: vi.fn(),
      remove: vi.fn()
    },
    allocation: { info: vi.fn(), generate: vi.fn() },
    plans: {
      list: vi.fn(async () => ({ ok: true as const, data: [] })),
      get: vi.fn(),
      create: vi.fn(),
      createVersion: vi.fn(),
      update: vi.fn(),
      deleteDraft: vi.fn(),
      activate: vi.fn(),
      analyze: vi.fn(),
      updateAssignments: vi.fn()
    },
    territories: { create: vi.fn(), update: vi.fn(), remove: vi.fn() },
    assignments: { pin: vi.fn(), history: vi.fn(async () => ({ ok: true as const, data: [] })) },
    routes: {
      overview: vi.fn(async () => ({ ok: true as const, data: { territoryPlan: null, territories: [], outdated: [] } })),
      get: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
      generate: vi.fn(),
      moveCustomer: vi.fn(),
      createVersion: vi.fn(),
      activate: vi.fn(),
      deleteDraft: vi.fn(),
      exportToExcel: vi.fn()
    },
    roads: {
      status: vi.fn(async () => ({ ok: true as const, data: { engineInstalled: true, map: null, update: null, lastError: null, freeMemoryBytes: 9e9, totalMemoryBytes: 16e9, neededMemoryBytes: 7e9 } })),
      update: vi.fn(),
      cancelUpdate: vi.fn()
    },
    coverage: { get: vi.fn(), exportToExcel: vi.fn() },
    clusters: {
      overview: vi.fn(async () => ({ ok: true as const, data: { territoryPlan: null, territories: [] } })),
      get: vi.fn(),
      autoSplit: vi.fn(),
      create: vi.fn(),
      move: vi.fn(),
      removeMembers: vi.fn(),
      update: vi.fn(),
      remove: vi.fn(),
      copyPrevious: vi.fn(),
      exportToExcel: vi.fn()
    }
  }
  Object.defineProperty(window, 'rtm', { value: api, configurable: true, writable: true })
  return api
}
