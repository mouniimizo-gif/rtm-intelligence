import bbox from '@turf/bbox'
import type { Feature, MultiPolygon, Polygon, Position } from 'geojson'
import { BOUNDARY_LIMITS, EGYPT_BOUNDS } from '@shared/constants'
import type { BoundaryFeatureCollection } from '@shared/types'
import { UserFacingError } from '../../errors'

export interface ParsedBoundaries {
  collection: BoundaryFeatureCollection
  nameProperty: string | null
  bbox: [number, number, number, number]
  warnings: string[]
}

/** Property names commonly used for area names in boundary datasets (checked in this order). */
const NAME_CANDIDATES = [
  'name', 'NAME', 'Name', 'name_en', 'NAME_EN', 'ADM2_EN', 'ADM1_EN', 'shapeName', 'NAME_2', 'NAME_1',
  'name_ar', 'NAME_AR', 'ADM2_AR', 'ADM1_AR'
]

const fail = (message: string): never => {
  throw new UserFacingError('VALIDATION_ERROR', message)
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

function checkRing(ring: unknown, where: string): Position[] {
  if (!Array.isArray(ring) || ring.length < 4) fail(`${where}: a polygon ring needs at least 4 positions.`)
  const r = ring as unknown[]
  for (const pos of r) {
    if (!Array.isArray(pos) || pos.length < 2) fail(`${where}: invalid coordinate position.`)
    const [lng, lat] = pos as unknown[]
    if (typeof lng !== 'number' || typeof lat !== 'number' || !Number.isFinite(lng) || !Number.isFinite(lat)) {
      fail(`${where}: coordinates must be numbers.`)
    }
    if (Math.abs(lng as number) > 180 || Math.abs(lat as number) > 90) {
      fail(`${where}: coordinates are outside the longitude/latitude range. The file must use WGS84 degrees (EPSG:4326), not a projected system such as UTM.`)
    }
  }
  const first = r[0] as number[]
  const last = r[r.length - 1] as number[]
  if (first[0] !== last[0] || first[1] !== last[1]) fail(`${where}: a polygon ring must end where it starts (closed ring).`)
  // Keep only [lng, lat] (drop elevation) to keep the stored file small.
  return r.map((p) => [(p as number[])[0], (p as number[])[1]])
}

function checkPolygon(coords: unknown, where: string): Position[][] {
  if (!Array.isArray(coords) || coords.length === 0) fail(`${where}: polygon has no rings.`)
  return (coords as unknown[]).map((ring, i) => checkRing(ring, `${where}, ring ${i + 1}`))
}

function toFeatures(root: unknown): unknown[] {
  if (!isObject(root)) fail('The file is not a GeoJSON object.')
  const obj = root as Record<string, unknown>
  if (obj.type === 'FeatureCollection') {
    if (!Array.isArray(obj.features)) fail('FeatureCollection has no "features" array.')
    return obj.features as unknown[]
  }
  if (obj.type === 'Feature') return [obj]
  if (obj.type === 'Polygon' || obj.type === 'MultiPolygon') return [{ type: 'Feature', properties: {}, geometry: obj }]
  return fail('Unsupported GeoJSON: expected a FeatureCollection, a Feature, or a Polygon / MultiPolygon geometry.')
}

/** Rejects files that declare a coordinate system other than WGS84 (old-style "crs" member). */
function checkCrs(root: Record<string, unknown>): void {
  const crs = root.crs
  if (!isObject(crs)) return
  const name = isObject(crs.properties) ? String(crs.properties.name ?? '') : ''
  if (name && !/(CRS84|EPSG:+4326)$/i.test(name)) {
    fail(`The file uses the coordinate system "${name}". Re-export it as WGS84 (EPSG:4326), for example with QGIS "Export > Save Features As".`)
  }
}

function detectNameProperty(features: Feature[]): string | null {
  const has = (key: string) =>
    features.filter((f) => {
      const v = f.properties?.[key]
      return typeof v === 'string' ? v.trim() !== '' : typeof v === 'number'
    }).length
  for (const key of NAME_CANDIDATES) {
    if (has(key) >= features.length * 0.8) return key
  }
  // Otherwise: the first text property that most features have.
  const keys = new Set<string>()
  for (const f of features.slice(0, 50)) for (const k of Object.keys(f.properties ?? {})) keys.add(k)
  for (const key of keys) {
    const texts = features.filter((f) => typeof f.properties?.[key] === 'string' && String(f.properties?.[key]).trim() !== '').length
    if (texts >= features.length * 0.8) return key
  }
  return null
}

/**
 * Parses and validates a boundary GeoJSON file. Only Polygon and MultiPolygon features are
 * kept; anything else is skipped with a warning. Throws a UserFacingError for files that
 * cannot be used.
 */
export function parseBoundaryGeoJson(text: string): ParsedBoundaries {
  let root: unknown
  try {
    root = JSON.parse(text.replace(/^﻿/, ''))
  } catch {
    return fail('The file is not valid JSON / GeoJSON.')
  }
  const rawFeatures = toFeatures(root)
  checkCrs(root as Record<string, unknown>)
  if (rawFeatures.length > BOUNDARY_LIMITS.maxFeatures) {
    fail(`The file has ${rawFeatures.length} features; the maximum is ${BOUNDARY_LIMITS.maxFeatures}.`)
  }

  const features: Feature<Polygon | MultiPolygon>[] = []
  let skipped = 0
  rawFeatures.forEach((raw, index) => {
    const where = `Feature ${index + 1}`
    if (!isObject(raw) || raw.type !== 'Feature') fail(`${where} is not a GeoJSON Feature.`)
    const f = raw as Record<string, unknown>
    const geometry = f.geometry
    if (!isObject(geometry) || (geometry.type !== 'Polygon' && geometry.type !== 'MultiPolygon')) {
      skipped++
      return
    }
    const properties = isObject(f.properties) ? (f.properties as Record<string, unknown>) : {}
    if (geometry.type === 'Polygon') {
      features.push({ type: 'Feature', properties, geometry: { type: 'Polygon', coordinates: checkPolygon(geometry.coordinates, where) } })
    } else {
      if (!Array.isArray(geometry.coordinates) || geometry.coordinates.length === 0) fail(`${where}: MultiPolygon has no polygons.`)
      const polys = (geometry.coordinates as unknown[]).map((p, i) => checkPolygon(p, `${where}, part ${i + 1}`))
      features.push({ type: 'Feature', properties, geometry: { type: 'MultiPolygon', coordinates: polys } })
    }
  })

  if (features.length === 0) fail('The file contains no Polygon or MultiPolygon features (boundaries must be areas, not points or lines).')

  const collection: BoundaryFeatureCollection = { type: 'FeatureCollection', features }
  const box = bbox(collection) as [number, number, number, number]
  const warnings: string[] = []
  if (skipped > 0) warnings.push(`${skipped} feature(s) were not polygons (points, lines or empty) and were skipped.`)
  const [minLng, minLat, maxLng, maxLat] = box
  const overlapsEgypt = minLng <= EGYPT_BOUNDS.maxLng && maxLng >= EGYPT_BOUNDS.minLng && minLat <= EGYPT_BOUNDS.maxLat && maxLat >= EGYPT_BOUNDS.minLat
  if (!overlapsEgypt) {
    warnings.push('The boundaries do not overlap Egypt. If they should, latitude and longitude may be swapped in the file.')
  }
  const nameProperty = detectNameProperty(features)
  if (!nameProperty) warnings.push('No area-name property was found; areas will be labelled "Area 1", "Area 2", ...')
  return { collection, nameProperty, bbox: box, warnings }
}
