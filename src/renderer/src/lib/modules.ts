import {
  LayoutDashboard,
  Store,
  Map,
  Hexagon,
  Wand2,
  CalendarDays,
  Route,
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
    id: 'auto-allocation', label: 'Auto Allocation', path: '/auto-allocation', icon: Wand2, group: 'Territories', status: 'planned',
    summary: 'Suggest balanced territories automatically.',
    plannedFeatures: ['Balance by outlet count, potential or workload', 'Suggestions saved as a draft plan for review', 'Side-by-side comparison with the active plan']
  },
  {
    id: 'beat-planning', label: 'Beat Planning', path: '/beat-planning', icon: CalendarDays, group: 'Execution', status: 'planned',
    summary: 'Build weekly visit beats per territory.',
    plannedFeatures: ['Visit frequency by classification', 'Day-of-week beats', 'Workload balancing per Brand Ambassador']
  },
  {
    id: 'route-planning', label: 'Route Planning', path: '/route-planning', icon: Route, group: 'Execution', status: 'planned',
    summary: 'Order visits within a beat.',
    plannedFeatures: ['Visit sequencing using straight-line distance', 'Road distance and travel time only when a routing service is configured']
  },
  {
    id: 'coverage', label: 'Coverage Analytics', path: '/coverage', icon: Radar, group: 'Execution', status: 'planned',
    summary: 'Measure coverage and white space.',
    plannedFeatures: ['Coverage by governorate, district and territory', 'Unassigned outlets', 'Potential vs. coverage gaps']
  },
  {
    id: 'settings', label: 'Settings & Backup', path: '/settings', icon: Settings, group: 'System', status: 'planned',
    summary: 'Configure the app and protect your data.',
    plannedFeatures: ['Customer types', 'Create and restore backups', 'Database information', 'Map tile provider (available now in Geographic Explorer › Map background)']
  }
]

export const MODULE_GROUPS: AppModule['group'][] = ['Overview', 'Master Data', 'Territories', 'Execution', 'System']
