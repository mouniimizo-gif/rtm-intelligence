import {
  LayoutDashboard,
  Store,
  Map,
  Hexagon,
  Wand2,
  Route,
  Boxes,
  Radar,
  FileSpreadsheet,
  Settings,
  type LucideIcon
} from 'lucide-react'

export interface AppModule {
  id: string
  label: string
  path: string
  icon: LucideIcon
  group: 'Overview' | 'Master Data' | 'Territories' | 'Execution' | 'System'
  status: 'available' | 'planned'
  summary: string
  plannedFeatures: string[]
}

export const MODULES: AppModule[] = [
  {
    id: 'dashboard', label: 'Dashboard', path: '/dashboard', icon: LayoutDashboard, group: 'Overview', status: 'available',
    summary: 'Key coverage and distribution indicators.', plannedFeatures: []
  },
  {
    id: 'customers', label: 'Customers', path: '/customers', icon: Store, group: 'Master Data', status: 'available',
    summary: 'Create, search and maintain customer outlets.',
    plannedFeatures: ['Fast searchable table for 10,000+ outlets', 'Add / edit with validation', 'Arabic names and addresses', 'Configurable customer types', 'Classification A/B/C, potential score and status']
  },
  {
    id: 'import-export', label: 'Excel Import / Export', path: '/import-export', icon: FileSpreadsheet, group: 'Master Data', status: 'available',
    summary: 'Bulk load and extract customer data with Excel.',
    plannedFeatures: ['Template download', 'Preview before import', 'Row-level validation and error report', 'Duplicate detection by customer code and location', 'Export filtered lists']
  },
  {
    id: 'geo-explorer', label: 'Geographic Explorer', path: '/geo-explorer', icon: Map, group: 'Master Data', status: 'available',
    summary: 'See your outlets on the map, filter and inspect them.',
    plannedFeatures: ['Leaflet map with configurable tile provider', 'Clustered outlet markers', 'Filters shared with the customer list', 'Missing or out-of-bounds coordinate report', 'Imported governorate / district boundaries']
  },
  {
    id: 'territories', label: 'Territory Management', path: '/territories', icon: Hexagon, group: 'Territories', status: 'available',
    summary: 'Draw territories, assign customers and version your plans.',
    plannedFeatures: ['Draw and edit territory polygons', 'Versioned plans (draft / active / archived)', 'Point-in-polygon assignment with Turf.js', 'Assignment history']
  },
  {
    id: 'auto-allocation', label: 'Auto Allocation', path: '/auto-allocation', icon: Wand2, group: 'Territories', status: 'available',
    summary: 'Split your outlets into balanced, compact territories, saved as a draft plan to review.',
    plannedFeatures: ['Balance by visit workload, outlet count or potential', 'Compact, connected territories without gaps or overlaps', 'Salesmen and key-account pins kept from the active plan', 'Saved as a new draft plan for review; never activated automatically']
  },
  {
    id: 'clusters', label: 'Outlet Clusters', path: '/clusters', icon: Boxes, group: 'Territories', status: 'available',
    summary: 'Cut a territory into small groups of nearby outlets (beats), automatically or by hand.',
    plannedFeatures: ['Automatic split with any number of outlets per cluster', 'Select outlets on the map or in the list and group them', 'Move, remove, rename, colour and lock clusters', 'Excel export in visiting order']
  },
  {
    id: 'route-planning', label: 'Route Planning', path: '/route-planning', icon: Route, group: 'Execution', status: 'available',
    summary: 'Journey plans: which outlets each salesman visits on which day, and in what order.',
    plannedFeatures: ['Visit frequency by classification', 'Day-of-week beats over a 4-week cycle', 'Workload balancing per salesman', 'Visit order using straight-line distance', 'Road distance and travel time only when a routing service is configured']
  },
  {
    id: 'coverage', label: 'Coverage Analytics', path: '/coverage', icon: Radar, group: 'Execution', status: 'available',
    summary: 'Which outlets are covered by territories and journey plans, and where the gaps are.',
    plannedFeatures: ['Coverage by territory, governorate, district, customer type and class', 'Reason for every uncovered outlet', 'Potential covered vs. potential gap', 'Excel export of the full gap list']
  },
  {
    id: 'settings', label: 'Settings & Backup', path: '/settings', icon: Settings, group: 'System', status: 'available',
    summary: 'Back up and restore your data, check the database, manage lists and the map background.',
    plannedFeatures: ['Create and restore backups', 'Automatic daily backup', 'Database information and check', 'Customer types', 'Map background']
  }
]

export const MODULE_GROUPS: AppModule['group'][] = ['Overview', 'Master Data', 'Territories', 'Execution', 'System']
