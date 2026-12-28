import type { FeatureCollection, MultiPolygon, Polygon } from 'geojson'
import type { Classification, CoverageDimension, CoverageStage, CustomerStatus, PlanStatus } from './constants'
import type { RouteSettings } from './routeSchema'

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
  /** Set when a backup restore was applied (or failed) at this start. */
  lastRestore: RestoreOutcome | null
  /** File name of the automatic daily backup taken at this start, if any. */
  autoBackup: string | null
}

/** A restore requested in Settings, applied at the next start. */
export interface PendingRestore {
  fileName: string
  requestedAt: string
  /** The backup of the data as it was just before the restore was requested. */
  preRestoreBackup: string
}

export interface RestoreOutcome {
  ok: boolean
  fileName: string | null
  preRestoreBackup: string | null
  message: string
}

export interface DatabaseInfo {
  databasePath: string
  dataDirectory: string
  backupDirectory: string
  /** Database file plus its write-ahead log. */
  sizeBytes: number
  schemaVersion: number
  appVersion: string
  electronVersion: string
  counts: CountItem[]
  backupCount: number
  backupBytes: number
  lastBackupAt: string | null
  pendingRestore: PendingRestore | null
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
  /** Take a backup when the app starts if the newest backup is older than a day. */
  autoBackupDaily: boolean
  /** Outlet colours on the map chosen by a person, keyed "type:<id>", "classification:<A|B|C|none>" or "status:<status>". */
  categoryColors: Record<string, string>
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

// ---------------------------------------------------------------- territories

export type TerritoryGeometry = Polygon | MultiPolygon
export type PlanSource = 'manual' | 'auto' | 'mixed'

export interface TerritoryPlanSummary {
  id: number
  name: string
  version: number
  status: PlanStatus
  /** manual = drawn by hand; auto = created by Auto Allocation; mixed = both. */
  source: PlanSource
  basedOnPlanId: number | null
  notes: string | null
  createdAt: string
  activatedAt: string | null
  archivedAt: string | null
  territoryCount: number
}

export interface Territory {
  id: number
  planId: number
  code: string
  name: string
  /** Salesman / Brand Ambassador responsible for the territory. */
  ownerName: string | null
  color: string
  notes: string | null
  geometry: TerritoryGeometry | null
  /** The territory this one was copied from (previous version of the plan), if any. */
  copiedFromId: number | null
  createdAt: string
  updatedAt: string
}

export interface TerritoryPlanDetail {
  plan: TerritoryPlanSummary
  territories: Territory[]
}

/**
 * How a customer is placed in a plan:
 *  inside  = inside exactly one territory
 *  manual  = pinned to a territory by a person (kept when boundaries change)
 *  overlap = inside two or more territories (not assigned until resolved)
 *  outside = inside no territory
 *  pending = (active plan only) the boundaries place it in a territory, but the stored
 *            assignment is different or missing; "Update assignments" applies it
 */
export type AssignmentState = 'inside' | 'manual' | 'overlap' | 'outside' | 'pending'

export interface TerritoryStats {
  territoryId: number
  customers: number
  activeCustomers: number
  classA: number
  classB: number
  classC: number
  /** Sum of potential scores (customers without a score count as 0). */
  potentialSum: number
}

export interface TerritoryOverlap {
  territoryAId: number
  territoryBId: number
  areaKm2: number
}

export interface PlanAnalysis {
  planId: number
  status: PlanStatus
  /** Customers that can be placed (have coordinates and are not closed), column layout. */
  assignment: {
    customerIds: number[]
    /** Territory each customer is (or for a draft: would be) assigned to. */
    territoryIds: (number | null)[]
    states: AssignmentState[]
  }
  territories: TerritoryStats[]
  assigned: number
  unassigned: number
  inOverlap: number
  manualPins: number
  /** Not-closed customers without coordinates: they cannot be placed in a territory. */
  withoutCoordinates: number
  /** Active plan only: customers whose stored assignment differs from the boundaries. */
  pendingChanges: number
  overlaps: TerritoryOverlap[]
}

export interface AssignmentUpdateResult {
  /** New assignment rows written. */
  added: number
  /** Assignment rows closed (kept as history). */
  closed: number
  unchanged: number
  assigned: number
  unassigned: number
  inOverlap: number
}

/** What Auto Allocation will work with (read-only, shown in the dialog). */
export interface AllocationInfo {
  /** Not-closed outlets with coordinates: they are split and placed. */
  outlets: number
  active: number
  prospects: number
  inactive: number
  /** Distinct coordinates (outlets at the same spot always stay together). */
  locations: number
  /** Not-closed outlets without coordinates: cannot be allocated. */
  withoutCoordinates: number
  /** Outlets with a potential score (potential balance). */
  withPotential: number
  activePlan: { id: number; name: string; version: number; territoryCount: number; pins: number; owners: number } | null
  /** Settings of the latest journey plan, if any, else the defaults (visits and minutes by class). */
  suggestedFrequency: { A: number; B: number; C: number; none: number }
  suggestedVisitMinutes: { A: number; B: number; C: number; none: number }
}

export interface AllocatedTerritorySummary {
  territoryId: number
  code: string
  name: string
  ownerName: string | null
  outlets: number
  /** Balanced figure (minutes per cycle, outlets or potential). */
  load: number
  /** Deviation from the average load, percent (+ heavier, − lighter). */
  deviationPct: number
  /**
   * Estimated straight-line km driven between outlets per 4-week cycle (visits × distance to the
   * nearest other outlet location). Not a road distance.
   */
  travelKm: number
  /** Straight-line km from the territory centre: average and largest. */
  meanKm: number
  maxKm: number
  /** Code and name of the active-plan territory it took most outlets from. */
  takenOverFrom: string | null
}

export interface AutoAllocationResult {
  plan: TerritoryPlanSummary
  balanceBy: 'workload' | 'distance' | 'outlets' | 'potential'
  totalLoad: number
  targetLoad: number
  /** Largest deviation from the average, percent. */
  maxDeviationPct: number
  territories: AllocatedTerritorySummary[]
  /** Outlets split (not closed, with coordinates). */
  outlets: number
  pinsKept: number
  /** Pins of the active plan whose territory has no successor (fewer territories) or whose outlet is closed / has no coordinates. */
  pinsDropped: number
  durationMs: number
}

export interface PlanActivationResult {
  plan: TerritoryPlanSummary
  previousPlanId: number | null
  assignments: AssignmentUpdateResult
  backupFileName: string
}

export interface AssignmentHistoryEntry {
  id: number
  planId: number
  planName: string
  planVersion: number
  planStatus: PlanStatus
  territoryId: number
  territoryCode: string
  territoryName: string
  method: 'manual' | 'auto' | 'import'
  reason: string | null
  assignedAt: string
  unassignedAt: string | null
  endReason: string | null
}

// ---------------------------------------------------------------- route planning (journey plans)

export interface RoutePlanSummary {
  id: number
  territoryId: number
  territoryCode: string
  territoryName: string
  /** Salesman / Brand Ambassador (the territory owner). */
  ownerName: string | null
  territoryColor: string
  territoryPlanId: number
  territoryPlanName: string
  territoryPlanVersion: number
  /** When this is not 'active', the territory plan was replaced and the journey plan is outdated. */
  territoryPlanStatus: PlanStatus
  version: number
  status: PlanStatus
  basedOnId: number | null
  notes: string | null
  createdAt: string
  generatedAt: string | null
  activatedAt: string | null
  archivedAt: string | null
  /** Customers with at least one visit. */
  customerCount: number
  /** Visits per 4-week cycle. */
  visitCount: number
}

export interface RouteTerritoryRow {
  territoryId: number
  code: string
  name: string
  ownerName: string | null
  color: string
  /** Active customers assigned to the territory (with coordinates). */
  activeCustomers: number
  prospects: number
  /** Journey plans of this territory, newest version first. */
  plans: RoutePlanSummary[]
}

export interface RouteOverview {
  /** The active territory plan (journey plans are made for its territories). */
  territoryPlan: { id: number; name: string; version: number } | null
  territories: RouteTerritoryRow[]
  /** Active or draft journey plans whose territory plan has since been replaced. */
  outdated: RoutePlanSummary[]
}

export interface RouteCustomer {
  id: number
  code: string
  name: string
  classification: Classification | null
  status: CustomerStatus
  typeName: string
  address: string | null
  district: string | null
  lat: number
  lng: number
  /** Visits per 4-week cycle under the plan's settings. */
  frequency: number
  /** Minutes per visit under the plan's settings. */
  visitMinutes: number
  /** The outlet's cluster in this territory (Outlet Clusters), if any. */
  clusterCode: string | null
}

export interface RouteVisit {
  customerId: number
  /** 1–4 */
  week: number
  /** JavaScript day number (0 = Sunday … 6 = Saturday). */
  weekday: number
  /** Visit order within the day, from 1. */
  sequence: number
  /** Moved to this day by a person. */
  manual: boolean
  /** Km from the previous stop (or the start point); only set when road distances are available. */
  km?: number
  /** False when no road route was found and `km` is a straight line. */
  kmByRoad?: boolean
}

export interface RouteDayStats {
  week: number
  weekday: number
  visits: number
  /** Minutes at outlets (travel not included). */
  minutes: number
  /** Straight-line distance of the day's visit order in km (from/to the start point when set). NOT a road distance. */
  straightKm: number
  /** Road km of the day (straight line for legs without a road route); null without road data. */
  roadKm: number | null
  legsWithoutRoad: number
  overVisits: boolean
  overMinutes: boolean
}

export interface RouteSummaryStats {
  /** Customers in the territory that this plan covers (active, plus prospects if chosen). */
  eligibleCustomers: number
  /** Customers with at least one visit in the plan. */
  plannedCustomers: number
  /** Eligible customers whose class frequency is 0 (not visited). */
  notVisited: number
  visitsPerCycle: number
  /** Working days in the 4-week cycle. */
  workingDays: number
  avgVisitsPerDay: number
  minDayVisits: number
  maxDayVisits: number
  /** Visits the frequencies need per cycle vs. the most the days allow (max visits per day × working days). */
  requiredVisits: number
  capacityVisits: number
  totalStraightKm: number
  /** Null without road data. */
  totalRoadKm: number | null
  daysOverLimit: number
}

export interface RoutePlanDetail {
  plan: RoutePlanSummary
  settings: RouteSettings
  /** Number of outlet clusters in the territory now (0 = none made yet). */
  clusterCount: number
  /** Clusters whose outlets are visited on more than one weekday (2–3 visits a week outlets ignored). */
  clustersOnSeveralDays: { code: string; weekdays: number[] }[]
  territory: Territory
  customers: RouteCustomer[]
  visits: RouteVisit[]
  days: RouteDayStats[]
  summary: RouteSummaryStats
  /**
   * Differences between the plan and the territory's current customers (null when the territory
   * plan was replaced). missing = in the territory, should be visited, not in the plan;
   * extra = in the plan but no longer in the territory, closed or no longer eligible.
   */
  changes: { missing: number[]; extra: number[] } | null
  /** Set when km are road distances; null when only straight-line km are available. */
  roads: { dataDate: string | null; legsWithoutRoad: number } | null
}

// ---------------------------------------------------------------- road distances

export type RoadUpdatePhase = 'download' | 'extract' | 'partition' | 'customize' | 'check'

export interface RoadMapInfo {
  /** Date of the OpenStreetMap data, or null when the file did not say. */
  dataDate: string | null
  source: string
  updatedAt: string
  sizeBytes: number
}

export interface RoadStatus {
  engineInstalled: boolean
  /** The road map in use, or null when none has been prepared yet. */
  map: RoadMapInfo | null
  /** The running update, or null. */
  update: { phase: RoadUpdatePhase; percent: number | null } | null
  lastError: string | null
  freeMemoryBytes: number
  totalMemoryBytes: number
  /** Memory needed while roads are prepared. */
  neededMemoryBytes: number
}

export interface RouteActivationResult {
  plan: RoutePlanSummary
  /** Journey plans archived by this activation (previous active plan of the salesman). */
  archivedIds: number[]
  backupFileName: string
}

// ---------------------------------------------------------------- coverage analytics

/** Coverage figures for one group of outlets (or all of them). */
export interface CoverageFigures {
  /** Outlets in scope: status active (+ prospect when included). Closed and inactive are never in scope. */
  outlets: number
  withCoordinates: number
  /** With an open assignment to a territory of the active territory plan. */
  assigned: number
  /** With at least one visit in the active journey plan of their territory. */
  covered: number
  /** Planned visits per 4-week cycle (covered outlets only). */
  visitsPerCycle: number
  classA: number
  classACovered: number
  /** Sum of potential scores (0–100) of outlets that have one. */
  potentialTotal: number
  potentialCovered: number
  /** Outlets without a potential score. */
  unscored: number
}

export interface CoverageRow extends CoverageFigures {
  key: string
  label: string
  /** Salesman for a territory, governorate for a district. */
  detail: string | null
}

export interface CoverageGap {
  customerId: number
  code: string
  name: string
  typeName: string
  classification: Classification | null
  potential: number | null
  status: CustomerStatus
  governorate: string | null
  district: string | null
  /** The outlet's territory (assigned) or the territories that contain it (overlap / not yet assigned). */
  territoryCodes: string[]
  ownerName: string | null
  stage: Exclude<CoverageStage, 'covered'>
}

export interface CoverageReport {
  generatedAt: string
  includeProspects: boolean
  territoryPlan: { id: number; name: string; version: number } | null
  territoryCount: number
  /** Territories of the active plan that have an active journey plan. */
  territoriesWithJourneyPlan: number
  totals: CoverageFigures
  stages: Record<CoverageStage, number>
  dimensions: Record<CoverageDimension, CoverageRow[]>
  /** Uncovered outlets, highest potential first (class A before B, C, none on ties). */
  gaps: CoverageGap[]
  /** True when the gap list was cut at COVERAGE_LIMITS.maxGaps (the Excel export has all of them). */
  gapsTruncated: boolean
}

// ---------------------------------------------------------------- outlet clusters

export interface ClusterTerritoryRow {
  territoryId: number
  code: string
  name: string
  ownerName: string | null
  color: string
  /** Active outlets and prospects assigned to the territory, with coordinates. */
  activeCustomers: number
  prospects: number
  clusterCount: number
  /** Outlets of the territory (in scope) that are in a cluster. */
  clusteredCustomers: number
}

export interface ClusterOverview {
  /** The active territory plan (clusters are made for its territories). */
  territoryPlan: { id: number; name: string; version: number } | null
  territories: ClusterTerritoryRow[]
}

export interface ClusterCustomer {
  id: number
  code: string
  name: string
  classification: Classification | null
  status: CustomerStatus
  typeName: string
  address: string | null
  district: string | null
  lat: number
  lng: number
  clusterId: number | null
  /**
   * false = the outlet is in a cluster but no longer belongs to the territory now (moved, closed,
   * inactive or lost its coordinates). It is still listed so it can be removed from the cluster.
   */
  inScope: boolean
}

export interface OutletCluster {
  id: number
  code: string
  name: string | null
  source: 'auto' | 'manual'
  /** Locked clusters are kept when the automatic split is redone. */
  locked: boolean
  notes: string | null
  /** The colour on the map: the one a person chose, else an automatic one. */
  color: string
  /** true when a person chose the colour. */
  customColor: boolean
  outletCount: number
  classCounts: { A: number; B: number; C: number; none: number }
  /** Straight-line km of a short path through the cluster's outlets (not a road distance). */
  straightKm: number
  /** Farthest straight-line distance from the cluster's middle to one of its outlets, in km. */
  radiusKm: number
  createdAt: string
  updatedAt: string
}

export interface ClusterDetail {
  territory: Territory
  territoryPlan: { id: number; name: string; version: number; status: PlanStatus }
  /** Clusters can be changed (the territory is in the active plan). */
  editable: boolean
  clusters: OutletCluster[]
  customers: ClusterCustomer[]
  /** Clusters of the territory this one was copied from (previous plan version) that can be copied in. */
  previousClusters: number
}

export interface ClusterAutoResult {
  created: number
  /** Outlets placed into the new clusters. */
  clusteredCustomers: number
  /** Clusters removed (redo only). */
  removedClusters: number
  /** Backup taken before clusters were removed (redo only). */
  backupFileName: string | null
}
