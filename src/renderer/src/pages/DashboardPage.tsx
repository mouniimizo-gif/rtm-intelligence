import { Info, AlertTriangle } from 'lucide-react'
import { Link } from 'react-router-dom'
import { useIpc } from '../lib/api'
import { percent, selectDashboardData } from '../lib/demoData'
import { formatNumber, formatPercent } from '../lib/format'
import { StatTile } from '../components/StatTile'
import { BarList } from '../components/BarList'

// Ordinal ramp for A > B > C (one hue, dark to light).
const CLASS_COLORS = { A: '#1757ac', B: '#257de0', C: '#84b9f3' } as const

export function DashboardPage() {
  const summary = useIpc(() => window.rtm.dashboard.getSummary())

  if (summary.status === 'loading') return <p className="muted">Loading dashboard…</p>
  if (summary.status === 'error') {
    return (
      <div className="alert alert-error" role="alert">
        <AlertTriangle size={18} aria-hidden="true" />
        <span>Could not load the dashboard: {summary.message}</span>
        <button className="btn" onClick={summary.reload}>Retry</button>
      </div>
    )
  }

  const { data, isDemo } = selectDashboardData(summary.data)
  const geocodedPct = percent(data.customersWithCoordinates, data.totalCustomers)
  const coveragePct = data.activePlan ? percent(data.assignedActiveCustomers, data.activeCustomers) : null
  const classTotal = data.customersByClassification.reduce((s, c) => s + c.count, 0)

  return (
    <div className="dashboard">
      {isDemo && (
        <div className="demo-banner" role="status">
          <Info size={18} aria-hidden="true" />
          <div>
            <strong>Demo data — for illustration only.</strong> Your local database has no customers yet, so this
            dashboard shows invented sample figures. Real figures appear automatically once customers are{' '}
            <Link to="/customers">added</Link> or <Link to="/import-export">imported from Excel</Link>.
          </div>
        </div>
      )}

      <div className="stat-grid">
        <StatTile isDemo={isDemo} label="Total outlets" value={formatNumber(data.totalCustomers)}
          detail={`${formatNumber(data.activeCustomers)} active`} />
        <StatTile isDemo={isDemo} label="Geo-coded outlets" value={formatPercent(geocodedPct)}
          detail={`${formatNumber(data.customersWithCoordinates)} with coordinates`} />
        <StatTile isDemo={isDemo} label="Territory coverage" value={formatPercent(coveragePct)}
          detail={data.activePlan ? `${formatNumber(data.assignedActiveCustomers)} active outlets assigned` : 'No active territory plan'} />
        <StatTile isDemo={isDemo} label="Active territory plan"
          value={data.activePlan ? `${data.territoriesInActivePlan} territories` : '—'}
          detail={data.activePlan ? `${data.activePlan.name} · v${data.activePlan.version}` : 'Create one in Territory Management'} />
      </div>

      <div className="panel-grid">
        <section className="card">
          <header className="card-header">
            <h2>Outlets by customer type</h2>
            {isDemo && <span className="demo-chip">Demo</span>}
          </header>
          <BarList items={data.customersByType.map((t) => ({ label: t.label, value: t.count }))} total={data.totalCustomers} />
        </section>

        <section className="card">
          <header className="card-header">
            <h2>Outlets by classification</h2>
            {isDemo && <span className="demo-chip">Demo</span>}
          </header>
          <BarList
            items={data.customersByClassification.map((c) => ({ label: `Class ${c.classification}`, value: c.count, color: CLASS_COLORS[c.classification] }))}
            total={classTotal}
            emptyText="No outlets are classified yet"
          />
        </section>

        <section className="card">
          <header className="card-header">
            <h2>Top governorates</h2>
            {isDemo && <span className="demo-chip">Demo</span>}
          </header>
          <BarList items={data.topGovernorates.map((g) => ({ label: g.label, value: g.count }))} total={data.totalCustomers} />
        </section>
      </div>
    </div>
  )
}
