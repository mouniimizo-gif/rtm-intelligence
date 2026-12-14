import type { FeatureCollection, MultiPolygon, Polygon } from 'geojson'
import type { Classification, CustomerStatus, PlanStatus } from './constants'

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
  /** When false the map shows no background tiles (works fully offline): points and boundaries only. */
  basemapEnabled: boolean
}

export interface BackupInfo {
  fileName: string
  fullPath: string
  sizeBytes: number
  createdAt: string
}

export interface Customer {
  id: number
  /** Stable internal identifier (UUID); never changes. */
  uid: string
  customerCode: string
  name: string
  customerTypeId: number
  customerTypeName: string
  classification: Classification | null
  potentialScore: number | null
  status: CustomerStatus
  address: string | null
  governorate: string | null
  district: string | null
  latitude: number | null
  longitude: number | null
  phone: string | null
  notes: string | null
  /** Territory in the active plan, if any (read-only here; managed in Territory Management). */
  territoryName: string | null
  createdAt: string
  updatedAt: string
}

export const CUSTOMER_SORT_FIELDS = [
  'customerCode',
  'name',
  'customerType',
  'classification',
  'potentialScore',
  'status',
  'governorate',
  'district',
  'updatedAt'
] as const
export type CustomerSortField = (typeof CUSTOMER_SORT_FIELDS)[number]

export interface CustomerFilter {
  /** Free text: matches code, name, address, governorate, district and phone (Arabic spelling variants folded). */
  search?: string
  customerTypeIds?: number[]
  /** 'none' = not classified. */
  classifications?: (Classification | 'none')[]
  statuses?: CustomerStatus[]
  governorate?: string
  district?: string
  coordinates?: 'any' | 'with' | 'without'
}

export interface CustomerListQuery extends CustomerFilter {
  sortBy?: CustomerSortField
  sortDir?: 'asc' | 'desc'
  offset?: number
  limit?: number
}

export interface CustomerListResult {
  rows: Customer[]
  /** Number of customers matching the filter (all pages). */
  total: number
  offset: number
  limit: number
}

export interface CustomerFacets {
  governorates: string[]
  districts: { governorate: string | null; district: string }[]
}

/** Result of a call that shows a Save dialog. */
export type SaveFileResult = { cancelled: true } | { cancelled: false; filePath: string; rowCount: number }

export type ImportIssueSeverity = 'error' | 'warning'

export interface ImportIssue {
  /** Excel row number, as shown in Excel. */
  row: number
  column: string | null
  severity: ImportIssueSeverity
  message: string
}

export interface ImportPreviewRow {
  row: number
  customerCode: string
  name: string
  customerType: string
  classification: string
  governorate: string
  district: string
  latitude: number | null
  longitude: number | null
  /** 'new' = will be added; 'existing' = code already in the database; 'error' = will not be imported. */
  action: 'new' | 'existing' | 'error'
  hasWarning: boolean
}

export interface ImportPreview {
  token: string
  fileName: string
  sheetName: string
  /** Data rows found (blank rows are ignored). */
  totalRows: number
  /** Valid rows whose code is not in the database yet. */
  newRows: number
  /** Valid rows whose code already exists in the database. */
  existingRows: number
  errorRows: number
  warningRows: number
  /** Header cells that are not recognised (their data is ignored). */
  ignoredColumns: string[]
  /** Optional columns not present in the file. */
  missingOptionalColumns: string[]
  issues: ImportIssue[]
  totalIssues: number
  sample: ImportPreviewRow[]
}

export type DuplicateMode = 'skip' | 'update'

export interface ImportResult {
  batchId: number
  inserted: number
  updated: number
  /** Existing codes left unchanged because "skip" was chosen. */
  skippedExisting: number
  /** Rows with errors, not imported. */
  errorRows: number
  /** Safety backup taken just before the import changed the database. */
  backupFileName: string
}

export interface ImportBatch {
  id: number
  fileName: string
  importedAt: string
  duplicateMode: DuplicateMode
  totalRows: number
  inserted: number
  updated: number
  skippedExisting: number
  errorRows: number
  backupFileName: string | null
}

/**
 * Customers with coordinates for the map, in a compact column layout (one array per field,
 * same index = same customer) so 10,000+ points cross the IPC bridge quickly.
 */
export interface MapPoints {
  ids: number[]
  codes: string[]
  names: string[]
  lat: number[]
  lng: number[]
  typeIds: number[]
  classifications: (Classification | null)[]
  statuses: CustomerStatus[]
}

export interface MapPointsResult {
  points: MapPoints
  /** Customers matching the filter (with and without coordinates). */
  totalMatching: number
  /** Matching customers that have no coordinates (not on the map). */
  withoutCoordinates: number
  /** Points outside the Egypt bounding box (usually swapped or mistyped coordinates). */
  outOfBounds: number
  /** True when more points matched than the map limit; only the first MAP_POINT_LIMIT are returned. */
  truncated: boolean
}

export type BoundaryKind = 'governorate' | 'district' | 'other'

export interface BoundaryLayerInfo {
  id: number
  name: string
  kind: BoundaryKind
  /** Where the data comes from and its licence, as entered by the user. */
  sourceNote: string
  fileName: string
  /** Feature property used as the area name, if one was found. */
  nameProperty: string | null
  featureCount: number
  /** [minLng, minLat, maxLng, maxLat] */
  bbox: [number, number, number, number]
  importedAt: string
}

export interface BoundaryImportResult {
  layer: BoundaryLayerInfo
  /** Non-blocking findings, e.g. non-polygon features that were skipped. */
  warnings: string[]
}

export interface BoundaryLayerData {
  id: number
  /** GeoJSON FeatureCollection of Polygon / MultiPolygon features. */
  geojson: BoundaryFeatureCollection
}

export type BoundaryFeatureCollection = FeatureCollection<Polygon | MultiPolygon>
