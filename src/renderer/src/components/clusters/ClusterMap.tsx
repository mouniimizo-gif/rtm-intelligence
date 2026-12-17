import { useEffect, useRef } from 'react'
import L from 'leaflet'
import 'leaflet/dist/leaflet.css'
import type { Feature, MultiPolygon, Polygon } from 'geojson'
import { DEFAULT_MAP_CENTER } from '@shared/constants'
import type { ClusterCustomer, OutletCluster, Territory } from '@shared/types'
import { attributionHtml } from '../../lib/mapText'
import { convexHull, customersInBox } from '../../lib/clusterLogic'
import type { MapTiles } from '../map/MapView'

export interface ClusterMapProps {
  tiles: MapTiles
  territory: Territory | null
  customers: ClusterCustomer[]
  clusters: OutletCluster[]
  selected: Set<number>
  /** The cluster opened in the side panel (drawn stronger). */
  activeClusterId: number | null
  /** When true, dragging on the map draws a box that selects the outlets inside it. */
  boxSelect: boolean
  /** Increment to zoom to the territory (or to `fitIds` when given). */
  fitSeq: number
  fitIds: number[] | null
  onToggle: (customerId: number) => void
  onBoxSelect: (customerIds: number[]) => void
  onTileStatus: (status: 'ok' | 'error') => void
}

const NO_BASEMAP_MAX_ZOOM = 19
const UNCLUSTERED_FILL = '#ffffff'
const UNCLUSTERED_BORDER = '#5b6473'
const LEFT_BORDER = '#c62828'

function esc(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!)
}

/** Clusters map: territory outline, a faint outline around each cluster, outlets coloured by cluster, selection ring. */
export function ClusterMap(props: ClusterMapProps) {
  const containerRef = useRef<HTMLDivElement>(null)
  const mapRef = useRef<L.Map | null>(null)
  const tileLayerRef = useRef<L.TileLayer | null>(null)
  const territoryRef = useRef<L.GeoJSON | null>(null)
  const hullsRef = useRef<L.LayerGroup | null>(null)
  const pointsRef = useRef<L.LayerGroup | null>(null)
  const propsRef = useRef(props)
  propsRef.current = props

  useEffect(() => {
    const el = containerRef.current
    if (!el) return
    const nativeFocus = el.focus.bind(el)
    el.focus = (options?: FocusOptions) => nativeFocus({ ...options, preventScroll: true })
    const map = L.map(el, { zoomControl: true, minZoom: 3, maxZoom: NO_BASEMAP_MAX_ZOOM, zoomSnap: 0.5, preferCanvas: true, boxZoom: false })
    map.attributionControl.setPrefix('Leaflet')
    L.control.scale({ imperial: false, position: 'bottomleft' }).addTo(map)
    map.setView([DEFAULT_MAP_CENTER.lat, DEFAULT_MAP_CENTER.lng], 6)
    hullsRef.current = L.layerGroup().addTo(map)
    pointsRef.current = L.layerGroup().addTo(map)
    mapRef.current = map

    // Box selection (only while boxSelect is on). Plain DOM listeners in the capture phase, so the
    // drag works the same whether it starts on an outlet, a label or empty map.
    let start: L.LatLng | null = null
    let rect: L.Rectangle | null = null
    const onDown = (e: MouseEvent) => {
      if (!propsRef.current.boxSelect || e.button !== 0) return
      if ((e.target as HTMLElement).closest('.leaflet-control, .map-overlay-tools')) return
      e.preventDefault()
      e.stopPropagation()
      start = map.mouseEventToLatLng(e)
      rect = L.rectangle(L.latLngBounds(start, start), { color: '#1757ac', weight: 1.5, dashArray: '4 4', fillOpacity: 0.08, interactive: false }).addTo(map)
    }
    const onMove = (e: MouseEvent) => {
      if (start && rect) rect.setBounds(L.latLngBounds(start, map.mouseEventToLatLng(e)))
    }
    const onUp = (e: MouseEvent) => {
      if (!start || !rect) return
      const b = L.latLngBounds(start, map.mouseEventToLatLng(e))
      rect.remove()
      rect = null
      start = null
      e.stopPropagation()
      const ids = customersInBox(propsRef.current.customers, b.getSouth(), b.getWest(), b.getNorth(), b.getEast())
      if (ids.length > 0) propsRef.current.onBoxSelect(ids)
    }
    // The browser must not start a native drag (it would swallow the mouse moves).
    const onDragStart = (e: DragEvent) => {
      if (propsRef.current.boxSelect) e.preventDefault()
    }
    el.addEventListener('dragstart', onDragStart, true)
    el.addEventListener('mousedown', onDown, true)
    window.addEventListener('mousemove', onMove, true)
    window.addEventListener('mouseup', onUp, true)

    const resize = new ResizeObserver(() => map.invalidateSize())
    resize.observe(el)
    return () => {
      el.removeEventListener('dragstart', onDragStart, true)
      el.removeEventListener('mousedown', onDown, true)
      window.removeEventListener('mousemove', onMove, true)
      window.removeEventListener('mouseup', onUp, true)
      resize.disconnect()
      map.remove()
      mapRef.current = null
      tileLayerRef.current = null
      territoryRef.current = null
    }
  }, [])

  // While box selection is on, dragging draws the box instead of moving the map.
  useEffect(() => {
    const map = mapRef.current
    if (!map) return
    if (props.boxSelect) map.dragging.disable()
    else map.dragging.enable()
    containerRef.current?.classList.toggle('box-select', props.boxSelect)
  }, [props.boxSelect])

  // ---- background tiles ----
  const { enabled, url, attribution, maxZoom } = props.tiles
  useEffect(() => {
    const map = mapRef.current
    if (!map) return
    tileLayerRef.current?.remove()
    tileLayerRef.current = null
    const zoomLimit = enabled ? maxZoom : NO_BASEMAP_MAX_ZOOM
    map.setMaxZoom(zoomLimit)
    if (map.getZoom() > zoomLimit) map.setZoom(zoomLimit)
    if (!enabled) return
    const layer = L.tileLayer(url, { attribution: attributionHtml(attribution), maxZoom, crossOrigin: false })
    let loaded = false
    let errors = 0
    layer.on('tileload', () => {
      if (!loaded) propsRef.current.onTileStatus('ok')
      loaded = true
    })
    layer.on('tileerror', () => {
      errors++
      if (!loaded && errors === 3) propsRef.current.onTileStatus('error')
    })
    layer.addTo(map)
    layer.bringToBack()
    tileLayerRef.current = layer
  }, [enabled, url, attribution, maxZoom])

  // ---- territory outline ----
  useEffect(() => {
    const map = mapRef.current
    if (!map) return
    territoryRef.current?.remove()
    territoryRef.current = null
    const t = props.territory
    if (!t?.geometry) return
    const feature: Feature<Polygon | MultiPolygon> = { type: 'Feature', properties: {}, geometry: t.geometry }
    territoryRef.current = L.geoJSON(feature, {
      style: () => ({ color: t.color, weight: 2, opacity: 0.9, fillColor: t.color, fillOpacity: 0.04 }),
      interactive: false
    }).addTo(map)
    territoryRef.current.bringToBack()
  }, [props.territory])

  // ---- cluster outlines and labels ----
  useEffect(() => {
    const group = hullsRef.current
    if (!group) return
    group.clearLayers()
    const byCluster = new Map<number, ClusterCustomer[]>()
    for (const c of props.customers) {
      if (c.clusterId === null) continue
      const list = byCluster.get(c.clusterId)
      if (list) list.push(c)
      else byCluster.set(c.clusterId, [c])
    }
    for (const k of props.clusters) {
      const members = byCluster.get(k.id) ?? []
      if (members.length === 0) continue
      const active = k.id === props.activeClusterId
      const hull = convexHull(members)
      if (hull.length >= 3) {
        L.polygon(hull.map((p) => [p.lat, p.lng] as L.LatLngTuple), {
          color: k.color, weight: active ? 3 : 1.5, opacity: active ? 1 : 0.8, fillColor: k.color, fillOpacity: active ? 0.22 : 0.1, interactive: false
        }).addTo(group)
      } else if (hull.length === 2) {
        L.polyline(hull.map((p) => [p.lat, p.lng] as L.LatLngTuple), { color: k.color, weight: active ? 3 : 1.5, interactive: false }).addTo(group)
      }
      const mid = { lat: members.reduce((s, p) => s + p.lat, 0) / members.length, lng: members.reduce((s, p) => s + p.lng, 0) / members.length }
      L.marker([mid.lat, mid.lng], {
        icon: L.divIcon({ className: `cluster-label${active ? ' active' : ''}`, html: `<span style="border-color:${k.color}">${esc(k.code)}</span>`, iconSize: [40, 18] }),
        interactive: false,
        keyboard: false
      }).addTo(group)
    }
  }, [props.customers, props.clusters, props.activeClusterId])

  // ---- outlets ----
  useEffect(() => {
    const group = pointsRef.current
    if (!group) return
    group.clearLayers()
    const colorOf = new Map(props.clusters.map((k) => [k.id, k.color]))
    const codeOf = new Map(props.clusters.map((k) => [k.id, k.code]))
    for (const c of props.customers) {
      const selected = props.selected.has(c.id)
      const fill = c.clusterId !== null ? colorOf.get(c.clusterId) ?? UNCLUSTERED_FILL : UNCLUSTERED_FILL
      const border = !c.inScope ? LEFT_BORDER : c.clusterId === null ? UNCLUSTERED_BORDER : '#ffffff'
      const marker = L.circleMarker([c.lat, c.lng], {
        radius: selected ? 8 : 6,
        color: selected ? '#0f1b2d' : border,
        weight: selected ? 3 : c.clusterId === null || !c.inScope ? 2 : 1.5,
        fillColor: fill,
        fillOpacity: 0.95,
        bubblingMouseEvents: false
      })
      const where = c.clusterId !== null ? `cluster ${codeOf.get(c.clusterId) ?? ''}` : 'not in a cluster'
      marker.bindTooltip(`${esc(c.code)} – ${esc(c.name)}<br>${esc(where)}${c.inScope ? '' : '<br>No longer in this territory'}`, { direction: 'top', offset: [0, -6] })
      marker.on('click', () => propsRef.current.onToggle(c.id))
      marker.addTo(group)
    }
  }, [props.customers, props.clusters, props.selected])

  // ---- zoom ----
  useEffect(() => {
    const map = mapRef.current
    if (!map) return
    const { customers, fitIds, territory } = propsRef.current
    let bounds: L.LatLngBounds | null = null
    const extend = (lat: number, lng: number) => {
      if (bounds) bounds.extend([lat, lng])
      else bounds = L.latLngBounds([lat, lng], [lat, lng])
    }
    if (fitIds && fitIds.length > 0) {
      const ids = new Set(fitIds)
      for (const c of customers) if (ids.has(c.id)) extend(c.lat, c.lng)
    } else if (territoryRef.current && territory?.geometry) {
      bounds = territoryRef.current.getBounds()
    } else {
      for (const c of customers) extend(c.lat, c.lng)
    }
    if (bounds) map.fitBounds(bounds, { padding: [40, 40], maxZoom: 17 })
  }, [props.fitSeq])

  return <div ref={containerRef} className="map-canvas cluster-map" aria-label="Clusters map" role="region" />
}
