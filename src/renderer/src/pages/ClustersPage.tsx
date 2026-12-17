import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { AlertTriangle, Archive, BoxSelect, CopyPlus, FileSpreadsheet, Info, Lock, LockOpen, Plus, Trash2, Wand2, WifiOff, X } from 'lucide-react'
import type { AppSettings, ClusterDetail, ClusterOverview, OutletCluster } from '@shared/types'
import { Modal } from '../components/Modal'
import { StatTile } from '../components/StatTile'
import { ClusterMap } from '../components/clusters/ClusterMap'
import { AutoSplitDialog } from '../components/clusters/AutoSplitDialog'
import { formatNumber } from '../lib/format'
import { clusterLabel, clusterStats, selectionSummary } from '../lib/clusterLogic'

/** Territory shown when the user returns to this page. */
let lastTerritoryId: number | null = null

type Message = { kind: 'success' | 'error' | 'warning'; text: string }
type Dialog = { kind: 'auto' } | { kind: 'delete'; cluster: OutletCluster } | { kind: 'new' }

/** Which outlets the side list shows: one cluster, the outlets not in a cluster, or the selection. */
type ListView = { kind: 'cluster'; id: number } | { kind: 'unclustered' } | { kind: 'selected' }

export function ClustersPage() {
  const [overview, setOverview] = useState<ClusterOverview | null>(null)
  const [territoryId, setTerritoryId] = useState<number | null>(lastTerritoryId)
  const [detail, setDetail] = useState<ClusterDetail | null>(null)
  const [appSettings, setAppSettings] = useState<AppSettings | null>(null)
  const [selected, setSelected] = useState<Set<number>>(new Set())
  const [view, setView] = useState<ListView>({ kind: 'unclustered' })
  const [boxSelect, setBoxSelect] = useState(false)
  const [fit, setFit] = useState<{ seq: number; ids: number[] | null }>({ seq: 0, ids: null })
  const [dialog, setDialog] = useState<Dialog | null>(null)
  const [message, setMessage] = useState<Message | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [tileStatus, setTileStatus] = useState<'unknown' | 'ok' | 'error'>('unknown')

  const fail = (text: string) => setMessage({ kind: 'error', text })

  // ---- loading ----
  const loadOverview = useCallback(async (): Promise<ClusterOverview | null> => {
    const res = await window.rtm.clusters.overview()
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
        if (current !== null && o.territories.some((t) => t.territoryId === current)) return current
        return o.territories.find((t) => t.clusterCount > 0)?.territoryId ?? o.territories[0]?.territoryId ?? null
      })
    })()
  }, [loadOverview])

  const loadDetail = useCallback(async (id: number): Promise<ClusterDetail | null> => {
    const res = await window.rtm.clusters.get(id)
    if (!res.ok) {
      setError(res.error.message)
      return null
    }
    setError(null)
    setDetail(res.data)
    return res.data
  }, [])

  useEffect(() => {
    lastTerritoryId = territoryId
    setDetail(null)
    setSelected(new Set())
    setView({ kind: 'unclustered' })
    if (territoryId === null) return
    void loadDetail(territoryId).then((d) => d && setFit((f) => ({ seq: f.seq + 1, ids: null })))
  }, [territoryId, loadDetail])

  async function refresh(): Promise<ClusterDetail | null> {
    if (territoryId === null) return null
    await loadOverview()
    const d = await loadDetail(territoryId)
    if (d) {
      // Drop selected outlets that are no longer listed; keep the view if its cluster still exists.
      const ids = new Set(d.customers.map((c) => c.id))
      setSelected((s) => new Set([...s].filter((id) => ids.has(id))))
      setView((v) => (v.kind === 'cluster' && !d.clusters.some((k) => k.id === v.id) ? { kind: 'unclustered' } : v))
    }
    return d
  }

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

  const editable = detail?.editable ?? false
  const stats = useMemo(() => (detail ? clusterStats(detail) : null), [detail])
  const sel = useMemo(() => (detail ? selectionSummary(selected, detail.customers) : null), [selected, detail])
  const clusterById = useMemo(() => new Map((detail?.clusters ?? []).map((k) => [k.id, k])), [detail])
  const activeCluster = view.kind === 'cluster' ? clusterById.get(view.id) ?? null : null
  const listed = useMemo(() => {
    if (!detail) return []
    if (view.kind === 'cluster') return detail.customers.filter((c) => c.clusterId === view.id)
    if (view.kind === 'unclustered') return detail.customers.filter((c) => c.clusterId === null)
    return detail.customers.filter((c) => selected.has(c.id))
  }, [detail, view, selected])

  // ---- selection ----
  const toggle = (id: number) =>
    setSelected((s) => {
      const next = new Set(s)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  const addToSelection = (ids: number[]) => setSelected((s) => new Set([...s, ...ids]))
  const selectList = () => addToSelection(listed.map((c) => c.id))
  const clearSelection = () => setSelected(new Set())

  function openCluster(k: OutletCluster) {
    setView({ kind: 'cluster', id: k.id })
    const ids = detail?.customers.filter((c) => c.clusterId === k.id).map((c) => c.id) ?? []
    setFit((f) => ({ seq: f.seq + 1, ids }))
  }

  // ---- actions ----
  async function createFromSelection(name: string) {
    if (!detail) return
    const err = await run(() => window.rtm.clusters.create({ territoryId: detail.territory.id, customerIds: [...selected], name }), async (r) => {
      setDialog(null)
      setMessage({ kind: 'success', text: `Created cluster ${r.code} with ${formatNumber(selected.size)} outlets. It is locked, so the automatic split keeps it.` })
      clearSelection()
      await refresh()
      setView({ kind: 'cluster', id: r.id })
    })
    if (err) fail(err)
  }

  async function moveSelection(clusterId: number) {
    const target = clusterById.get(clusterId)
    if (!target) return
    const err = await run(() => window.rtm.clusters.move({ clusterId, customerIds: [...selected] }), async () => {
      setMessage({ kind: 'success', text: `Moved ${formatNumber(selected.size)} outlets to ${clusterLabel(target)}.` })
      clearSelection()
      await refresh()
    })
    if (err) fail(err)
  }

  async function removeSelection() {
    if (!detail) return
    const err = await run(() => window.rtm.clusters.removeMembers({ territoryId: detail.territory.id, customerIds: [...selected] }), async (r) => {
      setMessage({ kind: 'success', text: `${formatNumber(r.removed)} outlets taken out of their cluster. They are now “not in a cluster”.` })
      clearSelection()
      await refresh()
    })
    if (err) fail(err)
  }

  async function updateCluster(k: OutletCluster, patch: { name?: string | null; color?: string | null; locked?: boolean }) {
    const err = await run(() => window.rtm.clusters.update({ id: k.id, ...patch }), async () => {
      await refresh()
    })
    if (err) fail(err)
  }

  // Colour picker: show the colour at once, save shortly after the last change.
  const [pendingColor, setPendingColor] = useState<{ id: number; color: string } | null>(null)
  const colorTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  function pickColor(k: OutletCluster, color: string) {
    setPendingColor({ id: k.id, color })
    if (colorTimer.current) clearTimeout(colorTimer.current)
    colorTimer.current = setTimeout(() => {
      void updateCluster(k, { color }).then(() => setPendingColor(null))
    }, 400)
  }
  const shownClusters = useMemo(
    () => (detail?.clusters ?? []).map((k) => (pendingColor && pendingColor.id === k.id ? { ...k, color: pendingColor.color } : k)),
    [detail, pendingColor]
  )

  async function deleteCluster(k: OutletCluster) {
    const err = await run(() => window.rtm.clusters.remove(k.id), async (r) => {
      setMessage({ kind: 'success', text: `Deleted cluster ${k.code}; its ${formatNumber(r.releasedCustomers)} outlets are now “not in a cluster”. Backup: ${r.backupFileName}` })
      setView({ kind: 'unclustered' })
      await refresh()
    })
    setDialog(null)
    if (err) fail(err)
  }

  async function copyPrevious() {
    if (!detail) return
    const err = await run(() => window.rtm.clusters.copyPrevious(detail.territory.id), async (r) => {
      setMessage({
        kind: 'success',
        text: `Copied ${formatNumber(r.created)} clusters (${formatNumber(r.clusteredCustomers)} outlets) from the previous territory plan.${r.skippedClusters ? ` ${r.skippedClusters} clusters had no outlets left in this territory and were not copied.` : ''}`
      })
      await refresh()
    })
    if (err) fail(err)
  }

  async function exportExcel() {
    if (!detail) return
    const err = await run(() => window.rtm.clusters.exportToExcel(detail.territory.id), (r) => {
      if (!r.cancelled) setMessage({ kind: 'success', text: `Exported ${formatNumber(r.rowCount)} outlets to ${r.filePath}` })
    })
    if (err) fail(err)
  }

  async function autoSplit(req: { targetSize: number; mode: 'unclustered' | 'redo'; includeProspects: boolean }): Promise<string | null> {
    if (!detail) return null
    return run(() => window.rtm.clusters.autoSplit({ territoryId: detail.territory.id, ...req }), async (r) => {
      setDialog(null)
      setMessage({
        kind: 'success',
        text:
          r.created === 0
            ? 'There were no outlets left to put in a cluster.'
            : `Made ${formatNumber(r.created)} clusters with ${formatNumber(r.clusteredCustomers)} outlets.${r.removedClusters ? ` ${formatNumber(r.removedClusters)} unlocked clusters were replaced (backup: ${r.backupFileName}).` : ''}`
      })
      clearSelection()
      await refresh()
      setFit((f) => ({ seq: f.seq + 1, ids: null }))
    })
  }

  // ---- render ----
  const tiles = appSettings
    ? { enabled: appSettings.basemapEnabled, url: appSettings.tileProvider.url, attribution: appSettings.tileProvider.attribution, maxZoom: appSettings.tileProvider.maxZoom }
    : { enabled: false, url: '', attribution: '', maxZoom: 19 }

  if (overview && !overview.territoryPlan) {
    return (
      <div className="page">
        <section className="card empty-state territory-empty">
          <h2>No active territory plan</h2>
          <p>Outlet clusters are made inside the territories of the active territory plan.</p>
          <Link className="button button-primary" to="/territories">Go to Territory Management</Link>
        </section>
      </div>
    )
  }

  const territoryRow = overview?.territories.find((t) => t.territoryId === territoryId) ?? null

  return (
    <div className="page geo-page clusters-page">
      {error && <div className="alert alert-error" role="alert"><AlertTriangle size={18} aria-hidden="true" /><span>Could not load clusters: {error}</span></div>}

      <div className="route-layout">
        <aside className="card side-card route-territories" aria-label="Territories">
          <h2>Territories</h2>
          {overview?.territoryPlan && <p className="muted small">From the active territory plan <strong>{overview.territoryPlan.name} v{overview.territoryPlan.version}</strong>.</p>}
          <ul className="territory-list route-territory-list">
            {(overview?.territories ?? []).map((t) => (
              <li key={t.territoryId}>
                <button type="button" className={`territory-row${t.territoryId === territoryId ? ' selected' : ''}`} aria-pressed={t.territoryId === territoryId}
                  onClick={() => setTerritoryId(t.territoryId)}>
                  <span className="legend-swatch" style={{ background: t.color }} aria-hidden="true" />
                  <span className="territory-row-main">
                    <span><strong>{t.code}</strong> <span dir="auto">{t.name}</span></span>
                    <span className="muted small" dir="auto">{t.ownerName ?? 'No salesman'} · {formatNumber(t.activeCustomers + t.prospects)} outlets</span>
                  </span>
                  <span className="chip">{t.clusterCount ? `${formatNumber(t.clusterCount)} clusters` : 'None'}</span>
                </button>
              </li>
            ))}
          </ul>
          {overview && overview.territories.length === 0 && <p className="muted small">The active territory plan has no territories.</p>}
        </aside>

        <div className="route-main">
          {detail && (
            <div className="toolbar">
              <h2 className="toolbar-title" dir="auto"><span className="legend-swatch inline" style={{ background: detail.territory.color }} aria-hidden="true" /> {detail.territory.code} – {detail.territory.name}</h2>
              <span className="toolbar-spacer" />
              {editable && detail.previousClusters > 0 && (
                <button type="button" className="button" onClick={() => void copyPrevious()} disabled={busy}><CopyPlus size={15} aria-hidden="true" /> Copy {detail.previousClusters} clusters from previous plan</button>
              )}
              {editable && <button type="button" className="button button-primary" onClick={() => setDialog({ kind: 'auto' })} disabled={busy}><Wand2 size={15} aria-hidden="true" /> Split automatically</button>}
              <button type="button" className="button" onClick={() => void exportExcel()} disabled={busy || detail.clusters.length === 0}><FileSpreadsheet size={15} aria-hidden="true" /> Export to Excel</button>
            </div>
          )}

          {message && (
            <div className={`notice notice-${message.kind}`} role="status">
              <span style={{ flex: 1 }}>{message.text}</span>
              <button type="button" className="button-link" onClick={() => setMessage(null)}>Dismiss</button>
            </div>
          )}

          {detail && !editable && (
            <div className="notice" role="note"><Archive size={16} aria-hidden="true" /><span>This territory plan is not active, so its clusters are read-only history.</span></div>
          )}
          {detail && stats && stats.leftTerritory > 0 && (
            <div className="notice notice-warning" role="status"><AlertTriangle size={16} aria-hidden="true" />
              <span style={{ flex: 1 }}>{formatNumber(stats.leftTerritory)} outlets in clusters are no longer in this territory (moved, closed, inactive or without coordinates). They are shown with a red ring; select them and use “Remove from cluster”.</span>
              {editable && <button type="button" className="button button-small" onClick={() => { setSelected(new Set(detail.customers.filter((c) => !c.inScope).map((c) => c.id))); setView({ kind: 'selected' }) }}>Select them</button>}
            </div>
          )}
          {appSettings?.basemapEnabled && tileStatus === 'error' && (
            <div className="notice notice-warning" role="status"><WifiOff size={16} aria-hidden="true" /><span>Background map tiles are not loading. The outlets are still shown.</span></div>
          )}

          {detail && stats && stats.inScope === 0 && detail.clusters.length === 0 && (
            <section className="card empty-state">
              <h2>No outlets to cluster in {detail.territory.code}</h2>
              <p>Clusters are made from the territory’s active outlets and prospects that have coordinates. Check Territory Management (“Update assignments”) if outlets are missing.</p>
            </section>
          )}

          {detail && stats && (stats.inScope > 0 || detail.clusters.length > 0) && (
            <>
              <div className="stat-grid route-stats">
                <StatTile label="Clusters" value={formatNumber(stats.clusters)} detail={stats.clusters ? `${stats.smallest}–${stats.largest} outlets each · average ${stats.average}` : 'None yet'} />
                <StatTile label="Outlets in clusters" value={formatNumber(stats.clustered)} detail={`of ${formatNumber(stats.inScope)} in the territory`} />
                <StatTile label="Not in a cluster" value={formatNumber(stats.unclustered)} detail={stats.unclustered ? 'Split automatically or group them by hand' : 'Every outlet has a cluster'} />
                <StatTile label="Locked clusters" value={formatNumber(detail.clusters.filter((k) => k.locked).length)} detail="Kept when the split is redone" />
              </div>

              <div className="geo-layout route-day-layout cluster-layout">
                <div className={`map-wrap${appSettings && !appSettings.basemapEnabled ? ' map-no-basemap' : ''}`}>
                  {editable && (
                    <div className="map-overlay-tools">
                      <button type="button" className={`button button-small${boxSelect ? ' button-primary' : ''}`} aria-pressed={boxSelect} onClick={() => setBoxSelect((b) => !b)}
                        title="Drag on the map to select every outlet inside a box">
                        <BoxSelect size={14} aria-hidden="true" /> {boxSelect ? 'Box select on' : 'Box select'}
                      </button>
                    </div>
                  )}
                  <ClusterMap
                    tiles={tiles}
                    territory={detail.territory}
                    customers={detail.customers}
                    clusters={shownClusters}
                    selected={selected}
                    activeClusterId={activeCluster?.id ?? null}
                    boxSelect={boxSelect}
                    fitSeq={fit.seq}
                    fitIds={fit.ids}
                    onToggle={(id) => editable && toggle(id)}
                    onBoxSelect={addToSelection}
                    onTileStatus={setTileStatus}
                  />
                </div>

                <aside className="geo-side" aria-label="Clusters and selection">
                  {editable && (
                    <section className="card side-card selection-card" aria-label="Selection">
                      <div className="side-card-header">
                        <h2>{sel && sel.total > 0 ? `${formatNumber(sel.total)} outlets selected` : 'Select outlets'}</h2>
                        {sel && sel.total > 0 && <button type="button" className="icon-button" aria-label="Clear selection" onClick={clearSelection}><X size={15} /></button>}
                      </div>
                      {(!sel || sel.total === 0) && <p className="muted small">Click outlets on the map, use <strong>Box select</strong>, or tick them in the list below.</p>}
                      {sel && sel.total > 0 && (
                        <div className="selection-actions">
                          <button type="button" className="button button-small button-primary" onClick={() => setDialog({ kind: 'new' })} disabled={busy || sel.outsideScope > 0}><Plus size={14} aria-hidden="true" /> New cluster</button>
                          <select className="select select-small" aria-label="Move selected outlets to cluster" value="" disabled={busy || detail.clusters.length === 0 || sel.outsideScope > 0}
                            onChange={(e) => e.target.value && void moveSelection(Number(e.target.value))}>
                            <option value="">Move to cluster…</option>
                            {detail.clusters.map((k) => <option key={k.id} value={k.id}>{clusterLabel(k)} ({k.outletCount})</option>)}
                          </select>
                          <button type="button" className="button button-small" onClick={() => void removeSelection()} disabled={busy || sel.inClusters === 0}>Remove from cluster</button>
                          <button type="button" className="button-link small" onClick={() => setView({ kind: 'selected' })}>Show selected</button>
                        </div>
                      )}
                      {sel && sel.outsideScope > 0 && <p className="field-warning small">{sel.outsideScope} selected outlets are no longer in this territory: they can only be removed from their cluster.</p>}
                    </section>
                  )}

                  <section className="card side-card" aria-label="Cluster list">
                    <div className="side-card-header">
                      <h2>Clusters</h2>
                      <span className="muted small">{formatNumber(detail.clusters.length)}</span>
                    </div>
                    <ul className="territory-list cluster-list">
                      <li>
                        <button type="button" className={`territory-row${view.kind === 'unclustered' ? ' selected' : ''}`} onClick={() => setView({ kind: 'unclustered' })}>
                          <span className="legend-swatch unclustered-swatch" aria-hidden="true" />
                          <span className="territory-row-main"><span>Not in a cluster</span></span>
                          <span className="chip">{formatNumber(detail.customers.filter((c) => c.clusterId === null).length)}</span>
                        </button>
                      </li>
                      {shownClusters.map((k) => (
                        <li key={k.id}>
                          <button type="button" className={`territory-row${activeCluster?.id === k.id ? ' selected' : ''}`} onClick={() => openCluster(k)}>
                            <span className="legend-swatch" style={{ background: k.color }} aria-hidden="true" />
                            <span className="territory-row-main">
                              <span dir="auto"><strong>{k.code}</strong>{k.name ? <> {k.name}</> : null}</span>
                              <span className="muted small">{k.outletCount} outlets · {k.straightKm.toLocaleString('en-US')} km{k.source === 'manual' ? ' · by hand' : ''}</span>
                            </span>
                            {k.locked && <Lock size={13} aria-label="Locked" />}
                          </button>
                        </li>
                      ))}
                    </ul>
                  </section>

                  <section className="card side-card" aria-label="Outlets">
                    {activeCluster ? (
                      <ClusterEditor key={activeCluster.id} cluster={shownClusters.find((k) => k.id === activeCluster.id) ?? activeCluster} editable={editable} busy={busy}
                        onRename={(name) => void updateCluster(activeCluster, { name })}
                        onColor={(color) => pickColor(activeCluster, color)}
                        onAutoColor={() => void updateCluster(activeCluster, { color: null })}
                        onLock={(locked) => void updateCluster(activeCluster, { locked })}
                        onDelete={() => setDialog({ kind: 'delete', cluster: activeCluster })} />
                    ) : (
                      <h2>{view.kind === 'selected' ? 'Selected outlets' : 'Outlets not in a cluster'}</h2>
                    )}
                    <div className="side-card-header">
                      <span className="muted small">{formatNumber(listed.length)} outlets</span>
                      {editable && listed.length > 0 && <button type="button" className="button-link small" onClick={selectList}>Select all {formatNumber(listed.length)}</button>}
                    </div>
                    <ul className="cluster-outlets">
                      {listed.slice(0, 500).map((c) => (
                        <li key={c.id}>
                          <label className={c.inScope ? undefined : 'outlet-left'}>
                            <input type="checkbox" checked={selected.has(c.id)} disabled={!editable} onChange={() => toggle(c.id)} />
                            <span className="territory-row-main">
                              <span dir="auto">{c.name}</span>
                              <span className="muted small">{c.code} · {c.classification ?? '—'} · {c.typeName}{c.status === 'prospect' ? ' · prospect' : ''}{c.inScope ? '' : ' · left the territory'}</span>
                            </span>
                          </label>
                        </li>
                      ))}
                    </ul>
                    {listed.length > 500 && <p className="muted small">Showing the first 500. Select on the map to work with the rest.</p>}
                    <p className="muted small"><Info size={12} aria-hidden="true" /> km = straight-line distance of a short path through the cluster, not a road distance.</p>
                  </section>
                </aside>
              </div>
            </>
          )}
          {territoryId !== null && !detail && !error && <p className="muted">Loading clusters…</p>}
          {territoryRow === null && overview && overview.territories.length > 0 && territoryId === null && <p className="muted">Choose a territory.</p>}
        </div>
      </div>

      {dialog?.kind === 'auto' && detail && stats && (
        <AutoSplitDialog
          territoryCode={detail.territory.code}
          customers={detail.customers}
          clusters={detail.clusters}
          onClose={() => setDialog(null)}
          onSubmit={autoSplit}
        />
      )}
      {dialog?.kind === 'new' && sel && (
        <NewClusterDialog count={sel.total} moving={sel.inClusters} busy={busy} onClose={() => setDialog(null)} onSubmit={(name) => void createFromSelection(name)} />
      )}
      {dialog?.kind === 'delete' && (
        <Modal title={`Delete cluster ${dialog.cluster.code}`} onClose={() => setDialog(null)} width={460}
          footer={<>
            <button type="button" className="button" onClick={() => setDialog(null)}>Cancel</button>
            <button type="button" className="button button-danger" onClick={() => void deleteCluster(dialog.cluster)} disabled={busy}>Delete cluster</button>
          </>}>
          <p>Delete cluster <strong>{clusterLabel(dialog.cluster)}</strong>? Its {formatNumber(dialog.cluster.outletCount)} outlets are not deleted: they become “not in a cluster”.</p>
          <p className="muted">A backup of the database is taken first.</p>
        </Modal>
      )}
    </div>
  )
}

function ClusterEditor({ cluster, editable, busy, onRename, onColor, onAutoColor, onLock, onDelete }: {
  cluster: OutletCluster
  editable: boolean
  busy: boolean
  onRename: (name: string | null) => void
  onColor: (color: string) => void
  onAutoColor: () => void
  onLock: (locked: boolean) => void
  onDelete: () => void
}) {
  const [name, setName] = useState(cluster.name ?? '')
  const commit = () => {
    const next = name.trim() === '' ? null : name.trim()
    if (next !== cluster.name) onRename(next)
  }
  return (
    <div className="cluster-editor">
      <div className="side-card-header">
        <h2>Cluster {cluster.code}</h2>
        <span className="chip">{cluster.outletCount} outlets</span>
      </div>
      <p className="muted small">
        A {cluster.classCounts.A} · B {cluster.classCounts.B} · C {cluster.classCounts.C}{cluster.classCounts.none ? ` · not classified ${cluster.classCounts.none}` : ''} · about {cluster.radiusKm.toLocaleString('en-US')} km across from the middle
      </p>
      {editable ? (
        <>
          <div className="cluster-editor-row">
            <label className="sr-only" htmlFor="cluster-name">Cluster name</label>
            <input id="cluster-name" className="input" placeholder="Name (optional)" value={name} maxLength={80} dir="auto"
              onChange={(e) => setName(e.target.value)} onBlur={commit} onKeyDown={(e) => e.key === 'Enter' && commit()} />
            <input type="color" className="cluster-color" aria-label={`Colour of cluster ${cluster.code}`} value={cluster.color} onChange={(e) => onColor(e.target.value)} />
          </div>
          <div className="cluster-editor-row">
            <button type="button" className="button button-small" aria-pressed={cluster.locked} onClick={() => onLock(!cluster.locked)} disabled={busy}
              title="Locked clusters are kept when the automatic split is redone">
              {cluster.locked ? <><Lock size={14} aria-hidden="true" /> Locked</> : <><LockOpen size={14} aria-hidden="true" /> Not locked</>}
            </button>
            {cluster.customColor && <button type="button" className="button-link small" onClick={onAutoColor}>Automatic colour</button>}
            <span className="toolbar-spacer" />
            <button type="button" className="button button-small button-danger" onClick={onDelete} disabled={busy}><Trash2 size={14} aria-hidden="true" /> Delete</button>
          </div>
        </>
      ) : (
        cluster.name && <p dir="auto">{cluster.name}</p>
      )}
    </div>
  )
}

function NewClusterDialog({ count, moving, busy, onClose, onSubmit }: { count: number; moving: number; busy: boolean; onClose: () => void; onSubmit: (name: string) => void }) {
  const [name, setName] = useState('')
  return (
    <Modal title="New cluster" onClose={onClose} width={440}
      footer={<>
        <button type="button" className="button" onClick={onClose}>Cancel</button>
        <button type="button" className="button button-primary" onClick={() => onSubmit(name)} disabled={busy}>Create cluster</button>
      </>}>
      <p>Group the {formatNumber(count)} selected outlets into a new cluster{moving ? <> ({formatNumber(moving)} of them leave their current cluster)</> : null}.</p>
      <div className="field">
        <label htmlFor="new-cluster-name">Name (optional)</label>
        <input id="new-cluster-name" className="input" value={name} maxLength={80} dir="auto" onChange={(e) => setName(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && onSubmit(name)} />
      </div>
      <p className="muted small">Clusters you make by hand are locked: the automatic split keeps them.</p>
    </Modal>
  )
}
