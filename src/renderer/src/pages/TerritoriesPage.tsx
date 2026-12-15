import { useCallback, useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { AlertTriangle, Archive, Check, CopyPlus, Crosshair, History, MousePointerClick, Pencil, PenTool, Plus, RefreshCw, Rocket, Trash2, Wand2, WifiOff, X } from 'lucide-react'
import type { Feature, MultiPolygon, Polygon } from 'geojson'
import type {
  AppSettings,
  AutoAllocationResult,
  AssignmentHistoryEntry,
  BoundaryLayerInfo,
  Customer,
  MapPointsResult,
  PlanAnalysis,
  Territory,
  TerritoryGeometry,
  TerritoryPlanDetail,
  TerritoryPlanSummary
} from '@shared/types'
import type { TerritoryAttributesInput } from '@shared/territorySchema'
import { Modal } from '../components/Modal'
import { TerritoryFormDialog } from '../components/territories/TerritoryFormDialog'
import { AutoAllocationDialog } from '../components/territories/AutoAllocationDialog'
import { TerritoryMap, type TerritoryMapMode } from '../components/territories/TerritoryMap'
import type { MapBoundaryLayer } from '../components/map/MapView'
import { formatNumber } from '../lib/format'
import { STATUS_LABELS } from '../lib/labels'
import { NEUTRAL } from '../lib/mapColors'
import {
  boundsOf,
  buildPlanPoints,
  countInside,
  mergeAreas,
  OVERLAP_COLOR,
  pointBounds,
  STATE_LABELS,
  suggestCode,
  suggestColor
} from '../lib/territoryLogic'

/** Plan shown when the user returns to this page. */
let lastPlanId: number | null = null

type Dialog =
  | { kind: 'new-plan' }
  | { kind: 'auto-allocate' }
  | { kind: 'new-territory'; geometry: TerritoryGeometry; intro: string }
  | { kind: 'edit-territory'; territory: Territory }
  | { kind: 'delete-territory'; territory: Territory }
  | { kind: 'activate' }
  | { kind: 'delete-plan' }

type Message = { kind: 'success' | 'error' | 'warning'; text: string }

const STATUS_TEXT = { draft: 'Draft', active: 'Active', archived: 'Archived' } as const

function planLabel(p: TerritoryPlanSummary): string {
  return `${p.name} · v${p.version} (${STATUS_TEXT[p.status]})`
}

function shortDate(iso: string | null): string {
  return iso ? new Date(iso).toLocaleString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '—'
}

/** `openAutoAllocation`: opened from the Auto Allocation menu item, so the allocation dialog starts open. */
export function TerritoriesPage({ openAutoAllocation = false }: { openAutoAllocation?: boolean } = {}) {
  const [plans, setPlans] = useState<TerritoryPlanSummary[] | null>(null)
  const [planId, setPlanId] = useState<number | null>(lastPlanId)
  const [detail, setDetail] = useState<TerritoryPlanDetail | null>(null)
  const [analysis, setAnalysis] = useState<PlanAnalysis | null>(null)
  const [mapPoints, setMapPoints] = useState<MapPointsResult | null>(null)
  const [settings, setSettings] = useState<AppSettings | null>(null)
  const [layers, setLayers] = useState<BoundaryLayerInfo[]>([])
  const [boundary, setBoundary] = useState<MapBoundaryLayer | null>(null)
  const [mode, setMode] = useState<TerritoryMapMode>('view')
  const [editId, setEditId] = useState<number | null>(null)
  const [editedShape, setEditedShape] = useState<TerritoryGeometry | null>(null)
  const [finishRequest, setFinishRequest] = useState(0)
  const [picked, setPicked] = useState<Set<number>>(new Set())
  const [selectedTerritoryId, setSelectedTerritoryId] = useState<number | null>(null)
  const [selectedPoint, setSelectedPoint] = useState<number | null>(null)
  const [customer, setCustomer] = useState<Customer | null>(null)
  const [history, setHistory] = useState<AssignmentHistoryEntry[]>([])
  const [pinTarget, setPinTarget] = useState<string>('')
  const [pinReason, setPinReason] = useState('')
  const [dialog, setDialog] = useState<Dialog | null>(openAutoAllocation ? { kind: 'auto-allocate' } : null)
  const [message, setMessage] = useState<Message | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [tileStatus, setTileStatus] = useState<'unknown' | 'ok' | 'error'>('unknown')
  const [fit, setFit] = useState<{ seq: number; bounds: [[number, number], [number, number]] } | null>(null)

  const fail = (text: string) => setMessage({ kind: 'error', text })
  const zoomTo = (bounds: [[number, number], [number, number]] | null) => bounds && setFit((f) => ({ seq: (f?.seq ?? 0) + 1, bounds }))

  // ---- loading ----
  const loadPlans = useCallback(async (): Promise<TerritoryPlanSummary[]> => {
    const res = await window.rtm.plans.list()
    if (!res.ok) {
      setError(res.error.message)
      return []
    }
    setPlans(res.data)
    return res.data
  }, [])

  useEffect(() => {
    void (async () => {
      const [list, s, l, p] = await Promise.all([loadPlans(), window.rtm.settings.get(), window.rtm.boundaries.list(), window.rtm.map.points({})])
      if (s.ok) setSettings(s.data)
      if (l.ok) setLayers(l.data)
      if (p.ok) setMapPoints(p.data)
      else setError(p.error.message)
      setPlanId((current) => {
        if (current !== null && list.some((x) => x.id === current)) return current
        return (list.find((x) => x.status === 'active') ?? list.find((x) => x.status === 'draft') ?? list[0])?.id ?? null
      })
    })()
  }, [loadPlans])

  const refreshPlan = useCallback(async (id: number): Promise<TerritoryPlanDetail | null> => {
    const [d, a] = await Promise.all([window.rtm.plans.get(id), window.rtm.plans.analyze(id)])
    if (!d.ok) {
      setError(d.error.message)
      return null
    }
    if (!a.ok) {
      setError(a.error.message)
      return null
    }
    setError(null)
    setDetail(d.data)
    setAnalysis(a.data)
    return d.data
  }, [])

  useEffect(() => {
    lastPlanId = planId
    setDetail(null)
    setAnalysis(null)
    setSelectedTerritoryId(null)
    setSelectedPoint(null)
    setMode('view')
    setPicked(new Set())
    if (planId === null) return
    void refreshPlan(planId).then((d) => d && zoomTo(boundsOf(d.territories.map((t) => t.geometry))))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [planId, refreshPlan])

  const plan = detail?.plan ?? null
  const territories = useMemo(() => detail?.territories ?? [], [detail])
  const isDraft = plan?.status === 'draft'
  const readOnly = plan?.status === 'archived'

  const points = useMemo(
    () => (analysis && mapPoints && detail ? buildPlanPoints(analysis, mapPoints.points, detail.territories) : null),
    [analysis, mapPoints, detail]
  )
  const stats = useMemo(() => new Map((analysis?.territories ?? []).map((s) => [s.territoryId, s])), [analysis])
  const byId = useMemo(() => new Map(territories.map((t) => [t.id, t])), [territories])

  // Zoom to customers when the plan has no territories yet.
  useEffect(() => {
    if (points && territories.length === 0 && planId !== null) zoomTo(pointBounds(points.lat, points.lng))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [points === null, planId])

  // ---- selected customer ----
  const selectedCustomerId = selectedPoint !== null && points ? points.customerIds[selectedPoint] : null
  useEffect(() => {
    setCustomer(null)
    setHistory([])
    setPinReason('')
    if (selectedCustomerId === null) return
    let cancelled = false
    void Promise.all([window.rtm.customers.get(selectedCustomerId), window.rtm.assignments.history(selectedCustomerId)]).then(([c, h]) => {
      if (cancelled) return
      if (c.ok) setCustomer(c.data)
      else fail(c.error.message)
      if (h.ok) setHistory(h.data)
    })
    return () => {
      cancelled = true
    }
  }, [selectedCustomerId, analysis])

  useEffect(() => {
    if (selectedPoint === null || !points) return
    const tid = points.territoryIds[selectedPoint]
    setPinTarget(tid === null ? '' : String(tid))
  }, [selectedPoint, points])

  // ---- boundary reference layer ----
  async function showBoundary(id: number | null) {
    setPicked(new Set())
    if (id === null) return setBoundary(null)
    const info = layers.find((l) => l.id === id)
    const res = await window.rtm.boundaries.get(id)
    if (!res.ok || !info) return fail(res.ok ? 'Boundary layer not found.' : res.error.message)
    setBoundary({ ...info, geojson: res.data.geojson })
  }

  // ---- plan actions ----
  async function createPlan(name: string, notes: string): Promise<string | null> {
    const res = await window.rtm.plans.create({ name, notes })
    if (!res.ok) return res.error.message
    setDialog(null)
    await loadPlans()
    setPlanId(res.data.id)
    setMessage({ kind: 'success', text: `Created draft plan "${res.data.name}". Draw territories on the map, then activate the plan.` })
    return null
  }

  async function autoAllocated(result: AutoAllocationResult) {
    await loadPlans()
    setPlanId(result.plan.id)
    setMessage({
      kind: 'success',
      text: `Auto Allocation created the draft "${result.plan.name}" with ${result.territories.length} territories. Review the shapes and salesmen, adjust them if needed, then activate the plan.`
    })
  }

  async function createVersion() {
    if (!plan) return
    setBusy(true)
    const res = await window.rtm.plans.createVersion(plan.id)
    setBusy(false)
    if (!res.ok) return fail(res.error.message)
    await loadPlans()
    setPlanId(res.data.id)
    setMessage({ kind: 'success', text: `Created draft version ${res.data.version} of "${res.data.name}" (a copy of version ${plan.version}). Edit it, then activate it.` })
  }

  async function activate() {
    if (!plan) return
    setBusy(true)
    const res = await window.rtm.plans.activate(plan.id)
    setBusy(false)
    setDialog(null)
    if (!res.ok) return fail(res.error.message)
    await loadPlans()
    await refreshPlan(plan.id)
    const a = res.data.assignments
    setMessage({
      kind: a.unassigned > 0 ? 'warning' : 'success',
      text: `"${res.data.plan.name}" v${res.data.plan.version} is now the active plan. ${formatNumber(a.assigned)} customers assigned, ${formatNumber(a.unassigned)} not in a territory. Backup taken first: ${res.data.backupFileName}.`
    })
  }

  async function deletePlan() {
    if (!plan) return
    const res = await window.rtm.plans.deleteDraft(plan.id)
    setDialog(null)
    if (!res.ok) return fail(res.error.message)
    const list = await loadPlans()
    setPlanId((list.find((x) => x.status === 'active') ?? list[0])?.id ?? null)
    setMessage({ kind: 'success', text: `Deleted draft "${plan.name}" v${plan.version}. A backup was taken first: ${res.data.backupFileName}.` })
  }

  async function updateAssignments() {
    if (!plan) return
    setBusy(true)
    const res = await window.rtm.plans.updateAssignments(plan.id)
    setBusy(false)
    if (!res.ok) return fail(res.error.message)
    await refreshPlan(plan.id)
    setMessage({ kind: 'success', text: `Assignments updated: ${formatNumber(res.data.added)} added, ${formatNumber(res.data.closed)} ended (kept in the history).` })
  }

  // ---- territory actions ----
  function startDraw() {
    setSelectedPoint(null)
    setSelectedTerritoryId(null)
    setMode('draw')
  }

  function openNewTerritory(geometry: TerritoryGeometry) {
    setMode('view')
    setPicked(new Set())
    const inside = points ? countInside(geometry, points.lat, points.lng) : 0
    setDialog({ kind: 'new-territory', geometry, intro: `The new shape contains ${formatNumber(inside)} customer${inside === 1 ? '' : 's'}.` })
  }

  function createFromAreas() {
    if (!boundary) return
    const features = boundary.geojson.features.filter((_f, i) => picked.has(i)) as Feature<Polygon | MultiPolygon>[]
    const geometry = mergeAreas(features)
    if (geometry) openNewTerritory(geometry)
  }

  async function saveNewTerritory(geometry: TerritoryGeometry, values: TerritoryAttributesInput): Promise<string | null> {
    if (!plan) return 'No plan selected.'
    const res = await window.rtm.territories.create({ planId: plan.id, geometry, ...values })
    if (!res.ok) return res.error.message
    setDialog(null)
    await refreshPlan(plan.id)
    await loadPlans()
    setSelectedTerritoryId(res.data.id)
    setMessage({ kind: 'success', text: `Added territory ${res.data.code} – ${res.data.name}.` })
    return null
  }

  async function saveTerritory(t: Territory, values: TerritoryAttributesInput): Promise<string | null> {
    const res = await window.rtm.territories.update({ id: t.id, values })
    if (!res.ok) return res.error.message
    setDialog(null)
    await refreshPlan(t.planId)
    setMessage({ kind: 'success', text: `Saved territory ${res.data.code} – ${res.data.name}.` })
    return null
  }

  async function saveShape() {
    if (editId === null || !editedShape || !plan) return
    const res = await window.rtm.territories.update({ id: editId, geometry: editedShape })
    if (!res.ok) return fail(res.error.message)
    setMode('view')
    setEditId(null)
    setEditedShape(null)
    await refreshPlan(plan.id)
    setMessage({ kind: 'success', text: `Saved the new shape of ${res.data.code}. Customer counts were recalculated.` })
  }

  async function deleteTerritory(t: Territory) {
    const res = await window.rtm.territories.remove(t.id)
    setDialog(null)
    if (!res.ok) return fail(res.error.message)
    setSelectedTerritoryId(null)
    await refreshPlan(t.planId)
    await loadPlans()
    setMessage({ kind: 'success', text: `Deleted territory ${t.code} from the draft.` })
  }

  async function pin(territoryId: number | null) {
    if (!plan || selectedCustomerId === null) return
    const res = await window.rtm.assignments.pin({ planId: plan.id, customerId: selectedCustomerId, territoryId, reason: pinReason || undefined })
    if (!res.ok) return fail(res.error.message)
    await refreshPlan(plan.id)
    setMessage({ kind: 'success', text: territoryId === null ? 'Pin removed: the territory boundaries decide again.' : 'Customer pinned to the territory.' })
  }

  function selectTerritory(id: number) {
    setSelectedTerritoryId(id)
    setSelectedPoint(null)
  }

  function togglePicked(index: number) {
    setPicked((s) => {
      const next = new Set(s)
      if (next.has(index)) next.delete(index)
      else next.add(index)
      return next
    })
  }

  // ---- render ----
  const tiles = settings
    ? { enabled: settings.basemapEnabled, url: settings.tileProvider.url, attribution: settings.tileProvider.attribution, maxZoom: settings.tileProvider.maxZoom }
    : { enabled: false, url: '', attribution: '', maxZoom: 19 }
  const selectedTerritory = selectedTerritoryId !== null ? byId.get(selectedTerritoryId) ?? null : null
  const activePlan = plans?.find((p) => p.status === 'active') ?? null
  const selectedState = selectedPoint !== null && points ? points.states[selectedPoint] : null

  if (plans && plans.length === 0) {
    return (
      <div className="page">
        <section className="card empty-state territory-empty">
          <h2>No territory plans yet</h2>
          <p>A plan is a set of territories drawn on the map. Plans are versioned: you edit a draft, then activate it.
            The previous plan is archived with its assignment history.</p>
          <div className="toolbar toolbar-center">
            <button type="button" className="button button-primary" onClick={() => setDialog({ kind: 'new-plan' })}><Plus size={15} aria-hidden="true" /> Create the first plan</button>
            <button type="button" className="button" onClick={() => setDialog({ kind: 'auto-allocate' })}><Wand2 size={15} aria-hidden="true" /> Auto allocate</button>
          </div>
        </section>
        {dialog?.kind === 'new-plan' && <NewPlanDialog onClose={() => setDialog(null)} onSubmit={createPlan} />}
        {dialog?.kind === 'auto-allocate' && <AutoAllocationDialog onClose={() => setDialog(null)} onCreated={(r) => void autoAllocated(r)} />}
      </div>
    )
  }

  return (
    <div className="page geo-page territories-page">
      <div className="toolbar">
        <label className="sr-only" htmlFor="plan-select">Territory plan</label>
        <select id="plan-select" className="select plan-select" value={planId ?? ''} onChange={(e) => setPlanId(Number(e.target.value))} disabled={mode !== 'view'}>
          {(plans ?? []).map((p) => <option key={p.id} value={p.id}>{planLabel(p)}</option>)}
        </select>
        {plan && <span className={`chip chip-plan-${plan.status}`}>{STATUS_TEXT[plan.status]}</span>}
        <span className="toolbar-spacer" />
        <button type="button" className="button" onClick={() => setDialog({ kind: 'new-plan' })} disabled={mode !== 'view'}><Plus size={15} aria-hidden="true" /> New plan</button>
        <button type="button" className="button" onClick={() => setDialog({ kind: 'auto-allocate' })} disabled={mode !== 'view'}><Wand2 size={15} aria-hidden="true" /> Auto allocate</button>
        {plan && <button type="button" className="button" onClick={() => void createVersion()} disabled={busy || mode !== 'view'}><CopyPlus size={15} aria-hidden="true" /> New version</button>}
        {plan && isDraft && <button type="button" className="button button-danger" onClick={() => setDialog({ kind: 'delete-plan' })} disabled={mode !== 'view'}><Trash2 size={15} aria-hidden="true" /> Delete draft</button>}
        {plan && isDraft && <button type="button" className="button button-primary" onClick={() => setDialog({ kind: 'activate' })} disabled={busy || mode !== 'view' || territories.length === 0}><Rocket size={15} aria-hidden="true" /> Activate plan</button>}
      </div>

      {plan?.status === 'draft' && mode === 'view' && (
        <div className="notice" role="note">
          <PenTool size={16} aria-hidden="true" />
          <span>Draft: changes are not live until you activate this plan. Customer counts are calculated from the current shapes.</span>
        </div>
      )}
      {plan?.status === 'active' && (
        <div className="notice" role="note">
          <Check size={16} aria-hidden="true" />
          <span style={{ flex: 1 }}>Active plan since {shortDate(plan.activatedAt)}. Shapes are locked: use <strong>New version</strong> to redraw territories. Names, owners and colours can still be edited.</span>
        </div>
      )}
      {plan?.status === 'archived' && (
        <div className="notice" role="note">
          <Archive size={16} aria-hidden="true" />
          <span>Archived plan (read-only), replaced on {shortDate(plan.archivedAt)}. It shows how customers were assigned at that time.</span>
        </div>
      )}
      {plan?.status === 'active' && (analysis?.pendingChanges ?? 0) > 0 && (
        <div className="notice notice-warning" role="status">
          <RefreshCw size={16} aria-hidden="true" />
          <span style={{ flex: 1 }}>{formatNumber(analysis!.pendingChanges)} customers need their assignment updated (new, moved or closed customers since the last update).</span>
          <button type="button" className="button button-small" onClick={() => void updateAssignments()} disabled={busy}>Update assignments</button>
        </div>
      )}
      {mode === 'draw' && (
        <div className="notice notice-info" role="status">
          <PenTool size={16} aria-hidden="true" />
          <span style={{ flex: 1 }}>Click on the map to add corners. Click the first corner again (or <strong>Finish</strong>) to close the shape. Corners snap to nearby territory and boundary edges.</span>
          <button type="button" className="button button-small button-primary" onClick={() => setFinishRequest((n) => n + 1)}>Finish</button>
          <button type="button" className="button button-small" onClick={() => setMode('view')}>Cancel</button>
        </div>
      )}
      {mode === 'edit' && (
        <div className="notice notice-info" role="status">
          <Pencil size={16} aria-hidden="true" />
          <span style={{ flex: 1 }}>Drag a corner to move it, drag a middle point to add a corner, right-click a corner to remove it.</span>
          <button type="button" className="button button-small button-primary" onClick={() => void saveShape()} disabled={!editedShape}>Save shape</button>
          <button type="button" className="button button-small" onClick={() => { setMode('view'); setEditId(null); setEditedShape(null) }}>Cancel</button>
        </div>
      )}
      {mode === 'pick' && (
        <div className="notice notice-info" role="status">
          <MousePointerClick size={16} aria-hidden="true" />
          <span style={{ flex: 1 }}>Click areas of “{boundary?.name}” to select them ({formatNumber(picked.size)} selected). The territory gets the combined shape.</span>
          <button type="button" className="button button-small button-primary" onClick={createFromAreas} disabled={picked.size === 0}>Create territory</button>
          <button type="button" className="button button-small" onClick={() => { setMode('view'); setPicked(new Set()) }}>Cancel</button>
        </div>
      )}
      {settings?.basemapEnabled && tileStatus === 'error' && (
        <div className="notice notice-warning" role="status">
          <WifiOff size={16} aria-hidden="true" />
          <span>Background map tiles are not loading. Territories and customers are still shown. The background can be turned off in Geographic Explorer › Map background.</span>
        </div>
      )}
      {message && (
        <div className={`notice notice-${message.kind}`} role="status">
          <span style={{ flex: 1 }}>{message.text}</span>
          <button type="button" className="button-link" onClick={() => setMessage(null)}>Dismiss</button>
        </div>
      )}
      {error && <div className="alert alert-error" role="alert"><AlertTriangle size={18} aria-hidden="true" /><span>Could not load the territory plan: {error}</span></div>}

      <div className="geo-layout">
        <div className={`map-wrap${settings && !settings.basemapEnabled ? ' map-no-basemap' : ''}`} aria-busy={!analysis}>
          <TerritoryMap
            tiles={tiles}
            territories={territories}
            selectedTerritoryId={selectedTerritoryId}
            points={points}
            selectedPoint={selectedPoint}
            boundary={boundary}
            pickedAreas={picked}
            mode={mode}
            editTerritoryId={editId}
            finishRequest={finishRequest}
            fit={fit}
            onTerritoryClick={selectTerritory}
            onPointClick={(i) => { setSelectedPoint(i); setSelectedTerritoryId(null) }}
            onAreaClick={togglePicked}
            onShapeDrawn={openNewTerritory}
            onShapeChange={setEditedShape}
            onTileStatus={setTileStatus}
          />
          {mapPoints && mapPoints.points.ids.length === 0 && (
            <div className="map-overlay" role="status">
              <strong>No customers with coordinates yet.</strong>
              <span>You can draw territories now; <Link to="/import-export">import customers</Link> to see who falls inside them.</span>
            </div>
          )}
        </div>

        <aside className="geo-side" aria-label="Territory details">
          {customer && selectedPoint !== null && points && (
            <section className="card side-card" aria-label="Selected customer">
              <div className="side-card-header">
                <h2 dir="auto">{customer.name}</h2>
                <button type="button" className="icon-button" aria-label="Close customer details" onClick={() => setSelectedPoint(null)}><X size={16} /></button>
              </div>
              <dl className="details-list">
                <dt>Code</dt><dd>{customer.customerCode}</dd>
                <dt>Status</dt><dd>{STATUS_LABELS[customer.status]}</dd>
                <dt>Class</dt><dd>{customer.classification ?? 'Not classified'}</dd>
                <dt>Territory</dt><dd>{points.territoryIds[selectedPoint] !== null ? `${byId.get(points.territoryIds[selectedPoint]!)?.code} – ${byId.get(points.territoryIds[selectedPoint]!)?.name}` : 'None'}</dd>
                <dt>Placement</dt><dd>{selectedState ? STATE_LABELS[selectedState] : '—'}</dd>
              </dl>
              {!readOnly && (
                <div className="pin-box">
                  <label htmlFor="pin-target" className="small muted">Assign manually (pin)</label>
                  <select id="pin-target" className="select" value={pinTarget} onChange={(e) => setPinTarget(e.target.value)}>
                    <option value="">— choose a territory —</option>
                    {territories.map((t) => <option key={t.id} value={t.id}>{t.code} – {t.name}</option>)}
                  </select>
                  <input className="input" aria-label="Reason for the manual assignment" placeholder="Reason (optional), e.g. key account" value={pinReason} maxLength={300} onChange={(e) => setPinReason(e.target.value)} />
                  <div className="toolbar">
                    <button type="button" className="button button-small" disabled={!pinTarget} onClick={() => void pin(Number(pinTarget))}>Pin to territory</button>
                    {selectedState === 'manual' && <button type="button" className="button button-small" onClick={() => void pin(null)}>Remove pin</button>}
                  </div>
                  <p className="field-hint">A pin keeps the customer in that territory even when boundaries change.</p>
                </div>
              )}
              <h3 className="side-subtitle"><History size={14} aria-hidden="true" /> Assignment history</h3>
              {history.length === 0 ? <p className="muted small">No stored assignments yet (drafts are calculated live until activated).</p> : (
                <ul className="assignment-history">
                  {history.map((h) => (
                    <li key={h.id}>
                      <strong>{h.territoryCode}</strong> <span dir="auto">{h.territoryName}</span>
                      <span className="muted small"> · {h.planName} v{h.planVersion} · {h.method === 'manual' ? 'manual' : 'by boundary'}</span>
                      <div className="muted small">{shortDate(h.assignedAt)} → {h.unassignedAt ? `${shortDate(h.unassignedAt)}${h.endReason ? ` (${h.endReason})` : ''}` : 'current'}</div>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          )}

          {selectedTerritory && (
            <section className="card side-card" aria-label="Selected territory">
              <div className="side-card-header">
                <h2 dir="auto"><span className="legend-swatch inline" style={{ background: selectedTerritory.color }} aria-hidden="true" /> {selectedTerritory.code} – {selectedTerritory.name}</h2>
                <button type="button" className="icon-button" aria-label="Close territory details" onClick={() => setSelectedTerritoryId(null)}><X size={16} /></button>
              </div>
              <dl className="details-list">
                <dt>Owner</dt><dd dir="auto">{selectedTerritory.ownerName ?? '—'}</dd>
                <dt>Customers</dt><dd>{formatNumber(stats.get(selectedTerritory.id)?.customers ?? 0)} ({formatNumber(stats.get(selectedTerritory.id)?.activeCustomers ?? 0)} active)</dd>
                <dt>A / B / C</dt><dd>{stats.get(selectedTerritory.id)?.classA ?? 0} / {stats.get(selectedTerritory.id)?.classB ?? 0} / {stats.get(selectedTerritory.id)?.classC ?? 0}</dd>
                <dt>Potential</dt><dd>{formatNumber(Math.round(stats.get(selectedTerritory.id)?.potentialSum ?? 0))}</dd>
                {selectedTerritory.notes && <><dt>Notes</dt><dd dir="auto">{selectedTerritory.notes}</dd></>}
              </dl>
              {!readOnly && mode === 'view' && (
                <div className="toolbar">
                  <button type="button" className="button button-small" onClick={() => setDialog({ kind: 'edit-territory', territory: selectedTerritory })}><Pencil size={14} aria-hidden="true" /> Edit details</button>
                  {isDraft && <button type="button" className="button button-small" onClick={() => { setEditId(selectedTerritory.id); setEditedShape(null); setMode('edit') }}><PenTool size={14} aria-hidden="true" /> Edit shape</button>}
                  {isDraft && <button type="button" className="button button-small button-danger" onClick={() => setDialog({ kind: 'delete-territory', territory: selectedTerritory })}><Trash2 size={14} aria-hidden="true" /> Delete</button>}
                </div>
              )}
            </section>
          )}

          <section className="card side-card" aria-label="Plan summary">
            <h2>Customers in this plan</h2>
            {analysis ? (
              <ul className="legend">
                <li><span className="legend-row"><span className="legend-label">Assigned to a territory</span><span className="legend-count">{formatNumber(analysis.assigned)}</span></span></li>
                <li><span className="legend-row"><span className="legend-swatch" style={{ background: NEUTRAL }} aria-hidden="true" /><span className="legend-label">Not in any territory</span><span className="legend-count">{formatNumber(analysis.unassigned - analysis.inOverlap)}</span></span></li>
                <li><span className="legend-row"><span className="legend-swatch" style={{ background: OVERLAP_COLOR }} aria-hidden="true" /><span className="legend-label">In overlapping territories</span><span className="legend-count">{formatNumber(analysis.inOverlap)}</span></span></li>
                <li><span className="legend-row"><span className="legend-label">Pinned manually</span><span className="legend-count">{formatNumber(analysis.manualPins)}</span></span></li>
                {analysis.withoutCoordinates > 0 && (
                  <li className="quality-row"><AlertTriangle size={14} aria-hidden="true" /><span>{formatNumber(analysis.withoutCoordinates)} customers have no coordinates and cannot be placed. <Link to="/customers">Customers</Link></span></li>
                )}
              </ul>
            ) : <p className="muted small">Calculating…</p>}
            {(analysis?.overlaps.length ?? 0) > 0 && (
              <div className="overlap-list" role="status">
                <p className="field-warning"><AlertTriangle size={13} aria-hidden="true" /> {analysis!.overlaps.length} pair{analysis!.overlaps.length === 1 ? '' : 's'} of territories overlap:</p>
                <ul>
                  {analysis!.overlaps.slice(0, 20).map((o) => (
                    <li key={`${o.territoryAId}-${o.territoryBId}`}>
                      <button type="button" className="button-link" onClick={() => selectTerritory(o.territoryAId)}>{byId.get(o.territoryAId)?.code}</button>
                      {' and '}
                      <button type="button" className="button-link" onClick={() => selectTerritory(o.territoryBId)}>{byId.get(o.territoryBId)?.code}</button>
                      <span className="muted small"> · {o.areaKm2 < 0.01 ? '< 0.01' : o.areaKm2.toLocaleString('en-US')} km²</span>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </section>

          <section className="card side-card" aria-label="Territories">
            <div className="side-card-header">
              <h2>Territories ({territories.length})</h2>
              <button type="button" className="icon-button" aria-label="Zoom to all territories" title="Zoom to all territories" onClick={() => zoomTo(boundsOf(territories.map((t) => t.geometry)))} disabled={territories.length === 0}><Crosshair size={15} /></button>
            </div>
            {isDraft && (
              <div className="toolbar">
                <button type="button" className="button button-small button-primary" onClick={startDraw} disabled={mode !== 'view'}><PenTool size={14} aria-hidden="true" /> Draw territory</button>
                <button type="button" className="button button-small" onClick={() => { setSelectedPoint(null); setMode('pick') }} disabled={mode !== 'view' || !boundary}
                  title={boundary ? undefined : 'Show a boundary layer below first'}><MousePointerClick size={14} aria-hidden="true" /> From boundary areas</button>
              </div>
            )}
            {territories.length === 0 ? (
              <p className="muted small">{isDraft ? 'No territories yet. Draw one on the map, or build one from imported boundary areas (e.g. districts).' : 'This plan has no territories.'}</p>
            ) : (
              <ul className="territory-list">
                {territories.map((t) => (
                  <li key={t.id}>
                    <button type="button" className={`territory-row${t.id === selectedTerritoryId ? ' selected' : ''}`}
                      onClick={() => { selectTerritory(t.id); zoomTo(boundsOf([t.geometry])) }} aria-pressed={t.id === selectedTerritoryId}>
                      <span className="legend-swatch" style={{ background: t.color }} aria-hidden="true" />
                      <span className="territory-row-main">
                        <span><strong>{t.code}</strong> <span dir="auto">{t.name}</span></span>
                        <span className="muted small" dir="auto">{t.ownerName ?? 'No owner'}</span>
                      </span>
                      <span className="legend-count">{formatNumber(stats.get(t.id)?.customers ?? 0)}</span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
            <div className="field">
              <label htmlFor="ref-layer" className="small muted">Reference boundaries</label>
              <select id="ref-layer" className="select" value={boundary?.id ?? ''} onChange={(e) => void showBoundary(e.target.value ? Number(e.target.value) : null)} disabled={mode !== 'view'}>
                <option value="">None</option>
                {layers.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
              </select>
              {layers.length === 0 && <span className="field-hint">Import governorate or district boundaries in Geographic Explorer to use them here.</span>}
            </div>
          </section>
        </aside>
      </div>

      {dialog?.kind === 'new-plan' && <NewPlanDialog onClose={() => setDialog(null)} onSubmit={createPlan} />}
      {dialog?.kind === 'auto-allocate' && <AutoAllocationDialog onClose={() => setDialog(null)} onCreated={(r) => void autoAllocated(r)} />}
      {dialog?.kind === 'new-territory' && plan && (
        <TerritoryFormDialog title="New territory" planStatus={plan.status} intro={dialog.intro}
          initial={{ code: suggestCode(territories), name: '', ownerName: '', color: suggestColor(territories), notes: '' }}
          onClose={() => setDialog(null)} onSubmit={(v) => saveNewTerritory(dialog.geometry, v)} />
      )}
      {dialog?.kind === 'edit-territory' && plan && (
        <TerritoryFormDialog title={`Edit territory ${dialog.territory.code}`} planStatus={plan.status}
          initial={{ code: dialog.territory.code, name: dialog.territory.name, ownerName: dialog.territory.ownerName ?? '', color: dialog.territory.color, notes: dialog.territory.notes ?? '' }}
          onClose={() => setDialog(null)} onSubmit={(v) => saveTerritory(dialog.territory, v)} />
      )}
      {dialog?.kind === 'delete-territory' && (
        <Modal title="Delete territory" onClose={() => setDialog(null)} width={460}
          footer={<>
            <button type="button" className="button" onClick={() => setDialog(null)}>Cancel</button>
            <button type="button" className="button button-danger" onClick={() => void deleteTerritory(dialog.territory)}>Delete territory</button>
          </>}>
          <p>Delete <strong>{dialog.territory.code} – {dialog.territory.name}</strong> from this draft?</p>
          <p className="muted">Only the draft changes. Active and archived plans, and their history, are not affected. Manual pins to this territory in the draft are removed.</p>
        </Modal>
      )}
      {dialog?.kind === 'delete-plan' && plan && (
        <Modal title="Delete draft plan" onClose={() => setDialog(null)} width={480}
          footer={<>
            <button type="button" className="button" onClick={() => setDialog(null)}>Cancel</button>
            <button type="button" className="button button-danger" onClick={() => void deletePlan()}>Delete draft</button>
          </>}>
          <p>Delete the draft <strong>{plan.name} v{plan.version}</strong> with its {plan.territoryCount} territories?</p>
          <p className="muted">A backup of the database is taken first. Active and archived plans are never deleted.</p>
        </Modal>
      )}
      {dialog?.kind === 'activate' && plan && analysis && (
        <Modal title="Activate plan" onClose={() => setDialog(null)} width={540}
          footer={<>
            <button type="button" className="button" onClick={() => setDialog(null)}>Cancel</button>
            <button type="button" className="button button-primary" onClick={() => void activate()} disabled={busy}>{busy ? 'Activating…' : 'Activate plan'}</button>
          </>}>
          <p>Make <strong>{plan.name} v{plan.version}</strong> ({territories.length} territories) the active plan?</p>
          <ul className="column-list">
            <li>{formatNumber(analysis.assigned)} customers will be assigned to a territory.</li>
            <li>{formatNumber(analysis.unassigned - analysis.inOverlap)} customers are not inside any territory.</li>
            {analysis.inOverlap > 0 && <li><strong>{formatNumber(analysis.inOverlap)} customers are inside overlapping territories and will stay unassigned</strong> until you fix the shapes or pin them.</li>}
            {analysis.overlaps.length > 0 && <li>{analysis.overlaps.length} pairs of territories overlap.</li>}
          </ul>
          <p className="muted">
            {activePlan ? <>The current active plan <strong>{activePlan.name} v{activePlan.version}</strong> will be archived (kept read-only with its assignment history). </> : null}
            A backup of the database is taken first.
          </p>
        </Modal>
      )}
    </div>
  )
}

function NewPlanDialog({ onClose, onSubmit }: { onClose: () => void; onSubmit: (name: string, notes: string) => Promise<string | null> }) {
  const [name, setName] = useState('')
  const [notes, setNotes] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  return (
    <Modal title="New territory plan" onClose={onClose} width={480}
      footer={<>
        <button type="button" className="button" onClick={onClose}>Cancel</button>
        <button type="submit" form="new-plan" className="button button-primary" disabled={busy}>Create draft</button>
      </>}>
      <form id="new-plan" className="form-grid" noValidate onSubmit={(e) => {
        e.preventDefault()
        if (!name.trim()) return setError('Enter a plan name.')
        setBusy(true)
        void onSubmit(name, notes).then((err) => {
          setBusy(false)
          setError(err)
        })
      }}>
        <p className="span-2 muted">The plan starts as a draft (version 1). To change an existing plan, select it and use “New version” instead.</p>
        {error && <div className="span-2 notice notice-error" role="alert">{error}</div>}
        <div className="field span-2">
          <label htmlFor="np-name">Plan name <span className="required">*</span></label>
          <input id="np-name" className="input" dir="auto" value={name} maxLength={80} onChange={(e) => setName(e.target.value)} placeholder="e.g. Greater Cairo 2027" />
        </div>
        <div className="field span-2">
          <label htmlFor="np-notes">Notes</label>
          <textarea id="np-notes" className="textarea" dir="auto" value={notes} maxLength={1000} onChange={(e) => setNotes(e.target.value)} />
        </div>
      </form>
    </Modal>
  )
}
