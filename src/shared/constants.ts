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
