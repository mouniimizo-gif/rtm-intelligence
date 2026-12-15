import { useCallback, useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { AlertTriangle, ArrowDown, ArrowUp, CheckCircle2, FileSpreadsheet, Info, RefreshCw, Search } from 'lucide-react'
import {
  COVERAGE_DIMENSION_LABELS,
  COVERAGE_DIMENSIONS,
  COVERAGE_STAGE_ACTIONS,
  COVERAGE_STAGE_LABELS,
  COVERAGE_STAGES,
  type CoverageDimension,
  type CoverageStage
} from '@shared/constants'
import { share } from '@shared/coverage'
import type { CoverageReport, CoverageRow } from '@shared/types'
import { StatTile } from '../components/StatTile'
import { formatNumber, formatPercent } from '../lib/format'
import { STATUS_LABELS } from '../lib/labels'
import { filterGaps, potentialGap, sortCoverageRows, type CoverageSortKey } from '../lib/coverageLogic'

/** Rows of the gap list drawn at once (the Excel export has all of them). */
const GAP_ROWS_SHOWN = 200

/** Choices kept while the app is open, so returning to the page shows the same view. */
const remembered: { includeProspects: boolean; dimension: CoverageDimension } = { includeProspects: false, dimension: 'territory' }

type Message = { kind: 'success' | 'error'; text: string }

const GAP_STAGES = COVERAGE_STAGES.filter((s): s is Exclude<CoverageStage, 'covered'> => s !== 'covered')

function Meter({ value }: { value: number | null }) {
  return (
    <span className="coverage-meter" aria-hidden="true">
      <span style={{ width: `${Math.max(0, Math.min(100, value ?? 0))}%` }} />
    </span>
  )
}

export function CoveragePage() {
  const [includeProspects, setIncludeProspects] = useState(remembered.includeProspects)
  const [dimension, setDimension] = useState<CoverageDimension>(remembered.dimension)
  const [report, setReport] = useState<CoverageReport | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<Message | null>(null)
  const [sort, setSort] = useState<{ key: CoverageSortKey; dir: 'asc' | 'desc' }>({ key: 'gap', dir: 'desc' })
  const [stageFilter, setStageFilter] = useState<CoverageStage | 'all'>('all')
  const [search, setSearch] = useState('')

  const load = useCallback(async (prospects: boolean) => {
    setLoading(true)
    const res = await window.rtm.coverage.get({ includeProspects: prospects })
    setLoading(false)
    if (!res.ok) {
      setError(res.error.message)
      return
    }
    setError(null)
    setReport(res.data)
  }, [])

  useEffect(() => {
    remembered.includeProspects = includeProspects
    void load(includeProspects)
  }, [includeProspects, load])

  useEffect(() => {
    remembered.dimension = dimension
  }, [dimension])

  const rows = useMemo(() => (report ? sortCoverageRows(report.dimensions[dimension], sort.key, sort.dir) : []), [report, dimension, sort])
  const gaps = useMemo(() => (report ? filterGaps(report.gaps, stageFilter, search) : []), [report, stageFilter, search])

  async function exportExcel() {
    setBusy(true)
    const res = await window.rtm.coverage.exportToExcel({ includeProspects })
    setBusy(false)
    if (!res.ok) setMessage({ kind: 'error', text: `Export failed: ${res.error.message}` })
    else if (!res.data.cancelled) setMessage({ kind: 'success', text: `Saved the coverage report with ${formatNumber(res.data.rowCount)} gap rows to ${res.data.filePath}` })
  }

  function toggleSort(key: CoverageSortKey) {
    setSort((s) => (s.key === key ? { key, dir: s.dir === 'asc' ? 'desc' : 'asc' } : { key, dir: key === 'label' ? 'asc' : 'desc' }))
  }

  function showStage(stage: CoverageStage) {
    setStageFilter(stage)
    document.getElementById('coverage-gaps')?.scrollIntoView?.({ behavior: 'smooth', block: 'start' })
  }

  const header = (key: CoverageSortKey, label: string, className?: string) => (
    <th className={className} aria-sort={sort.key === key ? (sort.dir === 'asc' ? 'ascending' : 'descending') : undefined}>
      <button type="button" onClick={() => toggleSort(key)}>
        {label}
        {sort.key === key && (sort.dir === 'asc' ? <ArrowUp size={12} aria-hidden="true" /> : <ArrowDown size={12} aria-hidden="true" />)}
      </button>
    </th>
  )

  const t = report?.totals
  const detailHeader = dimension === 'territory' ? 'Salesman' : dimension === 'district' ? 'Governorate' : null
  const gapCount = t ? t.outlets - t.covered : 0

  return (
    <div className="page coverage-page">
      <div className="toolbar">
        <label className="checkbox-row">
          <input type="checkbox" checked={includeProspects} onChange={(e) => setIncludeProspects(e.target.checked)} />
          Include prospects
        </label>
        {report?.territoryPlan && (
          <span className="muted small">
            Territory plan <strong>{report.territoryPlan.name} v{report.territoryPlan.version}</strong> · {report.territoriesWithJourneyPlan} of {report.territoryCount} territories have an active journey plan
          </span>
        )}
        <span className="toolbar-spacer" />
        <button type="button" className="button" onClick={() => void load(includeProspects)} disabled={loading}>
          <RefreshCw size={15} aria-hidden="true" /> Refresh
        </button>
        <button type="button" className="button" onClick={() => void exportExcel()} disabled={busy || !t || t.outlets === 0}>
          <FileSpreadsheet size={15} aria-hidden="true" /> Export to Excel
        </button>
      </div>

      {message && (
        <div className={`notice notice-${message.kind}`} role="status">
          {message.kind === 'success' ? <CheckCircle2 size={16} aria-hidden="true" /> : <AlertTriangle size={16} aria-hidden="true" />}
          <span style={{ flex: 1 }}>{message.text}</span>
          <button type="button" className="button-link" onClick={() => setMessage(null)}>Dismiss</button>
        </div>
      )}
      {error && (
        <div className="alert alert-error" role="alert">
          <AlertTriangle size={18} aria-hidden="true" />
          <span>Could not load coverage: {error}</span>
          <button type="button" className="button" onClick={() => void load(includeProspects)}>Retry</button>
        </div>
      )}
      {!report && !error && <p className="muted">Calculating coverage…</p>}

      {report && t && t.outlets === 0 && (
        <section className="card empty-state">
          <h3>No outlets in scope</h3>
          <p>Coverage counts active customers{includeProspects ? ' and prospects' : ''}. Add customers or import them from Excel first.</p>
          <div className="actions">
            <Link className="button button-primary" to="/import-export">Import from Excel</Link>
            <Link className="button" to="/customers">Go to Customers</Link>
          </div>
        </section>
      )}

      {report && t && t.outlets > 0 && (
        <>
          {!report.territoryPlan && (
            <div className="notice notice-warning" role="note">
              <Info size={16} aria-hidden="true" />
              <span>There is no active territory plan, so no outlet can be assigned or covered yet. <Link to="/territories">Go to Territory Management</Link>.</span>
            </div>
          )}

          <div className="stat-grid">
            <StatTile label="Outlets in scope" value={formatNumber(t.outlets)}
              detail={`${formatNumber(t.withCoordinates)} with coordinates${includeProspects ? ' · incl. prospects' : ''}`} />
            <StatTile label="Assigned to a territory" value={formatPercent(share(t.assigned, t.outlets))}
              detail={`${formatNumber(t.assigned)} of ${formatNumber(t.outlets)} outlets`} />
            <StatTile label="Covered by journey plans" value={formatPercent(share(t.covered, t.outlets))}
              detail={`${formatNumber(t.covered)} outlets · ${formatNumber(t.visitsPerCycle)} visits per 4 weeks`} />
            <StatTile label="Potential covered" value={formatPercent(share(t.potentialCovered, t.potentialTotal))}
              detail={`Class A covered: ${formatPercent(share(t.classACovered, t.classA))}${t.unscored ? ` · ${formatNumber(t.unscored)} without score` : ''}`} />
          </div>

          <section className="card" aria-label="Where coverage is lost">
            <header className="card-header">
              <h2>Where coverage is lost</h2>
              <span className="muted small">{formatNumber(gapCount)} of {formatNumber(t.outlets)} outlets are not covered. Click a reason to list its outlets.</span>
            </header>
            <ul className="coverage-stages">
              {COVERAGE_STAGES.map((s) => {
                const n = report.stages[s]
                const pct = share(n, t.outlets) ?? 0
                const isGap = s !== 'covered'
                return (
                  <li key={s} className={`coverage-stage${isGap ? '' : ' covered'}${n === 0 ? ' zero' : ''}`}>
                    <button type="button" onClick={() => isGap && showStage(s)} disabled={!isGap || n === 0} aria-label={`${COVERAGE_STAGE_LABELS[s]}: ${n} outlets`}>
                      <span className="coverage-stage-label">
                        {COVERAGE_STAGE_LABELS[s]}
                        {isGap && n > 0 && <span className="muted small">{COVERAGE_STAGE_ACTIONS[s]}</span>}
                      </span>
                      <span className="barlist-track"><span className="barlist-bar" style={{ width: `${pct}%` }} /></span>
                      <span className="coverage-stage-value">{formatNumber(n)} <span className="muted small">({pct.toFixed(1)}%)</span></span>
                    </button>
                  </li>
                )
              })}
            </ul>
          </section>

          <section className="card table-card coverage-table-card" aria-label="Coverage breakdown">
            <div className="toolbar coverage-dimensions" role="group" aria-label="Break down by">
              <strong className="small">Coverage by</strong>
              {COVERAGE_DIMENSIONS.map((d) => (
                <button key={d} type="button" className={`button button-small${d === dimension ? ' button-primary' : ''}`} aria-pressed={d === dimension} onClick={() => setDimension(d)}>
                  {COVERAGE_DIMENSION_LABELS[d]}
                </button>
              ))}
            </div>
            <div className="table-scroll">
              <table className="data-table">
                <thead>
                  <tr>
                    {header('label', COVERAGE_DIMENSION_LABELS[dimension])}
                    {detailHeader && <th>{detailHeader}</th>}
                    {header('outlets', 'Outlets', 'num')}
                    {header('assigned', 'Assigned', 'num')}
                    {header('covered', 'Covered', 'num')}
                    <th className="num">Visits / 4 wk</th>
                    <th className="num">Class A covered</th>
                    <th className="num">Potential covered</th>
                    {header('gap', 'Potential gap', 'num')}
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r: CoverageRow) => {
                    const cov = share(r.covered, r.outlets)
                    return (
                      <tr key={r.key}>
                        <td dir="auto" title={r.label}>{r.label}</td>
                        {detailHeader && <td dir="auto">{r.detail ?? <span className="muted">—</span>}</td>}
                        <td className="num">{formatNumber(r.outlets)}</td>
                        <td className="num">{formatPercent(share(r.assigned, r.outlets))}</td>
                        <td className="num coverage-cell"><Meter value={cov} /> {formatPercent(cov)}</td>
                        <td className="num">{formatNumber(r.visitsPerCycle)}</td>
                        <td className="num">{r.classA ? `${formatNumber(r.classACovered)} / ${formatNumber(r.classA)}` : <span className="muted">—</span>}</td>
                        <td className="num">{formatPercent(share(r.potentialCovered, r.potentialTotal))}</td>
                        <td className="num">{formatNumber(potentialGap(r))}</td>
                      </tr>
                    )
                  })}
                  {rows.length === 0 && <tr><td colSpan={9} className="empty-state">Nothing to show.</td></tr>}
                </tbody>
              </table>
            </div>
            <footer className="table-footer">
              <span>Covered = at least one visit in the active journey plan of the outlet’s territory. Potential gap = potential scores of outlets not covered.</span>
            </footer>
          </section>

          <section className="card table-card coverage-gaps-card" id="coverage-gaps" aria-label="Uncovered outlets">
            <div className="toolbar">
              <strong>Uncovered outlets</strong>
              <label className="sr-only" htmlFor="gap-stage">Reason</label>
              <select id="gap-stage" className="select" value={stageFilter} onChange={(e) => setStageFilter(e.target.value as CoverageStage | 'all')}>
                <option value="all">All reasons ({formatNumber(report.gaps.length)})</option>
                {GAP_STAGES.filter((s) => report.stages[s] > 0).map((s) => (
                  <option key={s} value={s}>{COVERAGE_STAGE_LABELS[s]} ({formatNumber(report.stages[s])})</option>
                ))}
              </select>
              <div className="search">
                <Search size={15} aria-hidden="true" />
                <input className="input" type="search" placeholder="Search code or name" aria-label="Search uncovered outlets" value={search} onChange={(e) => setSearch(e.target.value)} />
              </div>
            </div>
            <div className="table-scroll">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Code</th><th>Name</th><th>Type</th><th>Class</th><th className="num">Potential</th><th>Status</th>
                    <th>Governorate</th><th>District</th><th>Territory</th><th>Reason</th>
                  </tr>
                </thead>
                <tbody>
                  {gaps.slice(0, GAP_ROWS_SHOWN).map((g) => (
                    <tr key={g.customerId}>
                      <td>{g.code}</td>
                      <td dir="auto" title={g.name}>{g.name}</td>
                      <td>{g.typeName}</td>
                      <td>{g.classification ? <span className={`chip chip-${g.classification}`}>{g.classification}</span> : <span className="muted">—</span>}</td>
                      <td className="num">{g.potential ?? '—'}</td>
                      <td><span className={`chip chip-${g.status}`}>{STATUS_LABELS[g.status]}</span></td>
                      <td dir="auto">{g.governorate ?? ''}</td>
                      <td dir="auto">{g.district ?? ''}</td>
                      <td>{g.territoryCodes.join(', ') || <span className="muted">—</span>}</td>
                      <td title={COVERAGE_STAGE_ACTIONS[g.stage]}>{COVERAGE_STAGE_LABELS[g.stage]}</td>
                    </tr>
                  ))}
                  {gaps.length === 0 && (
                    <tr><td colSpan={10} className="empty-state">{report.gaps.length === 0 ? 'Every outlet in scope is covered.' : 'No uncovered outlets match.'}</td></tr>
                  )}
                </tbody>
              </table>
            </div>
            <footer className="table-footer">
              <span>
                {gaps.length > GAP_ROWS_SHOWN ? `Showing the ${GAP_ROWS_SHOWN} highest-potential of ${formatNumber(gaps.length)} outlets. ` : `${formatNumber(gaps.length)} ${gaps.length === 1 ? 'outlet' : 'outlets'}. `}
                {report.gapsTruncated ? 'The list on screen is cut; ' : ''}Export to Excel for the full list.
              </span>
            </footer>
          </section>
        </>
      )}
    </div>
  )
}
