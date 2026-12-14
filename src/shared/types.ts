import type { Classification, PlanStatus } from './constants'

export interface AppInfo {
  name: string
  version: string
  electronVersion: string
  platform: string
  databasePath: string
  backupDirectory: string
  schemaVersion: number
  /** Set when a migration ran at startup and a safety backup was taken first. */
  lastMigrationBackup: string | null
}

export interface CountItem {
  label: string
  count: number
}

export interface DashboardSummary {
  totalCustomers: number
  activeCustomers: number
  customersWithCoordinates: number
  customersByType: CountItem[]
  customersByClassification: { classification: Classification; count: number }[]
  topGovernorates: CountItem[]
  activePlan: { id: number; name: string; version: number } | null
  territoriesInActivePlan: number
  assignedActiveCustomers: number
}

export interface CustomerType {
  id: number
  code: string
  name: string
  sortOrder: number
  isActive: boolean
}

export interface TerritoryPlan {
  id: number
  name: string
  version: number
  status: PlanStatus
  createdAt: string
}

export interface TileProviderSettings {
  name: string
  url: string
  attribution: string
  maxZoom: number
}

export interface AppSettings {
  tileProvider: TileProviderSettings
  /** No routing service is configured by default; route planning uses straight-line distance until one is. */
  routingServiceUrl: string | null
}

export interface BackupInfo {
  fileName: string
  fullPath: string
  sizeBytes: number
  createdAt: string
}
