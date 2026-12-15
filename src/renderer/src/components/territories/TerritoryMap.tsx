import { useEffect, useRef } from 'react'
import L from '../../lib/leafletGeoman'
import 'leaflet/dist/leaflet.css'
import type { Feature, MultiPolygon, Polygon } from 'geojson'
import { DEFAULT_MAP_CENTER } from '@shared/constants'
import type { Territory, TerritoryGeometry } from '@shared/types'
import { attributionHtml } from '../../lib/mapText'
import type { MapBoundaryLayer, MapTiles } from '../map/MapView'

export type TerritoryMapMode = 'view' | 'draw' | 'edit' | 'pick'

/** Customers to draw, by index. */
export interface TerritoryMapPoints {
  lat: number[]
  lng: number[]
  colors: string[]
  codes: string[]
  names: string[]
}

export interface TerritoryMapProps {
  tiles: MapTiles
  territories: Territory[]
  selectedTerritoryId: number | null
  points: TerritoryMapPoints | null
  selectedPoint: number | null
  /** Reference boundary layer (districts, governorates) shown under the territories. */
  boundary: MapBoundaryLayer | null
  /** Feature indexes of the boundary layer picked to build a territory from. */
  pickedAreas: ReadonlySet<number>
  mode: TerritoryMapMode
  /** Territory whose shape is edited in 'edit' mode. */
  editTerritoryId: number | null
  /** Increment to finish the shape being drawn. */
  finishRequest: number
  /** Zoom to these bounds [[south, west], [north, east]] whenever `seq` changes. */
  fit: { seq: number; bounds: [[number, number], [number, number]] } | null
  onTerritoryClick: (id: number) => void
  onPointClick: (index: number) => void
  onAreaClick: (featureIndex: number) => void
  onShapeDrawn: (geometry: TerritoryGeometry) => void
  onShapeChange: (geometry: TerritoryGeometry) => void
  onTileStatus: (status: 'ok' | 'error') => void
}

let savedView: { center: L.LatLngExpression; zoom: number } | null = null
const NO_BASEMAP_MAX_ZOOM = 19
const POINT_RADIUS = 4
const AREA_STYLE: L.PathOptions = { color: '#6b7280', weight: 1, opacity: 0.7, dashArray: '3 3', fillColor: '#6b7280', fillOpacity: 0.02 }
const PICKED_STYLE: L.PathOptions = { color: '#191919', weight: 2.5, opacity: 1, dashArray: undefined, fillColor: '#257de0', fillOpacity: 0.3 }
const DRAW_OPTIONS = {
  allowSelfIntersection: false,
  snappable: true,
  snapDistance: 15,
  templineStyle: { color: '#191919' },
  hintlineStyle: { color: '#191919', dashArray: [5, 5] },
  pathOptions: { color: '#191919', weight: 2, fillOpacity: 0.1 }
}

function territoryStyle(t: Territory, selected: boolean): L.PathOptions {
  return { color: t.color, weight: selected ? 3.5 : 2, opacity: 0.95, fillColor: t.color, fillOpacity: selected ? 0.25 : 0.12 }
}

/**
 * Customer points drawn straight onto one canvas (no Leaflet object per outlet), so 10,000+
 * coloured points stay fast. The canvas does not take clicks: the map's click handler finds
 * the nearest drawn point instead.
 */
class PointCanvas extends L.Layer {
  private canvas: HTMLCanvasElement | null = null
  drawn: number[] = []
  constructor(private readonly read: () => { points: TerritoryMapPoints | null; selected: number | null }) {
    super()
  }

  onAdd(map: L.Map): this {
    const pane = map.getPane('rtmPoints') ?? map.createPane('rtmPoints')
    pane.style.zIndex = '450'
    pane.style.pointerEvents = 'none'
    this.canvas = L.DomUtil.create('canvas', 'rtm-point-canvas', pane)
    map.on('moveend zoomend resize viewreset', this.redraw, this)
    map.on('zoomstart', this.hide, this)
    this.redraw()
    return this
  }

  onRemove(map: L.Map): this {
    map.off('moveend zoomend resize viewreset', this.redraw, this)
    map.off('zoomstart', this.hide, this)
    this.canvas?.remove()
    this.canvas = null
    return this
  }

  private hide(): void {
    if (this.canvas) this.canvas.style.visibility = 'hidden'
  }

  redraw(): void {
    const map = this._map
    const canvas = this.canvas
    if (!map || !canvas) return
    const size = map.getSize()
    const ratio = window.devicePixelRatio || 1
    canvas.width = size.x * ratio
    canvas.height = size.y * ratio
    canvas.style.width = `${size.x}px`
    canvas.style.height = `${size.y}px`
    canvas.style.visibility = 'visible'
    L.DomUtil.setPosition(canvas, map.containerPointToLayerPoint([0, 0]))
    this.drawn = []
    const ctx = canvas.getContext('2d')
    if (!ctx) return
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0)
    ctx.clearRect(0, 0, size.x, size.y)
    const { points, selected } = this.read()
    if (!points) return
    const bounds = map.getBounds().pad(0.05)
    const s = bounds.getSouth(), n = bounds.getNorth(), w = bounds.getWest(), e = bounds.getEast()
    ctx.lineWidth = 1.2
    ctx.strokeStyle = '#ffffff'
    for (let i = 0; i < points.lat.length; i++) {
      const lat = points.lat[i], lng = points.lng[i]
      if (lat < s || lat > n || lng < w || lng > e || i === selected) continue
      const p = map.latLngToContainerPoint([lat, lng])
      ctx.beginPath()
      ctx.arc(p.x, p.y, POINT_RADIUS, 0, Math.PI * 2)
      ctx.fillStyle = points.colors[i]
      ctx.fill()
      ctx.stroke()
      this.drawn.push(i)
    }
    if (selected !== null && selected < points.lat.length) {
      const p = map.latLngToContainerPoint([points.lat[selected], points.lng[selected]])
      ctx.beginPath()
      ctx.arc(p.x, p.y, POINT_RADIUS + 3, 0, Math.PI * 2)
      ctx.fillStyle = points.colors[selected]
      ctx.fill()
      ctx.lineWidth = 2.5
      ctx.strokeStyle = '#191919'
      ctx.stroke()
      this.drawn.push(selected)
    }
  }
}

/** The territory map: territory shapes (drawing / editing with Geoman), customer points and a reference boundary layer. */
export function TerritoryMap(props: TerritoryMapProps) {
  const containerRef = useRef<HTMLDivElement>(null)
  const mapRef = useRef<L.Map | null>(null)
  const tileLayerRef = useRef<L.TileLayer | null>(null)
  const pointsRef = useRef<PointCanvas | null>(null)
  const territoryLayersRef = useRef(new Map<number, L.GeoJSON>())
  const boundaryLayerRef = useRef<L.GeoJSON | null>(null)
  const pending = useRef<{ territory?: number; area?: number }>({})
  const propsRef = useRef(props)
  propsRef.current = props

  // ---- create the map once ----
  useEffect(() => {
    const el = containerRef.current
    if (!el) return
    const nativeFocus = el.focus.bind(el)
    el.focus = (options?: FocusOptions) => nativeFocus({ ...options, preventScroll: true })
    const map = L.map(el, { zoomControl: true, minZoom: 3, maxZoom: NO_BASEMAP_MAX_ZOOM, zoomSnap: 0.5, doubleClickZoom: false })
    map.attributionControl.setPrefix('Leaflet')
    L.control.scale({ imperial: false, position: 'bottomleft' }).addTo(map)
    if (savedView) map.setView(savedView.center, savedView.zoom)
    else map.setView([DEFAULT_MAP_CENTER.lat, DEFAULT_MAP_CENTER.lng], 6)
    map.pm.setGlobalOptions(DRAW_OPTIONS)
    map.pm.setLang('en')

    const points = new PointCanvas(() => ({ points: propsRef.current.points, selected: propsRef.current.selectedPoint }))
    points.addTo(map)
    pointsRef.current = points

    map.on('click', (e: L.LeafletMouseEvent) => {
      const hit = pending.current
      pending.current = {}
      const p = propsRef.current
      if (p.mode === 'draw' || p.mode === 'edit') return
      if (p.mode === 'pick') {
        if (hit.area !== undefined) p.onAreaClick(hit.area)
        return
      }
      let best = -1
      let bestDist = POINT_RADIUS + 5
      if (p.points) {
        for (const i of points.drawn) {
          const d = map.latLngToContainerPoint([p.points.lat[i], p.points.lng[i]]).distanceTo(e.containerPoint)
          if (d <= bestDist) {
            bestDist = d
            best = i
          }
        }
      }
      if (best >= 0) p.onPointClick(best)
      else if (hit.territory !== undefined) p.onTerritoryClick(hit.territory)
    })
    map.on('pm:create', (e) => {
      const geometry = (e.layer as L.Polygon).toGeoJSON().geometry as TerritoryGeometry
      e.layer.remove()
      propsRef.current.onShapeDrawn(geometry)
    })
    map.on('moveend', () => {
      savedView = { center: map.getCenter(), zoom: map.getZoom() }
      publishPoints()
    })
    mapRef.current = map
    const resize = new ResizeObserver(() => map.invalidateSize())
    resize.observe(el)
    return () => {
      resize.disconnect()
      map.remove()
      mapRef.current = null
      territoryLayersRef.current.clear()
      boundaryLayerRef.current = null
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
    const layer = L.tileLayer(url, { attribution: attributionHtml(attribution), maxZoom, crossOrigin: false, pmIgnore: true } as L.TileLayerOptions)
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

  // ---- reference boundary layer ----
  useEffect(() => {
    const map = mapRef.current
    if (!map) return
    boundaryLayerRef.current?.remove()
    boundaryLayerRef.current = null
    const b = props.boundary
    if (!b) return
    let n = 0
    const layer = L.geoJSON(b.geojson, {
      style: () => AREA_STYLE,
      attribution: attributionHtml(`Boundaries (${b.name}): ${b.sourceNote.slice(0, 120)}`),
      onEachFeature: (_f, featureLayer) => {
        const index = n++
        ;(featureLayer as L.Path & { featureIndex?: number }).featureIndex = index
        featureLayer.on('click', () => {
          pending.current.area = index
        })
      }
    })
    layer.addTo(map)
    layer.bringToBack()
    boundaryLayerRef.current = layer
  }, [props.boundary])

  useEffect(() => {
    boundaryLayerRef.current?.eachLayer((l) => {
      const index = (l as L.Path & { featureIndex?: number }).featureIndex ?? -1
      ;(l as L.Path).setStyle(props.pickedAreas.has(index) ? PICKED_STYLE : AREA_STYLE)
    })
  }, [props.pickedAreas, props.boundary])

  // ---- territories ----
  useEffect(() => {
    buildTerritories()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.territories])

  /** (Re)creates the territory shapes from props (also used to drop unsaved shape edits). */
  function buildTerritories(): void {
    const map = mapRef.current
    if (!map) return
    const layers = territoryLayersRef.current
    for (const l of layers.values()) l.remove()
    layers.clear()
    for (const t of propsRef.current.territories) {
      if (!t.geometry) continue
      const feature: Feature<Polygon | MultiPolygon> = { type: 'Feature', properties: {}, geometry: t.geometry }
      const layer = L.geoJSON(feature, { style: () => territoryStyle(t, false) })
      layer.eachLayer((l) => {
        l.on('click', () => {
          pending.current.territory = t.id
        })
        const label = document.createElement('span')
        label.dir = 'auto'
        label.textContent = t.code
        l.bindTooltip(label, { permanent: true, direction: 'center', className: 'territory-label' })
      })
      layer.addTo(map)
      layers.set(t.id, layer)
    }
    applyTerritoryStyles()
  }

  useEffect(() => {
    applyTerritoryStyles()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.selectedTerritoryId])

  function applyTerritoryStyles(): void {
    const { territories, selectedTerritoryId } = propsRef.current
    for (const t of territories) {
      const layer = territoryLayersRef.current.get(t.id)
      if (!layer) continue
      layer.setStyle(territoryStyle(t, t.id === selectedTerritoryId))
      if (t.id === selectedTerritoryId) layer.bringToFront()
    }
  }

  // ---- drawing and shape editing (Geoman) ----
  useEffect(() => {
    const map = mapRef.current
    if (!map) return
    const el = containerRef.current
    if (el) el.dataset.mode = props.mode
    if (props.mode === 'draw') {
      map.pm.enableDraw('Polygon', DRAW_OPTIONS)
      return () => map.pm.disableDraw()
    }
    if (props.mode === 'edit' && props.editTerritoryId !== null) {
      const group = territoryLayersRef.current.get(props.editTerritoryId)
      const polygons: L.Polygon[] = []
      group?.eachLayer((l) => polygons.push(l as L.Polygon))
      for (const poly of polygons) {
        poly.closeTooltip()
        poly.pm.enable({ allowSelfIntersection: false, snappable: true, snapDistance: 15 })
        poly.on('pm:edit', () => propsRef.current.onShapeChange(poly.toGeoJSON().geometry as TerritoryGeometry))
      }
      return () => {
        for (const poly of polygons) {
          poly.off('pm:edit')
          poly.pm.disable()
        }
        buildTerritories() // back to the saved shapes (a saved edit arrives as new props)
      }
    }
    return undefined
  }, [props.mode, props.editTerritoryId])

  useEffect(() => {
    const map = mapRef.current
    if (!map || props.finishRequest === 0 || props.mode !== 'draw') return
    // Geoman finishes a polygon when its first corner is clicked again; this does the same.
    const draw = (map.pm.Draw as unknown as { Polygon?: { _finishShape?: () => void } }).Polygon
    draw?._finishShape?.()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.finishRequest])

  // ---- points ----
  useEffect(() => {
    pointsRef.current?.redraw()
    publishPoints()
  }, [props.points, props.selectedPoint])

  // ---- zoom ----
  useEffect(() => {
    const map = mapRef.current
    if (!map || !props.fit) return
    map.invalidateSize({ pan: false })
    map.fitBounds(props.fit.bounds, { padding: [30, 30], maxZoom: 16, animate: false })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.fit?.seq])

  /** For automated tests and support: where the first few drawn points are (container pixels). */
  function publishPoints(): void {
    const map = mapRef.current
    const el = containerRef.current
    const layer = pointsRef.current
    const points = propsRef.current.points
    if (!map || !el || !layer || !points) return
    el.dataset.points = JSON.stringify(layer.drawn.slice(0, 5).map((i) => {
      const p = map.latLngToContainerPoint([points.lat[i], points.lng[i]])
      return { code: points.codes[i], x: Math.round(p.x), y: Math.round(p.y) }
    }))
  }

  return <div ref={containerRef} className="map-canvas territory-map" role="region" aria-label="Territory map" />
}
