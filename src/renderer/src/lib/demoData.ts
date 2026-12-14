import type { DashboardSummary } from '@shared/types'

/**
 * ILLUSTRATIVE DEMO DATA ONLY. These numbers are invented to preview the dashboard
 * layout. They are never written to the database and are shown only while the
 * database contains no customers, always with a visible "Demo data" label.
 */
export const DEMO_DASHBOARD_SUMMARY: DashboardSummary = {
  totalCustomers: 10480,
  activeCustomers: 9612,
  customersWithCoordinates: 9935,
  customersByType: [
    { label: 'Kiosk', count: 3920 },
    { label: 'Grocery', count: 2860 },
    { label: 'Supermarket', count: 1140 },
    { label: 'Convenience Store', count: 890 },
    { label: 'Cafe', count: 610 },
    { label: 'Restaurant', count: 540 },
    { label: 'HORECA', count: 330 },
    { label: 'Other', count: 190 }
  ],
  customersByClassification: [
    { classification: 'A', count: 1260 },
    { classification: 'B', count: 3870 },
    { classification: 'C', count: 5350 }
  ],
  topGovernorates: [
    { label: 'Cairo', count: 3410 },
    { label: 'Giza', count: 2280 },
    { label: 'Alexandria', count: 1730 },
    { label: 'Qalyubia', count: 1090 },
    { label: 'Dakahlia', count: 760 },
    { label: 'Sharqia', count: 620 },
    { label: 'Gharbia', count: 590 }
  ],
  activePlan: { id: 0, name: 'Demo Plan 2027', version: 3 },
  territoriesInActivePlan: 42,
  assignedActiveCustomers: 8940
}

/** Uses real data when the database has customers; otherwise falls back to labelled demo data. */
export function selectDashboardData(real: DashboardSummary): { data: DashboardSummary; isDemo: boolean } {
  return real.totalCustomers > 0 ? { data: real, isDemo: false } : { data: DEMO_DASHBOARD_SUMMARY, isDemo: true }
}

export function percent(part: number, whole: number): number | null {
  if (whole <= 0) return null
  return Math.round((part / whole) * 1000) / 10
}
