import { useEffect, useRef } from 'react'
import L from 'leaflet'
import 'leaflet/dist/leaflet.css'
import type { Feature, MultiPolygon, Polygon } from 'geojson'
import { DEFAULT_MAP_CENTER } from '@shared/constants'
import type { BoundaryFeatureCollection, BoundaryKind, MapPoints } from '@shared/types'
import { buildClusterIndex, type PointIndex } from '../../lib/mapIndex'
import { attributionHtml } from '../../lib/mapText'

export interface MapTiles {
  enabled: boolean
  url: string
  attribution: string
  maxZoom: number
}

export interface MapBoundaryLayer {
  id: number
  name: string
  kind: BoundaryKind
  nameProperty: string | null
  sourceNote: string
  geojson: BoundaryFeatureCollection
}

export interface FeatureClick {
  layerId: number
  layerName: string
  areaName: string
  feature: Feature<Polygon | MultiPolygon>
}

export interface MapViewProps {
  tiles: MapTiles
  points: MapPoints | null
  /** Indices (into points) currently shown, after legend toggles. */
  indices: number[]
  /** Fill colour per point index. */
  colors: string[]
  clustering: boolean
  boundaries: MapBoundaryLayer[]
  selectedIndex: number | null
  /** Increment to zoom the map to the shown points. */
  fitRequest: number
  onPointClick: (index: number) => void
  onFeatureClick: (click: FeatureClick) => void
  onTileStatus: (status: 'ok' | 'error') => void
}

/** Last map position, kept while the app runs so returning to the map does not reset it. */
let savedView: { center: L.LatLngExpression; zoom: number } | null = null
const NO_BASEMAP_MAX_ZOOM = 19
const BOUNDARY_STYLE: Record<BoundaryKind, L.PathOptions> = {
  governorate: { color: '#0e3d7e', weight: 2, opacity: 0.85, fillColor: '#257de0', fillOpacity: 0.03 },
  district: { color: '#2370cd', weight: 1, opacity: 0.75, dashArray: '4 3', fillColor: '#257de0', fillOpacity: 0.03 },
  other: { color: '#6a4ce2', weight: 1.5, opacity: 0.8, fillColor: '#6a4ce2', fillOpacity: 0.03 }
}

export function areaName(feature: Feature, nameProperty: string | null, index: number): string {
  const v = nameProperty ? feature.properties?.[nameProperty] : undefined
  return v === undefined || v === null || String(v).trim() === '' ? `Area ${index + 1}` : String(v)
}

function clusterIcon(count: number): L.DivIcon {
  const size = count < 100 ? 34 : count < 1000 ? 42 : 52
  const label = count >= 10000 ? `${Math.round(count / 1000)}k` : String(count)
  return L.divIcon({
    html: `<div class="map-cluster-inner">${label}</div>`,
    className: 'map-cluster',
    iconSize: [size, size]
  })
}

/**
 * The Leaflet map. Points are drawn on a canvas (not one DOM element per outlet) and, when
 * clustering is on, grouped with supercluster, so 10,000+ outlets stay responsive. Only what is
 * inside the visible area is drawn after every pan or zoom.
 */
export function MapView(props: MapViewProps) {
  const containerRef = useRef<HTMLDivElement>(null)
  const mapRef = useRef<L.Map | null>(null)
  const rendererRef = useRef<L.Canvas | null>(null)
  const pointLayerRef = useRef<L.LayerGroup | null>(null)
  const tileLayerRef = useRef<L.TileLayer | null>(null)
  const boundaryLayersRef = useRef(new Map<number, L.GeoJSON>())
  const tooltipRef = useRef<L.Tooltip | null>(null)
  const indexRef = useRef<PointIndex | null>(null)
  /** Point indices drawn after the last pan/zoom (for click hit-testing). */
  const drawnRef = useRef<number[]>([])
  /** Area under the last click, resolved in the map click handler below. */
  const pendingAreaRef = useRef<FeatureClick | null>(null)
  const propsRef = useRef(props)
  propsRef.current = props

  // ---- create the map once ----
  useEffect(() => {
    const el = containerRef.current
    if (!el) return
    // Leaflet focuses the map on mouse-down (for keyboard panning). Without preventScroll the
    // page scrolls the map fully into view between mouse-down and mouse-up on small windows,
    // so the click lands on a different spot than the one pressed.
    const nativeFocus = el.focus.bind(el)
    el.focus = (options?: FocusOptions) => nativeFocus({ ...options, preventScroll: true })
    const map = L.map(el, {
      zoomControl: true,
      attributionControl: true,
      minZoom: 3,
      maxZoom: NO_BASEMAP_MAX_ZOOM,
      zoomSnap: 0.5
    })
    map.attributionControl.setPrefix('Leaflet')
    L.control.scale({ imperial: false, position: 'bottomleft' }).addTo(map)
    if (savedView) map.setView(savedView.center, savedView.zoom)
    else map.setView([DEFAULT_MAP_CENTER.lat, DEFAULT_MAP_CENTER.lng], 6)
    rendererRef.current = L.canvas({ padding: 0.3 })
    pointLayerRef.current = L.layerGroup().addTo(map)
    tooltipRef.current = L.tooltip({ direction: 'top', offset: [0, -6], opacity: 0.95 })
    // One click handler decides what was clicked: a customer point near the cursor always
    // wins over the area underneath it, independent of canvas drawing order.
    map.on('click', (e: L.LeafletMouseEvent) => {
      const area = pendingAreaRef.current
      pendingAreaRef.current = null
      const { points } = propsRef.current
      let best = -1
      let bestDist = 9 // px: marker radius + border + tolerance
      if (points) {
        for (const i of drawnRef.current) {
          const d = map.latLngToContainerPoint([points.lat[i], points.lng[i]]).distanceTo(e.containerPoint)
          if (d <= bestDist) {
            bestDist = d
            best = i
          }
        }
      }
      if (best >= 0) propsRef.current.onPointClick(best)
      else if (area) propsRef.current.onFeatureClick(area)
    })
    map.on('moveend', () => {
      savedView = { center: map.getCenter(), zoom: map.getZoom() }
      draw()
    })
    mapRef.current = map
    const resize = new ResizeObserver(() => map.invalidateSize())
    resize.observe(el)
    return () => {
      resize.disconnect()
      map.remove()
      mapRef.current = null
      boundaryLayersRef.current.clear()
      tileLayerRef.current = null
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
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

  // ---- boundary layers ----
  useEffect(() => {
    const map = mapRef.current
    if (!map) return
    const current = boundaryLayersRef.current
    const wanted = new Map(props.boundaries.map((b) => [b.id, b]))
    for (const [id, layer] of current) {
      if (!wanted.has(id)) {
        layer.remove()
        current.delete(id)
      }
    }
    for (const b of props.boundaries) {
      if (current.has(b.id)) continue
      let n = 0
      // GeoJSONOptions are passed on to each polygon, so the shared canvas renderer applies
      // (the Leaflet types do not list it). One canvas keeps points clickable above areas.
      const layer = L.geoJSON(b.geojson, {
        ...({ renderer: rendererRef.current ?? undefined } as L.GeoJSONOptions),
        style: () => BOUNDARY_STYLE[b.kind],
        attribution: attributionHtml(`Boundaries (${b.name}): ${b.sourceNote.slice(0, 120)}`),
        onEachFeature: (feature, featureLayer) => {
          const name = areaName(feature, b.nameProperty, n++)
          featureLayer.on('click', () => {
            pendingAreaRef.current = { layerId: b.id, layerName: b.name, areaName: name, feature: feature as Feature<Polygon | MultiPolygon> }
          })
          featureLayer.on('mouseover', () => (featureLayer as L.Path).setStyle({ weight: (BOUNDARY_STYLE[b.kind].weight ?? 1) + 1.5, fillOpacity: 0.1 }))
          featureLayer.on('mouseout', () => (featureLayer as L.Path).setStyle(BOUNDARY_STYLE[b.kind]))
        }
      })
      layer.addTo(map)
      current.set(b.id, layer)
    }
    draw() // points are redrawn so they stay above the boundaries
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.boundaries])

  // ---- points ----
  useEffect(() => {
    indexRef.current = props.points && props.clustering ? buildClusterIndex(props.points, props.indices) : null
    draw()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.points, props.indices, props.clustering])

  useEffect(() => {
    draw()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.colors, props.selectedIndex])

  // ---- zoom to points ----
  useEffect(() => {
    const map = mapRef.current
    const { points, indices } = propsRef.current
    if (!map || props.fitRequest === 0 || !points || indices.length === 0) return
    let minLat = Infinity, maxLat = -Infinity, minLng = Infinity, maxLng = -Infinity
    for (const i of indices) {
      minLat = Math.min(minLat, points.lat[i])
      maxLat = Math.max(maxLat, points.lat[i])
      minLng = Math.min(minLng, points.lng[i])
      maxLng = Math.max(maxLng, points.lng[i])
    }
    // Re-read the container size first: the layout above the map (notices, filter bar) may have
    // changed since the last resize notification, which is delayed while a window is not painted.
    map.invalidateSize({ pan: false })
    map.fitBounds([[minLat, minLng], [maxLat, maxLng]], { padding: [40, 40], maxZoom: 16, animate: false })
  }, [props.fitRequest])

  function draw(): void {
    const map = mapRef.current
    const group = pointLayerRef.current
    const renderer = rendererRef.current
    if (!map || !group || !renderer) return
    group.clearLayers()
    drawnRef.current = []
    const { points, indices, colors, selectedIndex } = propsRef.current
    if (!points) return
    const bounds = map.getBounds().pad(0.25)
    const south = bounds.getSouth(), north = bounds.getNorth(), west = bounds.getWest(), east = bounds.getEast()

    const addPoint = (i: number) => {
      const marker = L.circleMarker([points.lat[i], points.lng[i]], {
        renderer,
        radius: 5,
        color: '#ffffff',
        weight: 1.5,
        fillColor: colors[i],
        fillOpacity: 0.95
      })
      marker.on('mouseover', () => {
        const label = document.createElement('span')
        label.dir = 'auto'
        label.textContent = `${points.codes[i]} · ${points.names[i]}`
        tooltipRef.current?.setLatLng([points.lat[i], points.lng[i]]).setContent(label).openOn(map)
      })
      marker.on('mouseout', () => tooltipRef.current?.close())
      group.addLayer(marker)
      drawnRef.current.push(i)
    }

    const index = indexRef.current
    if (index) {
      const zoom = Math.floor(map.getZoom())
      for (const c of index.getClusters([west, south, east, north], zoom)) {
        const [lng, lat] = c.geometry.coordinates
        const props = c.properties as { cluster?: boolean; cluster_id?: number; point_count?: number; i?: number }
        if (props.cluster && props.cluster_id !== undefined) {
          const clusterId = props.cluster_id
          const marker = L.marker([lat, lng], { icon: clusterIcon(props.point_count ?? 0), keyboard: true, title: `${props.point_count} customers — click to zoom in` })
          marker.on('click', () => map.setView([lat, lng], Math.min(index.getClusterExpansionZoom(clusterId), map.getMaxZoom())))
          group.addLayer(marker)
        } else if (props.i !== undefined && props.i !== selectedIndex) {
          addPoint(props.i)
        }
      }
    } else {
      for (const i of indices) {
        if (i === selectedIndex) continue
        const lat = points.lat[i], lng = points.lng[i]
        if (lat >= south && lat <= north && lng >= west && lng <= east) addPoint(i)
      }
    }

    // For automated tests and support: where the map put a handful of points (container pixels).
    const container = containerRef.current
    if (container) {
      container.dataset.points = drawnRef.current.length <= 5
        ? JSON.stringify(drawnRef.current.map((i) => {
          const p = map.latLngToContainerPoint([points.lat[i], points.lng[i]])
          return { code: points.codes[i], x: Math.round(p.x), y: Math.round(p.y) }
        }))
        : ''
    }

    if (selectedIndex !== null && selectedIndex < points.ids.length) {
      drawnRef.current.push(selectedIndex)
      group.addLayer(
        L.circleMarker([points.lat[selectedIndex], points.lng[selectedIndex]], {
          renderer,
          radius: 8,
          color: '#191919',
          weight: 2.5,
          fillColor: colors[selectedIndex],
          fillOpacity: 1,
          interactive: false
        })
      )
    }
  }

  return <div ref={containerRef} className="map-canvas" role="region" aria-label="Customer map" />
}
