import { useEffect, useRef } from 'react'
import L from 'leaflet'
import 'leaflet/dist/leaflet.css'
import type { Feature, MultiPolygon, Polygon } from 'geojson'
import { DEFAULT_MAP_CENTER } from '@shared/constants'
import type { RouteCustomer, Territory } from '@shared/types'
import { attributionHtml } from '../../lib/mapText'
import type { MapTiles } from '../map/MapView'

export interface RouteMapStop {
  customer: RouteCustomer
  sequence: number
}

export interface RouteMapProps {
  tiles: MapTiles
  territory: Territory | null
  /** All customers of the plan (drawn faintly). */
  customers: RouteCustomer[]
  /** The selected day's stops, in visit order. */
  stops: RouteMapStop[]
  start: { lat: number; lng: number; label: string } | null
  returnToStart: boolean
  selectedCustomerId: number | null
  /** Increment to zoom to the territory / the day. */
  fitSeq: number
  onStopClick: (customerId: number) => void
  onTileStatus: (status: 'ok' | 'error') => void
}

const NO_BASEMAP_MAX_ZOOM = 19
const ROUTE_COLOR = '#1757ac'

/** Escapes text for Leaflet tooltips (they insert HTML). */
function esc(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!)
}

/** Journey plan map: territory outline, the plan's customers, and the selected day's route with numbered stops. */
export function RouteMap(props: RouteMapProps) {
  const containerRef = useRef<HTMLDivElement>(null)
  const mapRef = useRef<L.Map | null>(null)
  const tileLayerRef = useRef<L.TileLayer | null>(null)
  const territoryRef = useRef<L.GeoJSON | null>(null)
  const customersRef = useRef<L.LayerGroup | null>(null)
  const routeRef = useRef<L.LayerGroup | null>(null)
  const propsRef = useRef(props)
  propsRef.current = props

  useEffect(() => {
    const el = containerRef.current
    if (!el) return
    const nativeFocus = el.focus.bind(el)
    el.focus = (options?: FocusOptions) => nativeFocus({ ...options, preventScroll: true })
    const map = L.map(el, { zoomControl: true, minZoom: 3, maxZoom: NO_BASEMAP_MAX_ZOOM, zoomSnap: 0.5, preferCanvas: true })
    map.attributionControl.setPrefix('Leaflet')
    L.control.scale({ imperial: false, position: 'bottomleft' }).addTo(map)
    map.setView([DEFAULT_MAP_CENTER.lat, DEFAULT_MAP_CENTER.lng], 6)
    customersRef.current = L.layerGroup().addTo(map)
    routeRef.current = L.layerGroup().addTo(map)
    mapRef.current = map
    const resize = new ResizeObserver(() => map.invalidateSize())
    resize.observe(el)
    return () => {
      resize.disconnect()
      map.remove()
      mapRef.current = null
      tileLayerRef.current = null
      territoryRef.current = null
    }
  }, [])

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
      style: () => ({ color: t.color, weight: 2, opacity: 0.9, fillColor: t.color, fillOpacity: 0.06 }),
      interactive: false
    }).addTo(map)
  }, [props.territory])

  // ---- all customers of the plan (faint) ----
  useEffect(() => {
    const group = customersRef.current
    if (!group) return
    group.clearLayers()
    for (const c of props.customers) {
      L.circleMarker([c.lat, c.lng], { radius: 3, color: '#ffffff', weight: 1, fillColor: '#8a94a3', fillOpacity: 0.8, interactive: false }).addTo(group)
    }
  }, [props.customers])

  // ---- the selected day's route ----
  useEffect(() => {
    const group = routeRef.current
    if (!group) return
    group.clearLayers()
    const { stops, start, returnToStart, selectedCustomerId } = props
    const line: L.LatLngExpression[] = []
    if (start) line.push([start.lat, start.lng])
    for (const s of stops) line.push([s.customer.lat, s.customer.lng])
    if (start && returnToStart && stops.length > 0) line.push([start.lat, start.lng])
    if (line.length > 1) {
      L.polyline(line, { color: ROUTE_COLOR, weight: 2.5, opacity: 0.85, dashArray: '6 5', interactive: false }).addTo(group)
    }
    if (start) {
      L.marker([start.lat, start.lng], {
        icon: L.divIcon({ className: 'route-start', html: '<span>S</span>', iconSize: [24, 24] }),
        keyboard: false
      })
        .bindTooltip(esc(start.label || 'Start point'))
        .addTo(group)
    }
    for (const s of stops) {
      const selected = s.customer.id === selectedCustomerId
      const marker = L.marker([s.customer.lat, s.customer.lng], {
        icon: L.divIcon({ className: `route-stop${selected ? ' selected' : ''}`, html: `<span>${s.sequence}</span>`, iconSize: [24, 24] }),
        title: `${s.sequence}. ${s.customer.code} ${s.customer.name}`,
        zIndexOffset: selected ? 1000 : 0
      })
      marker.bindTooltip(`${s.sequence}. ${esc(s.customer.code)} – ${esc(s.customer.name)}`, { direction: 'top', offset: [0, -10] })
      marker.on('click', () => propsRef.current.onStopClick(s.customer.id))
      marker.addTo(group)
    }
  }, [props.stops, props.start, props.returnToStart, props.selectedCustomerId])

  // ---- zoom ----
  useEffect(() => {
    const map = mapRef.current
    if (!map) return
    const { stops, territory, customers, start } = propsRef.current
    let bounds: L.LatLngBounds | null = null
    const extend = (lat: number, lng: number) => {
      if (bounds) bounds.extend([lat, lng])
      else bounds = L.latLngBounds([lat, lng], [lat, lng])
    }
    if (stops.length > 0) {
      for (const s of stops) extend(s.customer.lat, s.customer.lng)
      if (start) extend(start.lat, start.lng)
    } else if (territoryRef.current && territory?.geometry) {
      bounds = territoryRef.current.getBounds()
    } else {
      for (const c of customers) extend(c.lat, c.lng)
    }
    if (bounds) map.fitBounds(bounds, { padding: [30, 30], maxZoom: 18 })
  }, [props.fitSeq])

  return <div ref={containerRef} className="map-canvas route-map" aria-label="Journey plan map" role="region" />
}
