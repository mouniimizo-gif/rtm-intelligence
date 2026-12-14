import type Database from 'better-sqlite3'
import type { Classification } from '@shared/constants'
import type { CountItem, DashboardSummary } from '@shared/types'

export function getDashboardSummary(db: Database.Database): DashboardSummary {
  const totals = db
    .prepare(
      `SELECT
         COUNT(*) AS total,
         COALESCE(SUM(status = 'active'), 0) AS active,
         COALESCE(SUM(latitude IS NOT NULL AND longitude IS NOT NULL), 0) AS withCoords
       FROM customers`
    )
    .get() as { total: number; active: number; withCoords: number }

  const customersByType = db
    .prepare(
      `SELECT ct.name AS label, COUNT(c.id) AS count
       FROM customer_types ct
       LEFT JOIN customers c ON c.customer_type_id = ct.id
       GROUP BY ct.id
       HAVING ct.is_active = 1 OR COUNT(c.id) > 0
       ORDER BY count DESC, ct.sort_order`
    )
    .all() as CountItem[]

  const classRows = db
    .prepare(
      `SELECT classification, COUNT(*) AS count FROM customers
       WHERE classification IS NOT NULL GROUP BY classification`
    )
    .all() as { classification: Classification; count: number }[]
  const customersByClassification = (['A', 'B', 'C'] as const).map((k) => ({
    classification: k,
    count: classRows.find((r) => r.classification === k)?.count ?? 0
  }))

  const topGovernorates = db
    .prepare(
      `SELECT COALESCE(NULLIF(TRIM(governorate), ''), 'Unspecified') AS label, COUNT(*) AS count
       FROM customers GROUP BY label ORDER BY count DESC LIMIT 8`
    )
    .all() as CountItem[]

  const activePlan =
    (db.prepare(`SELECT id, name, version FROM territory_plans WHERE status = 'active'`).get() as
      | { id: number; name: string; version: number }
      | undefined) ?? null

  let territoriesInActivePlan = 0
  let assignedActiveCustomers = 0
  if (activePlan) {
    territoriesInActivePlan = (
      db.prepare('SELECT COUNT(*) AS n FROM territories WHERE plan_id = ?').get(activePlan.id) as { n: number }
    ).n
    assignedActiveCustomers = (
      db
        .prepare(
          `SELECT COUNT(*) AS n FROM v_customer_current_territory v
           JOIN customers c ON c.id = v.customer_id WHERE c.status = 'active'`
        )
        .get() as { n: number }
    ).n
  }

  return {
    totalCustomers: totals.total,
    activeCustomers: totals.active,
    customersWithCoordinates: totals.withCoords,
    customersByType,
    customersByClassification,
    topGovernorates,
    activePlan,
    territoriesInActivePlan,
    assignedActiveCustomers
  }
}
