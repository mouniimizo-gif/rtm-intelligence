/** Application-wide constants shared by main, preload and renderer. */

export const APP_NAME = 'RTM Intelligence'

/** Default customer types. Users can add, rename or deactivate types later (configurable). */
export const DEFAULT_CUSTOMER_TYPES = [
  { code: 'KIOSK', name: 'Kiosk' },
  { code: 'GROCERY', name: 'Grocery' },
  { code: 'SUPERMARKET', name: 'Supermarket' },
  { code: 'CONVENIENCE', name: 'Convenience Store' },
  { code: 'HORECA', name: 'HORECA' },
  { code: 'RESTAURANT', name: 'Restaurant' },
  { code: 'CAFE', name: 'Cafe' },
  { code: 'OTHER', name: 'Other' }
] as const

export const CLASSIFICATIONS = ['A', 'B', 'C'] as const
export type Classification = (typeof CLASSIFICATIONS)[number]

export const CUSTOMER_STATUSES = ['active', 'inactive', 'prospect', 'closed'] as const
export type CustomerStatus = (typeof CUSTOMER_STATUSES)[number]

export const PLAN_STATUSES = ['draft', 'active', 'archived'] as const
export type PlanStatus = (typeof PLAN_STATUSES)[number]

export const ASSIGNMENT_METHODS = ['manual', 'auto', 'import'] as const
export type AssignmentMethod = (typeof ASSIGNMENT_METHODS)[number]

/**
 * Default map tile provider. The public OpenStreetMap tile server is NOT intended for
 * heavy or production use (see https://operations.osmfoundation.org/policies/tiles/).
 * It is a starting default only; configure a self-hosted or commercial provider in Settings.
 */
export const DEFAULT_TILE_PROVIDER = {
  name: 'OpenStreetMap (public, limited use)',
  url: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
  attribution: '&copy; OpenStreetMap contributors',
  maxZoom: 19,
  usageNotice:
    'The public OpenStreetMap tile server has a fair-use policy and is not meant for heavy production use. Configure your own tile provider for regular use.'
} as const

/** Egypt bounding box, used for coordinate sanity checks and default map view. */
export const EGYPT_BOUNDS = { minLat: 22, maxLat: 31.8, minLng: 24.6, maxLng: 37 } as const
export const DEFAULT_MAP_CENTER = { lat: 30.0444, lng: 31.2357, zoom: 11 } as const

/** Most points the map loads at once (protects memory on very large databases). */
export const MAP_POINT_LIMIT = 250_000

/** Boundary (GeoJSON) import limits. */
export const BOUNDARY_LIMITS = { maxFileBytes: 60 * 1024 * 1024, maxFeatures: 20_000, maxLayers: 30 } as const

export const BOUNDARY_KINDS = ['governorate', 'district', 'other'] as const

/** Territory management limits. */
export const TERRITORY_LIMITS = {
  /** Most territories in one plan. */
  maxPerPlan: 500,
  /** Most coordinate pairs in one territory shape (protects the database and the map). */
  maxPositions: 100_000,
  /** Overlaps smaller than this (square metres) are treated as drawing noise and not reported. */
  minOverlapM2: 100,
  code: 30,
  name: 100,
  ownerName: 100,
  notes: 1000,
  planName: 80
} as const

/** Auto Allocation limits. */
export const ALLOCATION_LIMITS = {
  minTerritories: 2,
  maxTerritories: 200,
  /** Allowed deviation from the average load, in percent. */
  minTolerancePct: 2,
  maxTolerancePct: 25,
  defaultTolerancePct: 5
} as const

export const ALLOCATION_BALANCE = ['workload', 'distance', 'outlets', 'potential'] as const
export type AllocationBalance = (typeof ALLOCATION_BALANCE)[number]

export const ALLOCATION_BALANCE_LABELS: Record<AllocationBalance, string> = {
  workload: 'Visit workload (visits × minutes per 4-week cycle)',
  distance: 'Travel distance (estimated straight-line km per 4-week cycle)',
  outlets: 'Number of outlets',
  potential: 'Total potential score'
}

/** Suggested territory colours, in the same order as the map's categorical palette. */
export const TERRITORY_COLORS = ['#257de0', '#f47230', '#00b894', '#f2a600', '#ee7fac', '#008a17', '#6a4ce2', '#ec4647'] as const

/** Days of the week as JavaScript numbers them (0 = Sunday). The working week in Egypt starts on Saturday. */
export const WEEKDAYS = [
  { day: 6, short: 'Sat', name: 'Saturday' },
  { day: 0, short: 'Sun', name: 'Sunday' },
  { day: 1, short: 'Mon', name: 'Monday' },
  { day: 2, short: 'Tue', name: 'Tuesday' },
  { day: 3, short: 'Wed', name: 'Wednesday' },
  { day: 4, short: 'Thu', name: 'Thursday' },
  { day: 5, short: 'Fri', name: 'Friday' }
] as const

/** Journey plans repeat every 4 weeks. */
export const ROUTE_CYCLE_WEEKS = 4

/**
 * Allowed visit frequencies, as visits per 4-week cycle:
 * 0 = not visited, 1 = every 4 weeks, 2 = every 2 weeks, 4 = weekly, 8 = twice a week, 12 = three times a week.
 */
export const ROUTE_FREQUENCIES = [0, 1, 2, 4, 8, 12] as const
export type RouteFrequency = (typeof ROUTE_FREQUENCIES)[number]

export const ROUTE_FREQUENCY_LABELS: Record<RouteFrequency, string> = {
  0: 'Not visited',
  1: 'Every 4 weeks',
  2: 'Every 2 weeks',
  4: 'Weekly',
  8: 'Twice a week',
  12: '3 times a week'
}

/** Route planning limits. */
export const ROUTE_LIMITS = {
  /** Most customers in one journey plan (one salesman). */
  maxCustomers: 5000,
  maxVisitsPerDay: 200,
  maxVisitMinutes: 480,
  minDayMinutes: 30,
  maxDayMinutes: 1440,
  notes: 1000,
  startLabel: 60
} as const

/**
 * Coverage Analytics: where each outlet in scope stands, from "no coordinates" to "covered".
 * Listed in the order an outlet moves through them; the first one that applies wins.
 */
export const COVERAGE_STAGES = [
  'no_coordinates',
  'no_territory_plan',
  'outside',
  'overlap',
  'pending_assignment',
  'no_journey_plan',
  'not_in_journey_plan',
  'covered'
] as const
export type CoverageStage = (typeof COVERAGE_STAGES)[number]

export const COVERAGE_STAGE_LABELS: Record<CoverageStage, string> = {
  no_coordinates: 'No coordinates',
  no_territory_plan: 'No active territory plan',
  outside: 'Outside all territories',
  overlap: 'Inside two or more territories',
  pending_assignment: 'Inside a territory, assignments not updated',
  no_journey_plan: 'Territory has no active journey plan',
  not_in_journey_plan: 'Not in the territory’s journey plan',
  covered: 'Covered by an active journey plan'
}

/** What to do about each gap (shown in the app and in the Excel export). */
export const COVERAGE_STAGE_ACTIONS: Record<CoverageStage, string> = {
  no_coordinates: 'Add latitude/longitude (Customers or Excel import)',
  no_territory_plan: 'Activate a territory plan (Territory Management)',
  outside: 'Extend a territory or pin the outlet (Territory Management)',
  overlap: 'Fix the overlapping territories or pin the outlet (Territory Management)',
  pending_assignment: 'Click "Update assignments" on the active plan (Territory Management)',
  no_journey_plan: 'Create and activate a journey plan (Route Planning)',
  not_in_journey_plan: 'Make a new journey plan version (Route Planning)',
  covered: '—'
}

export const COVERAGE_DIMENSIONS = ['territory', 'governorate', 'district', 'customerType', 'classification'] as const
export type CoverageDimension = (typeof COVERAGE_DIMENSIONS)[number]

export const COVERAGE_DIMENSION_LABELS: Record<CoverageDimension, string> = {
  territory: 'Territory',
  governorate: 'Governorate',
  district: 'District',
  customerType: 'Customer type',
  classification: 'Class'
}

export const COVERAGE_LIMITS = {
  /** Most gap rows sent to the screen; the Excel export always has all of them. */
  maxGaps: 20000
} as const

/** Backup file names made by the app: rtm-backup-YYYYMMDD-HHMMSS-mmm-<label>.db */
export const BACKUP_FILE_PATTERN = /^rtm-backup-\d{8}-\d{6}-\d{3}-[A-Za-z0-9-]{1,30}\.db$/

/** Outlet clusters (small groups of nearby outlets inside a territory). */
export const CLUSTER_LIMITS = {
  /** Outlets per cluster the automatic split aims for: the user chooses, this is the start value. */
  defaultSize: 7,
  minSize: 2,
  maxSize: 500,
  /** Most outlets in one territory that can be clustered. */
  maxOutlets: 5000,
  /** Most outlets changed in one manual action. */
  maxSelection: 10000,
  name: 80,
  notes: 500
} as const
