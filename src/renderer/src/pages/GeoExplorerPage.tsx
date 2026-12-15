import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { AlertTriangle, Crosshair, Layers, MapPinOff, Pencil, Trash2, Upload, WifiOff, X } from 'lucide-react'
import { DEFAULT_TILE_PROVIDER } from '@shared/constants'
import type { AppSettings, BoundaryLayerInfo, Customer, CustomerFacets, CustomerType, MapPointsResult } from '@shared/types'
import { CustomerFilterBar } from '../components/CustomerFilterBar'
import { CustomerFormDialog } from '../components/CustomerFormDialog'
import { Modal } from '../components/Modal'
import { BoundaryImportDialog } from '../components/map/BoundaryImportDialog'
import { TileSettingsDialog } from '../components/map/TileSettingsDialog'
import { MapView, type FeatureClick, type MapBoundaryLayer } from '../components/map/MapView'
import { setCustomerFilters, toCustomerFilter, useCustomerFilters } from '../lib/customerFilters'
import { buildLegend, categoryKeys, COLOR_BY_LABELS, colorKey, NEUTRAL, type ColorBy } from '../lib/mapColors'
import { countPointsInFeature, pointsAtSameLocation, visibleIndices } from '../lib/mapIndex'
import { isPublicOsmTiles } from '../lib/mapText'
import { useDebounced } from '../lib/useDebounced'
import { formatNumber } from '../lib/format'
import { STATUS_LABELS } from '../lib/labels'

/** The filter the map was last zoomed to; returning to the map with the same filter keeps the view. */
let lastFitKey: string | null = null
let osmNoticeDismissed = false

interface AreaInfo extends FeatureClick {
  count: number
}

export function GeoExplorerPage() {
  const [filters] = useCustomerFilters()
  const search = useDebounced(filters.search, 300)
  const [types, setTypes] = useState<CustomerType[]>([])
  const [facets, setFacets] = useState<CustomerFacets | null>(null)
  const [settings, setSettings] = useState<AppSettings | null>(null)
  const [layers, setLayers] = useState<BoundaryLayerInfo[]>([])
  const [layerData, setLayerData] = useState<Map<number, MapBoundaryLayer>>(new Map())
  const [shownLayerIds, setShownLayerIds] = useState<Set<number>>(new Set())
  const [result, setResult] = useState<MapPointsResult | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [colorBy, setColorBy] = useState<ColorBy>('type')
  const [hidden, setHidden] = useState<Set<string>>(new Set())
  const [clustering, setClustering] = useState(true)
  const [selected, setSelected] = useState<number | null>(null)
  const [details, setDetails] = useState<Customer | null>(null)
  const [area, setArea] = useState<AreaInfo | null>(null)
  const [fitRequest, setFitRequest] = useState(0)
  const [tileStatus, setTileStatus] = useState<'unknown' | 'ok' | 'error'>('unknown')
  const [osmDismissed, setOsmDismissed] = useState(osmNoticeDismissed)
  const [dialog, setDialog] = useState<'tiles' | 'boundary' | 'edit' | null>(null)
  const [message, setMessage] = useState<{ kind: 'success' | 'error' | 'warning'; text: string } | null>(null)
  const [reloadTick, setReloadTick] = useState(0)
  const [removing, setRemoving] = useState<BoundaryLayerInfo | null>(null)

  const loadMeta = useCallback(async () => {
    const [t, f, s, l] = await Promise.all([
      window.rtm.customerTypes.list(),
      window.rtm.customers.facets(),
      window.rtm.settings.get(),
      window.rtm.boundaries.list()
    ])
    if (t.ok) setTypes(t.data)
    if (f.ok) setFacets(f.data)
    if (s.ok) setSettings(s.data)
    if (l.ok) setLayers(l.data)
  }, [])

  useEffect(() => {
    void loadMeta()
  }, [loadMeta])

  const filter = useMemo(() => {
    const { coordinates: _ignored, ...rest } = toCustomerFilter(filters, search)
    return rest
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [search, filters.typeId, filters.classification, filters.status, filters.governorate, filters.district])
  const filterKey = JSON.stringify(filter)

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    window.rtm.map
      .points(filter)
      .then((res) => {
        if (cancelled) return
        if (!res.ok) return setError(res.error.message)
        setError(null)
        setResult(res.data)
        setSelected(null)
        setDetails(null)
        if (lastFitKey !== filterKey) {
          lastFitKey = filterKey
          setFitRequest((n) => n + 1)
        }
      })
      .catch((err: unknown) => !cancelled && setError(err instanceof Error ? err.message : String(err)))
      .finally(() => !cancelled && setLoading(false))
    return () => {
      cancelled = true
    }
  }, [filter, filterKey, reloadTick])

  const points = result?.points ?? null
  const keys = useMemo(() => (points ? categoryKeys(points, colorBy) : []), [points, colorBy])
  // Colours a person chose (saved in settings shortly after the last change, so dragging the picker is smooth).
  const [customColors, setCustomColors] = useState<Record<string, string>>({})
  useEffect(() => {
    if (settings) setCustomColors(settings.categoryColors)
  }, [settings])
  const saveColorsTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const saveColors = (next: Record<string, string>) => {
    setCustomColors(next)
    if (saveColorsTimer.current) clearTimeout(saveColorsTimer.current)
    saveColorsTimer.current = setTimeout(() => {
      void window.rtm.settings.update({ categoryColors: next }).then((res) => {
        if (!res.ok) setMessage({ kind: 'error', text: res.error.message })
      })
    }, 400)
  }
  const setCategoryColor = (key: string, color: string) => saveColors({ ...customColors, [colorKey(colorBy, key)]: color })
  const hasCustomColors = Object.keys(customColors).some((k) => k.startsWith(`${colorBy}:`))
  const resetColors = () => saveColors(Object.fromEntries(Object.entries(customColors).filter(([k]) => !k.startsWith(`${colorBy}:`))))
  const legend = useMemo(() => (points ? buildLegend(points, colorBy, types, customColors) : []), [points, colorBy, types, customColors])
  const colors = useMemo(() => {
    const byKey = new Map(legend.map((e) => [e.key, e.color]))
    return keys.map((k) => byKey.get(k) ?? NEUTRAL)
  }, [keys, legend])
  const indices = useMemo(() => visibleIndices(keys, hidden), [keys, hidden])
  const boundaries = useMemo(() => [...shownLayerIds].map((id) => layerData.get(id)).filter((b): b is MapBoundaryLayer => !!b), [shownLayerIds, layerData])

  // Selected customer details.
  useEffect(() => {
    if (selected === null || !points) return setDetails(null)
    let cancelled = false
    void window.rtm.customers.get(points.ids[selected]).then((res) => {
      if (cancelled) return
      if (res.ok) setDetails(res.data)
      else setMessage({ kind: 'error', text: res.error.message })
    })
    return () => {
      cancelled = true
    }
  }, [selected, points])

  // Re-count the selected area when the filter or legend changes.
  useEffect(() => {
    if (area && points) setArea((a) => (a ? { ...a, count: countPointsInFeature(points, indices, a.feature) } : a))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [points, indices])

  const sameLocation = useMemo(() => (selected !== null && points ? pointsAtSameLocation(points, selected) : []), [selected, points])

  function changeColorBy(next: ColorBy) {
    setColorBy(next)
    setHidden(new Set())
  }

  function toggleCategory(key: string) {
    setHidden((h) => {
      const next = new Set(h)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  }

  async function toggleLayer(layer: BoundaryLayerInfo, show: boolean) {
    if (show && !layerData.has(layer.id)) {
      const res = await window.rtm.boundaries.get(layer.id)
      if (!res.ok) return setMessage({ kind: 'error', text: res.error.message })
      setLayerData((m) => new Map(m).set(layer.id, { ...layer, geojson: res.data.geojson }))
    }
    setShownLayerIds((s) => {
      const next = new Set(s)
      if (show) next.add(layer.id)
      else next.delete(layer.id)
      return next
    })
    if (!show && area?.layerId === layer.id) setArea(null)
  }

  async function removeLayer(layer: BoundaryLayerInfo) {
    setRemoving(null)
    const res = await window.rtm.boundaries.remove(layer.id)
    if (!res.ok) return setMessage({ kind: 'error', text: res.error.message })
    await toggleLayer(layer, false)
    setLayers((ls) => ls.filter((l) => l.id !== layer.id))
    setMessage({ kind: 'success', text: `Removed boundary layer "${layer.name}". A backup was taken first.` })
  }

  async function onBoundaryImported(layer: BoundaryLayerInfo, warnings: string[]) {
    setDialog(null)
    setLayers((ls) => [...ls, layer].sort((a, b) => a.kind.localeCompare(b.kind) || a.name.localeCompare(b.name)))
    await toggleLayer(layer, true)
    setMessage({
      kind: warnings.length ? 'warning' : 'success',
      text: `Imported "${layer.name}" (${formatNumber(layer.featureCount)} areas).${warnings.length ? ' ' + warnings.join(' ') : ''}`
    })
  }

  function onFeatureClick(click: FeatureClick) {
    if (!points) return
    setArea({ ...click, count: countPointsInFeature(points, indices, click.feature) })
  }

  const tiles = settings
    ? { enabled: settings.basemapEnabled, url: settings.tileProvider.url, attribution: settings.tileProvider.attribution, maxZoom: settings.tileProvider.maxZoom }
    : { enabled: false, url: '', attribution: '', maxZoom: 19 }
  const showOsmNotice = !!settings && settings.basemapEnabled && isPublicOsmTiles(settings.tileProvider.url) && !osmDismissed
  const shown = indices.length

  return (
    <div className="page geo-page">
      <CustomerFilterBar types={types} facets={facets} showCoordinates={false}>
        <button type="button" className="button" onClick={() => setFitRequest((n) => n + 1)} disabled={shown === 0}>
          <Crosshair size={15} aria-hidden="true" /> Zoom to customers
        </button>
        <button type="button" className="button" onClick={() => setDialog('tiles')} disabled={!settings}>
          <Layers size={15} aria-hidden="true" /> Map background
        </button>
      </CustomerFilterBar>

      {showOsmNotice && (
        <div className="notice notice-warning" role="note">
          <AlertTriangle size={16} aria-hidden="true" />
          <span style={{ flex: 1 }}>{DEFAULT_TILE_PROVIDER.usageNotice}</span>
          <button type="button" className="button-link" onClick={() => setDialog('tiles')}>Change provider</button>
          <button type="button" className="button-link" onClick={() => { osmNoticeDismissed = true; setOsmDismissed(true) }}>Dismiss</button>
        </div>
      )}
      {settings?.basemapEnabled && tileStatus === 'error' && (
        <div className="notice notice-warning" role="status">
          <WifiOff size={16} aria-hidden="true" />
          <span style={{ flex: 1 }}>
            Background map tiles are not loading (no internet connection, blocked by a firewall, or the provider is unavailable).
            Customers and boundaries are still shown. You can turn the background off in Map background.
          </span>
        </div>
      )}
      {result?.truncated && (
        <div className="notice notice-warning" role="status">
          <AlertTriangle size={16} aria-hidden="true" />
          <span>Only the first {formatNumber(result.points.ids.length)} matching customers are shown. Use the filters to narrow the selection.</span>
        </div>
      )}
      {message && (
        <div className={`notice notice-${message.kind}`} role="status">
          <span style={{ flex: 1 }}>{message.text}</span>
          <button type="button" className="button-link" onClick={() => setMessage(null)}>Dismiss</button>
        </div>
      )}
      {error && <div className="alert alert-error" role="alert"><AlertTriangle size={18} aria-hidden="true" /><span>Could not load the map data: {error}</span></div>}

      <div className="geo-layout">
        <div className={`map-wrap${settings && !settings.basemapEnabled ? ' map-no-basemap' : ''}`} aria-busy={loading}>
          <MapView
            tiles={tiles}
            points={points}
            indices={indices}
            colors={colors}
            clustering={clustering}
            boundaries={boundaries}
            selectedIndex={selected}
            fitRequest={fitRequest}
            onPointClick={(i) => { setSelected(i); setArea(null) }}
            onFeatureClick={onFeatureClick}
            onTileStatus={setTileStatus}
          />
          {result && result.totalMatching === 0 && (
            <div className="map-overlay" role="status">
              <strong>No customers match these filters.</strong>
              <span>Change the filters, or <Link to="/import-export">import customers from Excel</Link>.</span>
            </div>
          )}
          {result && result.totalMatching > 0 && result.points.ids.length === 0 && (
            <div className="map-overlay" role="status">
              <strong>None of the matching customers have coordinates yet.</strong>
              <span>Add latitude and longitude in Customers or through an Excel import.</span>
            </div>
          )}
          {loading && <div className="map-loading">Loading customers…</div>}
        </div>

        <aside className="geo-side" aria-label="Map details">
          {details && selected !== null && (
            <section className="card side-card" aria-label="Selected customer">
              <div className="side-card-header">
                <h2 dir="auto">{details.name}</h2>
                <button type="button" className="icon-button" aria-label="Close customer details" onClick={() => setSelected(null)}><X size={16} /></button>
              </div>
              <dl className="details-list">
                <dt>Code</dt><dd>{details.customerCode}</dd>
                <dt>Type</dt><dd>{details.customerTypeName}</dd>
                <dt>Class</dt><dd>{details.classification ?? 'Not classified'}</dd>
                <dt>Status</dt><dd>{STATUS_LABELS[details.status]}</dd>
                <dt>Potential</dt><dd>{details.potentialScore ?? '—'}</dd>
                <dt>Area</dt><dd dir="auto">{[details.governorate, details.district].filter(Boolean).join(' · ') || '—'}</dd>
                <dt>Address</dt><dd dir="auto">{details.address ?? '—'}</dd>
                <dt>Phone</dt><dd>{details.phone ?? '—'}</dd>
                <dt>Territory</dt><dd>{details.territoryName ?? 'Not assigned'}</dd>
                <dt>Location</dt><dd>{details.latitude?.toFixed(6)}, {details.longitude?.toFixed(6)}</dd>
              </dl>
              {sameLocation.length > 1 && points && (
                <div className="same-location">
                  <p className="field-warning">{sameLocation.length} customers share exactly this location:</p>
                  <ul>
                    {sameLocation.slice(0, 20).map((j) => (
                      <li key={j}>
                        <button type="button" className="button-link" disabled={j === selected} onClick={() => setSelected(j)} dir="auto">
                          {points.codes[j]} · {points.names[j]}
                        </button>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
              <button type="button" className="button button-small" onClick={() => setDialog('edit')}><Pencil size={14} aria-hidden="true" /> Edit customer</button>
            </section>
          )}

          {area && (
            <section className="card side-card" aria-label="Selected area">
              <div className="side-card-header">
                <h2 dir="auto">{area.areaName}</h2>
                <button type="button" className="icon-button" aria-label="Close area details" onClick={() => setArea(null)}><X size={16} /></button>
              </div>
              <p className="muted">{area.layerName}</p>
              <p><strong>{formatNumber(area.count)}</strong> of the customers shown on the map are inside this area.</p>
            </section>
          )}

          <section className="card side-card" aria-label="Map summary">
            <h2>On the map</h2>
            <p className="big-number">{formatNumber(shown)}</p>
            <p className="muted">
              of {formatNumber(result?.totalMatching ?? 0)} matching customers
              {hidden.size > 0 && ` · ${formatNumber((points?.ids.length ?? 0) - shown)} hidden by the legend`}
            </p>
            {(result?.withoutCoordinates ?? 0) > 0 && (
              <p className="quality-row">
                <MapPinOff size={14} aria-hidden="true" />
                <span>{formatNumber(result!.withoutCoordinates)} without coordinates (not on the map).</span>
                <Link to="/customers" onClick={() => setCustomerFilters({ coordinates: 'without' })}>List them</Link>
              </p>
            )}
            {(result?.outOfBounds ?? 0) > 0 && (
              <p className="quality-row">
                <AlertTriangle size={14} aria-hidden="true" />
                <span>{formatNumber(result!.outOfBounds)} located outside Egypt — latitude and longitude may be swapped or mistyped.</span>
              </p>
            )}
          </section>

          <section className="card side-card" aria-label="Legend">
            <div className="side-card-header">
              <h2>Colour by</h2>
              <select className="select" aria-label="Colour customers by" value={colorBy} onChange={(e) => changeColorBy(e.target.value as ColorBy)}>
                {(Object.keys(COLOR_BY_LABELS) as ColorBy[]).map((k) => <option key={k} value={k}>{COLOR_BY_LABELS[k]}</option>)}
              </select>
            </div>
            <ul className="legend">
              {legend.filter((e) => e.count > 0 || hidden.has(e.key)).map((e) => (
                <li key={e.key} className="legend-item">
                  <input type="color" className={`legend-color${hidden.has(e.key) ? ' legend-off' : ''}`} value={e.color} aria-label={`Colour of ${e.label}`}
                    title="Change colour" onChange={(ev) => setCategoryColor(e.key, ev.target.value)} />
                  <label className={hidden.has(e.key) ? 'legend-off' : undefined}>
                    <input type="checkbox" checked={!hidden.has(e.key)} onChange={() => toggleCategory(e.key)} />
                    <span className="legend-label">{e.label}</span>
                    <span className="legend-count">{formatNumber(e.count)}</span>
                  </label>
                </li>
              ))}
              {legend.every((e) => e.count === 0) && <li className="empty">No customers on the map.</li>}
            </ul>
            <p className="muted small legend-hint">Click a colour dot to change it.{hasCustomColors && <> <button type="button" className="button-link" onClick={resetColors}>Reset colours</button></>}</p>
            <label className="checkbox-row">
              <input type="checkbox" checked={clustering} onChange={(e) => setClustering(e.target.checked)} />
              Group nearby customers (clusters)
            </label>
          </section>

          <section className="card side-card" aria-label="Boundary layers">
            <div className="side-card-header">
              <h2>Boundaries</h2>
              <button type="button" className="button button-small" onClick={() => setDialog('boundary')}><Upload size={14} aria-hidden="true" /> Import</button>
            </div>
            {layers.length === 0 ? (
              <p className="muted small">
                No boundary layers yet. The app does not include governorate or district boundaries; import a licensed GeoJSON file to show them.
              </p>
            ) : (
              <ul className="layer-list">
                {layers.map((l) => (
                  <li key={l.id}>
                    <label>
                      <input type="checkbox" checked={shownLayerIds.has(l.id)} onChange={(e) => void toggleLayer(l, e.target.checked)} />
                      <span>
                        {l.name} <span className="muted small">({formatNumber(l.featureCount)} areas)</span>
                        <span className="layer-source" title={l.sourceNote}>{l.sourceNote}</span>
                      </span>
                    </label>
                    <button type="button" className="icon-button" aria-label={`Remove boundary layer ${l.name}`} onClick={() => setRemoving(l)}><Trash2 size={14} /></button>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </aside>
      </div>

      {dialog === 'tiles' && settings && (
        <TileSettingsDialog settings={settings} onClose={() => setDialog(null)}
          onSaved={(s) => { setSettings(s); setTileStatus('unknown'); setDialog(null) }} />
      )}
      {removing && (
        <Modal title="Remove boundary layer" onClose={() => setRemoving(null)} width={480}
          footer={<>
            <button type="button" className="button" onClick={() => setRemoving(null)}>Cancel</button>
            <button type="button" className="button button-danger" onClick={() => void removeLayer(removing)}>Remove layer</button>
          </>}>
          <p>Remove the boundary layer <strong>{removing.name}</strong> ({formatNumber(removing.featureCount)} areas)?</p>
          <p className="muted">A backup of the database is taken first. Customers are not affected. You can import the file again later.</p>
        </Modal>
      )}
      {dialog === 'boundary' && (
        <BoundaryImportDialog onClose={() => setDialog(null)} onImported={(r) => void onBoundaryImported(r.layer, r.warnings)} />
      )}
      {dialog === 'edit' && details && (
        <CustomerFormDialog customer={details} types={types} facets={facets} onClose={() => setDialog(null)}
          onSaved={(c) => {
            setDialog(null)
            setMessage({ kind: 'success', text: `Saved customer ${c.customerCode} – ${c.name}` })
            setReloadTick((t) => t + 1)
            void loadMeta()
          }} />
      )}
    </div>
  )
}
