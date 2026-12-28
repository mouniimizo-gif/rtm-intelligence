import { useCallback, useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { AlertTriangle, Archive, Check, CopyPlus, FileSpreadsheet, Info, PenTool, Plus, RefreshCw, Rocket, Settings2, Trash2, WifiOff, X } from 'lucide-react'
import type { AppSettings, RouteOverview, RoutePlanDetail, RoutePlanSummary, RouteTerritoryRow } from '@shared/types'
import { DEFAULT_ROUTE_SETTINGS, type RouteSettings } from '@shared/routeSchema'
import { Modal } from '../components/Modal'
import { StatTile } from '../components/StatTile'
import { RouteMap } from '../components/routes/RouteMap'
import { RouteSettingsDialog } from '../components/routes/RouteSettingsDialog'
import { formatNumber } from '../lib/format'
import { dayGrid, dayName, dayShort, dayStops, frequencyLabel, hoursMinutes, LEVEL_LEGEND, loadLevel, preferredPlan, routePlanLabel, settingsSummary, STATUS_TEXT, workloadSpread } from '../lib/routeLogic'

/** Territory and plan shown when the user returns to this page. */
let lastSelection: { territoryId: number | null; planId: number | null } = { territoryId: null, planId: null }

type Dialog =
  | { kind: 'create'; territory: RouteTerritoryRow }
  | { kind: 'settings' }
  | { kind: 'regenerate' }
  | { kind: 'activate' }
  | { kind: 'delete' }

type Message = { kind: 'success' | 'error' | 'warning'; text: string }

function shortDate(iso: string | null): string {
  return iso ? new Date(iso).toLocaleString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '—'
}

export function RoutePlanningPage() {
  const [overview, setOverview] = useState<RouteOverview | null>(null)
  const [territoryId, setTerritoryId] = useState<number | null>(lastSelection.territoryId)
  const [planId, setPlanId] = useState<number | null>(lastSelection.planId)
  const [detail, setDetail] = useState<RoutePlanDetail | null>(null)
  const [appSettings, setAppSettings] = useState<AppSettings | null>(null)
  const [day, setDay] = useState<{ week: number; weekday: number } | null>(null)
  const [selectedCustomerId, setSelectedCustomerId] = useState<number | null>(null)
  const [fitSeq, setFitSeq] = useState(0)
  const [dialog, setDialog] = useState<Dialog | null>(null)
  const [message, setMessage] = useState<Message | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [tileStatus, setTileStatus] = useState<'unknown' | 'ok' | 'error'>('unknown')

  const fail = (text: string) => setMessage({ kind: 'error', text })

  // ---- loading ----
  const loadOverview = useCallback(async (): Promise<RouteOverview | null> => {
    const res = await window.rtm.routes.overview()
    if (!res.ok) {
      setError(res.error.message)
      return null
    }
    setOverview(res.data)
    return res.data
  }, [])

  useEffect(() => {
    void (async () => {
      const [o, s] = await Promise.all([loadOverview(), window.rtm.settings.get()])
      if (s.ok) setAppSettings(s.data)
      if (!o) return
      setTerritoryId((current) => {
        if (current !== null && (o.territories.some((t) => t.territoryId === current) || o.outdated.some((p) => p.territoryId === current))) return current
        return o.territories.find((t) => t.plans.length > 0)?.territoryId ?? o.territories[0]?.territoryId ?? null
      })
    })()
  }, [loadOverview])

  const territoryRow = useMemo(() => overview?.territories.find((t) => t.territoryId === territoryId) ?? null, [overview, territoryId])
  const plansOfTerritory: RoutePlanSummary[] = useMemo(() => {
    if (!overview || territoryId === null) return []
    return territoryRow?.plans ?? overview.outdated.filter((p) => p.territoryId === territoryId)
  }, [overview, territoryId, territoryRow])

  // Pick a plan when the territory changes (keep the current one if it belongs to it).
  useEffect(() => {
    if (!overview) return
    setPlanId((current) => {
      if (current !== null && plansOfTerritory.some((p) => p.id === current)) return current
      return (territoryRow ? preferredPlan(territoryRow) : plansOfTerritory[0])?.id ?? null
    })
  }, [overview, plansOfTerritory, territoryRow])

  const loadDetail = useCallback(async (id: number): Promise<RoutePlanDetail | null> => {
    const res = await window.rtm.routes.get(id)
    if (!res.ok) {
      setError(res.error.message)
      return null
    }
    setError(null)
    setDetail(res.data)
    return res.data
  }, [])

  useEffect(() => {
    lastSelection = { territoryId, planId }
    setDetail(null)
    setDay(null)
    setSelectedCustomerId(null)
    if (planId === null) return
    void loadDetail(planId).then((d) => {
      if (!d) return
      const firstDay = d.days.find((x) => x.visits > 0)
      setDay(firstDay ? { week: firstDay.week, weekday: firstDay.weekday } : null)
      setFitSeq((n) => n + 1)
    })
  }, [territoryId, planId, loadDetail])

  async function refresh(id: number) {
    await loadOverview()
    const d = await loadDetail(id)
    if (d && day && !d.days.some((x) => x.week === day.week && x.weekday === day.weekday)) setDay(null)
  }

  const plan = detail?.plan ?? null
  const isDraft = plan?.status === 'draft'
  const outdated = plan ? plan.territoryPlanStatus !== 'active' : false
  const stops = useMemo(() => (detail && day ? dayStops(detail, day.week, day.weekday) : []), [detail, day])
  const grid = useMemo(() => (detail ? dayGrid(detail) : null), [detail])
  const selectedStop = stops.find((s) => s.customer.id === selectedCustomerId) ?? null
  const dayStats = detail && day ? detail.days.find((d) => d.week === day.week && d.weekday === day.weekday) ?? null : null

  // ---- actions ----
  async function run<T>(action: () => Promise<{ ok: true; data: T } | { ok: false; error: { message: string } }>, onOk: (data: T) => Promise<void> | void): Promise<string | null> {
    setBusy(true)
    try {
      const res = await action()
      if (!res.ok) return res.error.message
      await onOk(res.data)
      return null
    } finally {
      setBusy(false)
    }
  }

  async function createPlan(territory: RouteTerritoryRow, settings: RouteSettings): Promise<string | null> {
    return run(() => window.rtm.routes.create({ territoryId: territory.territoryId, settings }), async (p) => {
      setDialog(null)
      setMessage({ kind: 'success', text: `Created a draft journey plan for ${territory.code} with ${formatNumber(p.visitCount)} visits per 4 weeks.` })
      await loadOverview()
      setPlanId(p.id)
    })
  }

  async function saveSettings(settings: RouteSettings): Promise<string | null> {
    if (!plan) return null
    return run(() => window.rtm.routes.update({ id: plan.id, settings }), async () => {
      setDialog(null)
      setMessage({ kind: 'success', text: 'Settings saved and the journey plan was regenerated.' })
      await refresh(plan.id)
      setFitSeq((n) => n + 1)
    })
  }

  async function regenerate() {
    if (!plan) return
    const err = await run(() => window.rtm.routes.generate(plan.id), async (p) => {
      setMessage({ kind: 'success', text: `Journey plan regenerated: ${formatNumber(p.visitCount)} visits per 4 weeks.` })
      await refresh(plan.id)
    })
    setDialog(null)
    if (err) fail(err)
  }

  async function moveTo(customerId: number, toWeekday: number) {
    if (!plan || !day) return
    const err = await run(() => window.rtm.routes.moveCustomer({ id: plan.id, customerId, fromWeekday: day.weekday, toWeekday }), async () => {
      setMessage({ kind: 'success', text: `Moved to ${dayName(toWeekday)} (all weeks). Both days were re-ordered.` })
      await refresh(plan.id)
    })
    if (err) fail(err)
  }

  async function createVersion() {
    if (!plan) return
    const err = await run(() => window.rtm.routes.createVersion(plan.id), async (p) => {
      setMessage({ kind: 'success', text: `Created draft version ${p.version}${p.territoryId !== plan.territoryId ? ` for territory ${p.territoryCode} of the current territory plan` : ''}.` })
      await loadOverview()
      setTerritoryId(p.territoryId)
      setPlanId(p.id)
    })
    if (err) fail(err)
  }

  async function activate() {
    if (!plan) return
    const err = await run(() => window.rtm.routes.activate(plan.id), async (r) => {
      setMessage({ kind: 'success', text: `Version ${r.plan.version} is now the active journey plan of ${r.plan.territoryCode}.${r.archivedIds.length ? ' The previous one was archived.' : ''} Backup: ${r.backupFileName}` })
      await refresh(plan.id)
    })
    setDialog(null)
    if (err) fail(err)
  }

  async function deleteDraft() {
    if (!plan) return
    const err = await run(() => window.rtm.routes.deleteDraft(plan.id), async (r) => {
      setMessage({ kind: 'success', text: `Draft deleted. Backup: ${r.backupFileName}` })
      setPlanId(null)
      await loadOverview()
    })
    setDialog(null)
    if (err) fail(err)
  }

  async function exportExcel() {
    if (!plan) return
    const err = await run(() => window.rtm.routes.exportToExcel(plan.id), (r) => {
      if (!r.cancelled) setMessage({ kind: 'success', text: `Exported ${formatNumber(r.rowCount)} visits to ${r.filePath}` })
    })
    if (err) fail(err)
  }

  // ---- render ----
  const tiles = appSettings
    ? { enabled: appSettings.basemapEnabled, url: appSettings.tileProvider.url, attribution: appSettings.tileProvider.attribution, maxZoom: appSettings.tileProvider.maxZoom }
    : { enabled: false, url: '', attribution: '', maxZoom: 19 }

  if (overview && !overview.territoryPlan && overview.outdated.length === 0) {
    return (
      <div className="page">
        <section className="card empty-state territory-empty">
          <h2>No active territory plan</h2>
          <p>Journey plans are made for the territories of the active territory plan: each territory’s owner is the salesman who visits its outlets.</p>
          <Link className="button button-primary" to="/territories">Go to Territory Management</Link>
        </section>
      </div>
    )
  }

  const spread = detail ? workloadSpread(detail) : null
  const territoriesWithoutPlan = overview?.territories.filter((t) => t.plans.length === 0).length ?? 0
  const s = detail?.summary

  return (
    <div className="page geo-page routes-page">
      {error && <div className="alert alert-error" role="alert"><AlertTriangle size={18} aria-hidden="true" /><span>Could not load journey plans: {error}</span></div>}

        <div className="route-main">
          {territoryId !== null && overview && (
            <div className="toolbar">
              <label className="sr-only" htmlFor="route-territory">Territory and salesman</label>
              <select id="route-territory" className="select route-territory-select" value={territoryId} onChange={(e) => setTerritoryId(Number(e.target.value))}>
                <optgroup label={overview.territoryPlan ? `${overview.territoryPlan.name} v${overview.territoryPlan.version} (active territory plan)` : 'Active territory plan'}>
                  {overview.territories.map((t) => {
                    const p = preferredPlan(t)
                    return <option key={t.territoryId} value={t.territoryId}>{t.code} – {t.name} · {t.ownerName ?? 'No salesman'} · {formatNumber(t.activeCustomers)} outlets · {p ? STATUS_TEXT[p.status] : 'No journey plan'}</option>
                  })}
                </optgroup>
                {overview.outdated.length > 0 && (
                  <optgroup label="From replaced territory plans">
                    {[...new Map(overview.outdated.map((p) => [p.territoryId, p])).values()].map((p) => (
                      <option key={p.territoryId} value={p.territoryId}>{p.territoryCode} – {p.territoryName} · {p.territoryPlanName} v{p.territoryPlanVersion} · {STATUS_TEXT[p.status]}</option>
                    ))}
                  </optgroup>
                )}
              </select>
              {plansOfTerritory.length > 0 && (
                <>
                  <label className="sr-only" htmlFor="route-select">Journey plan version</label>
                  <select id="route-select" className="select" value={planId ?? ''} onChange={(e) => setPlanId(Number(e.target.value))}>
                    {plansOfTerritory.map((p) => <option key={p.id} value={p.id}>{routePlanLabel(p)}</option>)}
                  </select>
                </>
              )}
              <span className="toolbar-spacer" />
              {territoryRow && (
                <button type="button" className="button" onClick={() => setDialog({ kind: 'create', territory: territoryRow })} disabled={busy}>
                  <Plus size={15} aria-hidden="true" /> New journey plan
                </button>
              )}
              {plan && isDraft && !outdated && <button type="button" className="button" onClick={() => setDialog({ kind: 'regenerate' })} disabled={busy}><RefreshCw size={15} aria-hidden="true" /> Regenerate</button>}
              {plan && !isDraft && <button type="button" className="button" onClick={() => void createVersion()} disabled={busy}><CopyPlus size={15} aria-hidden="true" /> New version</button>}
              {plan && <button type="button" className="button" onClick={() => void exportExcel()} disabled={busy}><FileSpreadsheet size={15} aria-hidden="true" /> Export to Excel</button>}
              {plan && isDraft && <button type="button" className="button button-danger" onClick={() => setDialog({ kind: 'delete' })} disabled={busy}><Trash2 size={15} aria-hidden="true" /> Delete draft</button>}
              {plan && isDraft && !outdated && <button type="button" className="button button-primary" onClick={() => setDialog({ kind: 'activate' })} disabled={busy || plan.visitCount === 0}><Rocket size={15} aria-hidden="true" /> Activate</button>}
            </div>
          )}

          {territoriesWithoutPlan > 0 && (
            <p className="muted small route-missing">{formatNumber(territoriesWithoutPlan)} of {formatNumber(overview!.territories.length)} territories {territoriesWithoutPlan === 1 ? 'has' : 'have'} no journey plan yet, marked “No journey plan” in the territory list above.</p>
          )}

          {plan && detail && (
            <section className="card route-strip" aria-label="Plan settings">
              {settingsSummary(detail.settings).map((x) => <span key={x.label}><strong>{x.label}</strong> <span dir="auto">{x.value}</span></span>)}
              <button type="button" className="button button-small" onClick={() => setDialog({ kind: 'settings' })}><Settings2 size={14} aria-hidden="true" /> Settings</button>
            </section>
          )}

          {message && (
            <div className={`notice notice-${message.kind}`} role="status">
              <span style={{ flex: 1 }}>{message.text}</span>
              <button type="button" className="button-link" onClick={() => setMessage(null)}>Dismiss</button>
            </div>
          )}

          {territoryRow && plansOfTerritory.length === 0 && (
            <section className="card empty-state">
              <h2>No journey plan for {territoryRow.code} yet</h2>
              <p>{territoryRow.ownerName ? <><strong dir="auto">{territoryRow.ownerName}</strong> covers </> : 'This territory has '}{formatNumber(territoryRow.activeCustomers)} active outlets{territoryRow.prospects ? ` and ${formatNumber(territoryRow.prospects)} prospects` : ''}.
                A journey plan says which outlets are visited on which day of a 4-week cycle, and in what order.</p>
              <button type="button" className="button button-primary" onClick={() => setDialog({ kind: 'create', territory: territoryRow })}><Plus size={15} aria-hidden="true" /> Create journey plan</button>
            </section>
          )}

          {plan && detail && s && (
            <>
              {isDraft && !outdated && (
                <div className="notice" role="note"><PenTool size={16} aria-hidden="true" /><span>Draft{plan.generatedAt ? `, generated ${shortDate(plan.generatedAt)}` : ''}. Adjust settings or move outlets between days, then activate it.</span></div>
              )}
              {plan.status === 'active' && !outdated && (
                <div className="notice" role="note"><Check size={16} aria-hidden="true" /><span>Active journey plan since {shortDate(plan.activatedAt)}. It is fixed: use <strong>New version</strong> to change it.</span></div>
              )}
              {plan.status === 'archived' && (
                <div className="notice" role="note"><Archive size={16} aria-hidden="true" /><span>Archived (read-only), replaced on {shortDate(plan.archivedAt)}.</span></div>
              )}
              {outdated && plan.status !== 'archived' && (
                <div className="notice notice-warning" role="status"><AlertTriangle size={16} aria-hidden="true" />
                  <span style={{ flex: 1 }}>The territory plan {plan.territoryPlanName} v{plan.territoryPlanVersion} was replaced. Use <strong>{isDraft ? 'Delete draft' : 'New version'}</strong>{isDraft ? '' : ' to make a journey plan for the same territory in the current territory plan'}.</span>
                </div>
              )}
              {detail.changes && (detail.changes.missing.length > 0 || detail.changes.extra.length > 0) && (
                <div className="notice notice-warning" role="status"><RefreshCw size={16} aria-hidden="true" />
                  <span style={{ flex: 1 }}>
                    Since this plan was made, {detail.changes.missing.length > 0 && <>{formatNumber(detail.changes.missing.length)} outlets joined the territory (or became active) and are not planned</>}
                    {detail.changes.missing.length > 0 && detail.changes.extra.length > 0 && ', and '}
                    {detail.changes.extra.length > 0 && <>{formatNumber(detail.changes.extra.length)} planned outlets left the territory or are no longer active</>}.
                    {isDraft ? ' Regenerate to update.' : ' Create a new version to update.'}
                  </span>
                  {isDraft && <button type="button" className="button button-small" onClick={() => setDialog({ kind: 'regenerate' })}>Regenerate</button>}
                </div>
              )}
              {detail.settings.keepClustersTogether && detail.clusterCount === 0 && (
                <div className="notice notice-warning" role="status"><AlertTriangle size={16} aria-hidden="true" />
                  <span>“Keep each outlet cluster on the same day” is on, but this territory has no clusters. Make them in <Link to="/clusters">Outlet Clusters</Link>, then regenerate.</span>
                </div>
              )}
              {!detail.settings.keepClustersTogether && detail.clusterCount > 0 && isDraft && !outdated && (
                <div className="notice" role="note"><Info size={16} aria-hidden="true" />
                  <span>This territory has {detail.clusterCount} outlet clusters. To visit each cluster on one day, turn on “Keep each outlet cluster on the same day” in <strong>Settings</strong>.</span>
                </div>
              )}
              {detail.settings.keepClustersTogether && detail.clustersOnSeveralDays.length > 0 && (
                <div className="notice" role="note"><Info size={16} aria-hidden="true" />
                  <span>
                    {detail.clustersOnSeveralDays.length === 1 ? '1 cluster is' : `${detail.clustersOnSeveralDays.length} clusters are`} visited on more than one day
                    (too big for one day, or outlets moved by hand):{' '}
                    {detail.clustersOnSeveralDays.slice(0, 12).map((k) => `${k.code} (${k.weekdays.map(dayShort).join(', ')})`).join(' · ')}
                    {detail.clustersOnSeveralDays.length > 12 ? ' …' : ''}
                  </span>
                </div>
              )}
              {s.requiredVisits > s.capacityVisits && (
                <div className="notice notice-warning" role="status"><AlertTriangle size={16} aria-hidden="true" />
                  <span>The frequencies need {formatNumber(s.requiredVisits)} visits per 4 weeks, but {s.workingDays} working days × {detail.settings.maxVisitsPerDay} visits allow {formatNumber(s.capacityVisits)}. Lower the frequencies, add working days, or split the territory.</span>
                </div>
              )}
              {appSettings?.basemapEnabled && tileStatus === 'error' && (
                <div className="notice notice-warning" role="status"><WifiOff size={16} aria-hidden="true" /><span>Background map tiles are not loading. The route is still shown.</span></div>
              )}

              {detail.roads && detail.roads.legsWithoutRoad > 0 && (
                <div className="notice" role="note"><Info size={16} aria-hidden="true" />
                  <span>* {detail.roads.legsWithoutRoad === 1 ? '1 trip has' : `${formatNumber(detail.roads.legsWithoutRoad)} trips have`} no road route (island, closed area, or wrong coordinates). Straight-line km is used there and marked in the day’s list.</span>
                </div>
              )}

              <div className="route-studio">
                <section className="card route-grid-card" aria-label="Journey plan calendar">
                  <div className="side-card-header">
                    <h2>4-week calendar</h2>
                    <span className="muted small">Pick a day</span>
                  </div>
                  <div className="table-scroll">
                    <table className="route-grid">
                      <thead>
                        <tr><th scope="col"><span className="sr-only">Week</span></th>{grid!.days.map((d) => <th key={d} scope="col">{dayShort(d)}</th>)}</tr>
                      </thead>
                      <tbody>
                        {grid!.weeks.map((w) => (
                          <tr key={w}>
                            <th scope="row" aria-label={`Week ${w}`}>W{w}</th>
                            {grid!.days.map((d) => {
                              const c = grid!.cell(w, d)
                              const level = loadLevel(c, detail.settings)
                              const selected = day?.week === w && day.weekday === d
                              const km = c?.roadKm ?? c?.straightKm ?? 0
                              return (
                                <td key={d}>
                                  <button type="button" className={`route-cell level-${level}${selected ? ' selected' : ''}`} aria-pressed={selected}
                                    aria-label={`Week ${w} ${dayName(d)}: ${c?.visits ?? 0} visits${level === 'over' ? ', over the limit' : level === 'high' ? ', near the limit' : ''}`}
                                    title={`${c?.visits ?? 0} visits · ${c?.minutes ?? 0} min at outlets · ${km.toLocaleString('en-US')} km${c?.legsWithoutRoad ? ' (partly straight line)' : ''}`}
                                    onClick={() => { setDay({ week: w, weekday: d }); setSelectedCustomerId(null); setFitSeq((n) => n + 1) }}>
                                    <strong>{c?.visits ?? 0}</strong>
                                    <span className="route-cell-detail">{(km >= 10 ? Math.round(km) : km).toLocaleString('en-US')} km{c?.legsWithoutRoad ? ' *' : ''}</span>
                                  </button>
                                </td>
                              )
                            })}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                  <ul className="route-legend" aria-label="Day colours">
                    {LEVEL_LEGEND.map((l) => <li key={l.level}><span className={`route-legend-swatch level-${l.level}`} aria-hidden="true" /> {l.label}</li>)}
                  </ul>
                  <p className="muted small">The large number is visits. {detail.roads
                    ? <>km are road distances by car, without traffic{detail.roads.dataDate ? ` (roads of ${detail.roads.dataDate.slice(0, 10)})` : ''}. © OpenStreetMap contributors.</>
                    : <>km are straight-line distances, not road distances. Get road km in <Link to="/settings">Settings</Link> → Road distances.</>}</p>
                </section>

                <section className="card route-map-card" aria-label="Day map">
                  <div className="side-card-header">
                    <h2>{day ? `Week ${day.week} · ${dayName(day.weekday)}` : 'Choose a day'}</h2>
                    {dayStats && <span className={`chip ${dayStats.roadKm !== null ? 'chip-active' : ''}`}>{dayStats.roadKm !== null ? 'Road km' : 'Straight-line km'}</span>}
                  </div>
                  <div className={`map-wrap${appSettings && !appSettings.basemapEnabled ? ' map-no-basemap' : ''}`}>
                    <RouteMap
                      tiles={tiles}
                      territory={detail.territory}
                      customers={detail.customers}
                      stops={stops.map((x) => ({ customer: x.customer, sequence: x.visit.sequence }))}
                      start={detail.settings.start}
                      returnToStart={detail.settings.returnToStart}
                      selectedCustomerId={selectedCustomerId}
                      fitSeq={fitSeq}
                      onStopClick={setSelectedCustomerId}
                      onTileStatus={setTileStatus}
                    />
                  </div>
                  <p className="muted small">The dashed line shows the visiting order, not the roads driven.</p>
                  {dayStats && (
                    <dl className="route-day-figures">
                      <div className={dayStats.overVisits ? 'over' : ''}><dt>Visits</dt><dd>{dayStats.visits}</dd><dd className="route-figure-note">limit {detail.settings.maxVisitsPerDay}</dd></div>
                      <div className={dayStats.overMinutes ? 'over' : ''}><dt>Time at outlets</dt><dd>{hoursMinutes(dayStats.minutes)}</dd><dd className="route-figure-note">limit {hoursMinutes(detail.settings.dayMinutes)}, travel not included</dd></div>
                      <div><dt>{dayStats.roadKm !== null ? 'Road km' : 'Straight-line km'}</dt><dd>{(dayStats.roadKm ?? dayStats.straightKm).toLocaleString('en-US')}</dd><dd className="route-figure-note">{dayStats.legsWithoutRoad ? 'partly straight line *' : detail.settings.start ? 'from the start point' : 'from the first outlet'}</dd></div>
                    </dl>
                  )}
                </section>

                <aside className="card side-card route-stops-card" aria-label="Day route">
                    <h2>Stops in order</h2>
                    {selectedStop && (
                      <div className="route-stop-detail" aria-label="Selected outlet">
                        <div className="side-card-header">
                          <strong dir="auto">{selectedStop.visit.sequence}. {selectedStop.customer.name}</strong>
                          <button type="button" className="icon-button" aria-label="Close outlet details" onClick={() => setSelectedCustomerId(null)}><X size={15} /></button>
                        </div>
                        <dl className="details-list">
                          <dt>Code</dt><dd>{selectedStop.customer.code}</dd>
                          <dt>Class</dt><dd>{selectedStop.customer.classification ?? 'Not classified'}</dd>
                          <dt>Frequency</dt><dd>{frequencyLabel(selectedStop.customer.frequency)}</dd>
                          {selectedStop.customer.clusterCode && <><dt>Cluster</dt><dd>{selectedStop.customer.clusterCode}</dd></>}
                          <dt>Visit</dt><dd>{selectedStop.customer.visitMinutes} min{selectedStop.visit.manual ? ' · moved manually' : ''}</dd>
                          {selectedStop.customer.address && <><dt>Address</dt><dd dir="auto">{selectedStop.customer.address}</dd></>}
                        </dl>
                        {isDraft && !outdated && day && (
                          <div className="field">
                            <label htmlFor="move-day" className="small muted">Move to another day (all weeks)</label>
                            <select id="move-day" className="select" value="" disabled={busy}
                              onChange={(e) => e.target.value && void moveTo(selectedStop.customer.id, Number(e.target.value))}>
                              <option value="">— choose a day —</option>
                              {detail.settings.workingDays.filter((d) => d !== day.weekday).map((d) => <option key={d} value={d}>{dayName(d)}</option>)}
                            </select>
                          </div>
                        )}
                      </div>
                    )}
                    {day && stops.length === 0 && <p className="muted small">No visits on this day.</p>}
                    <ol className="route-stop-list">
                      {stops.map((x) => (
                        <li key={x.customer.id}>
                          <button type="button" className={`territory-row${x.customer.id === selectedCustomerId ? ' selected' : ''}`} onClick={() => setSelectedCustomerId(x.customer.id)}>
                            <span className="route-seq">{x.visit.sequence}</span>
                            <span className="territory-row-main">
                              <span dir="auto">{x.customer.name}</span>
                              <span className="muted small">{x.customer.code}{x.customer.clusterCode ? ` · ${x.customer.clusterCode}` : ''} · {frequencyLabel(x.customer.frequency)}{x.visit.manual ? ' · moved' : ''}{x.visit.km !== undefined ? ` · ${x.visit.km.toLocaleString('en-US')} km${x.visit.kmByRoad ? '' : ' straight line'}` : ''}</span>
                            </span>
                            {x.customer.classification && <span className={`chip chip-${x.customer.classification}`} title={`Class ${x.customer.classification}`}>{x.customer.classification}</span>}
                          </button>
                        </li>
                      ))}
                    </ol>
                </aside>
              </div>

              <div className="stat-grid route-stats">
                <StatTile label="Outlets planned" value={formatNumber(s.plannedCustomers)} detail={`${formatNumber(s.eligibleCustomers)} in the territory${s.notVisited ? ` · ${formatNumber(s.notVisited)} not visited (frequency)` : ''}`} />
                <StatTile label="Visits per 4 weeks" value={formatNumber(s.visitsPerCycle)} detail={`${s.workingDays} working days`} />
                <StatTile label="Visits per day" value={String(s.avgVisitsPerDay)} detail={`Range ${s.minDayVisits}–${s.maxDayVisits}${spread !== null ? ` · spread ${spread}%` : ''} · limit ${detail.settings.maxVisitsPerDay}`} />
                <StatTile label={s.totalRoadKm !== null ? 'Road km / 4 weeks' : 'Straight-line km / 4 weeks'} value={formatNumber(Math.round(s.totalRoadKm ?? s.totalStraightKm))} detail={s.daysOverLimit ? `${s.daysOverLimit} ${s.daysOverLimit === 1 ? 'day' : 'days'} over the limit` : 'No day over the limit'} />
              </div>
            </>
          )}
          {planId !== null && !detail && !error && <p className="muted">Loading the journey plan…</p>}
        </div>

      {dialog?.kind === 'create' && (
        <CreateDialog territory={dialog.territory} onClose={() => setDialog(null)} onSubmit={(settings) => createPlan(dialog.territory, settings)} />
      )}
      {dialog?.kind === 'settings' && detail && (
        <RouteSettingsDialog title={`Journey plan settings – ${detail.plan.territoryCode} v${detail.plan.version}`} initial={detail.settings}
          editable={isDraft && !outdated} submitLabel="Save and regenerate" clusterCount={detail.clusterCount}
          intro={isDraft ? `Saving regenerates the whole plan${detail.visits.some((v) => v.manual) ? '; outlets you moved by hand are planned again automatically' : ''}.` : undefined}
          onClose={() => setDialog(null)} onSubmit={saveSettings} />
      )}
      {dialog?.kind === 'regenerate' && plan && (
        <Modal title="Regenerate journey plan" onClose={() => setDialog(null)} width={480}
          footer={<>
            <button type="button" className="button" onClick={() => setDialog(null)}>Cancel</button>
            <button type="button" className="button button-primary" onClick={() => void regenerate()} disabled={busy}>Regenerate</button>
          </>}>
          <p>Rebuild this draft from the territory’s current outlets and the plan’s settings?</p>
          {detail?.visits.some((v) => v.manual) && <p><strong>Outlets you moved to another day by hand will be planned again automatically.</strong></p>}
          <p className="muted">Only this draft changes. Active and archived journey plans are not affected.</p>
        </Modal>
      )}
      {dialog?.kind === 'activate' && plan && s && (
        <Modal title="Activate journey plan" onClose={() => setDialog(null)} width={520}
          footer={<>
            <button type="button" className="button" onClick={() => setDialog(null)}>Cancel</button>
            <button type="button" className="button button-primary" onClick={() => void activate()} disabled={busy}>{busy ? 'Activating…' : 'Activate journey plan'}</button>
          </>}>
          <p>Make version {plan.version} the active journey plan of <strong>{plan.territoryCode} – {plan.territoryName}</strong>{plan.ownerName ? <> (<span dir="auto">{plan.ownerName}</span>)</> : null}?</p>
          <ul className="column-list">
            <li>{formatNumber(s.plannedCustomers)} outlets, {formatNumber(s.visitsPerCycle)} visits per 4 weeks.</li>
            {s.daysOverLimit > 0 && <li><strong>{s.daysOverLimit} days are over the daily limit.</strong></li>}
            {detail?.changes && detail.changes.missing.length > 0 && <li><strong>{formatNumber(detail.changes.missing.length)} outlets of the territory are not planned.</strong> Regenerate first to include them.</li>}
          </ul>
          <p className="muted">The current active journey plan of this territory (if any) is archived and kept. A backup of the database is taken first.</p>
        </Modal>
      )}
      {dialog?.kind === 'delete' && plan && (
        <Modal title="Delete draft journey plan" onClose={() => setDialog(null)} width={460}
          footer={<>
            <button type="button" className="button" onClick={() => setDialog(null)}>Cancel</button>
            <button type="button" className="button button-danger" onClick={() => void deleteDraft()} disabled={busy}>Delete draft</button>
          </>}>
          <p>Delete draft version {plan.version} of the journey plan for <strong>{plan.territoryCode}</strong>?</p>
          <p className="muted">A backup of the database is taken first. Active and archived journey plans are never deleted.</p>
        </Modal>
      )}
    </div>
  )
}

function CreateDialog({ territory, onClose, onSubmit }: { territory: RouteTerritoryRow; onClose: () => void; onSubmit: (s: RouteSettings) => Promise<string | null> }) {
  const latest = territory.plans[0]
  const [initial, setInitial] = useState<RouteSettings | null>(null)
  useEffect(() => {
    let cancelled = false
    void (async () => {
      // Start from the settings of the territory's latest journey plan, if there is one.
      if (latest) {
        const res = await window.rtm.routes.get(latest.id)
        if (!cancelled && res.ok) return setInitial(res.data.settings)
      }
      if (!cancelled) setInitial(structuredClone(DEFAULT_ROUTE_SETTINGS))
    })()
    return () => {
      cancelled = true
    }
  }, [latest])
  if (!initial) return null
  return (
    <RouteSettingsDialog title={`New journey plan – ${territory.code}`} initial={initial} editable submitLabel="Create draft"
      intro={`${territory.ownerName ? `${territory.ownerName}: ` : ''}${territory.activeCustomers} active outlets${territory.prospects ? ` and ${territory.prospects} prospects` : ''}. The plan is generated as a draft; you can adjust it before activating.`}
      onClose={onClose} onSubmit={onSubmit} />
  )
}
