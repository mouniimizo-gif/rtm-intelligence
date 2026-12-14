import { describe, expect, it } from 'vitest'
import { getMapPoints } from '../../src/main/db/repositories/mapPoints'
import { getBoundaryLayer, importBoundaryLayer, listBoundaryLayers, removeBoundaryLayer } from '../../src/main/db/repositories/boundaries'
import { parseBoundaryGeoJson } from '../../src/main/services/boundaries/geojson'
import { DEFAULT_SETTINGS, getSettings, updateSettings } from '../../src/main/db/repositories/settings'
import { ipcRequestSchemas, IPC_CHANNELS } from '../../src/shared/ipc-contract'
import { freshDb, insertCustomer } from './helpers'

const square = (lng: number, lat: number, d = 0.1) => [[[lng, lat], [lng + d, lat], [lng + d, lat + d], [lng, lat + d], [lng, lat]]]
const fc = (features: unknown[]) => JSON.stringify({ type: 'FeatureCollection', features })
const polygonFeature = (name: string, lng = 31.2, lat = 30) => ({ type: 'Feature', properties: { ADM1_EN: name }, geometry: { type: 'Polygon', coordinates: square(lng, lat) } })

describe('map points', () => {
  it('returns only located customers, in a compact column layout, with data-quality counts', () => {
    const db = freshDb()
    insertCustomer(db, { code: 'A1', name: 'كشك 1', classification: 'A' })
    insertCustomer(db, { code: 'B1', classification: 'B', typeCode: 'CAFE' })
    insertCustomer(db, { code: 'NO-GPS', lat: null, lng: null })
    insertCustomer(db, { code: 'FAR', lat: 48.85, lng: 2.35 })

    const res = getMapPoints(db)
    expect(res.totalMatching).toBe(4)
    expect(res.withoutCoordinates).toBe(1)
    expect(res.points.ids).toHaveLength(3)
    expect(res.points.codes).toEqual(['A1', 'B1', 'FAR'])
    expect(res.points.names[0]).toBe('كشك 1')
    expect(res.points.classifications.slice(0, 2)).toEqual(['A', 'B'])
    expect(res.outOfBounds).toBe(1)
    expect(res.truncated).toBe(false)
  })

  it('applies the same filters as the customer list', () => {
    const db = freshDb()
    insertCustomer(db, { code: 'G1', governorate: 'Giza', classification: 'A' })
    insertCustomer(db, { code: 'G2', governorate: 'Giza', classification: 'C' })
    insertCustomer(db, { code: 'C1', governorate: 'Cairo', classification: 'A' })
    const res = getMapPoints(db, { governorate: 'giza', classifications: ['A'] })
    expect(res.points.codes).toEqual(['G1'])
    expect(res.totalMatching).toBe(1)
  })

  it('caps the number of points and says so', () => {
    const db = freshDb()
    for (let i = 0; i < 5; i++) insertCustomer(db)
    const res = getMapPoints(db, {}, 3)
    expect(res.points.ids).toHaveLength(3)
    expect(res.truncated).toBe(true)
  })

  it('handles 10,000 customers quickly', () => {
    const db = freshDb()
    const tx = db.transaction(() => {
      for (let i = 0; i < 10_000; i++) insertCustomer(db, { code: `P${i}`, lat: 29 + (i % 100) / 50, lng: 30 + Math.floor(i / 100) / 50 })
    })
    tx()
    const t0 = performance.now()
    const res = getMapPoints(db)
    expect(res.points.ids).toHaveLength(10_000)
    expect(performance.now() - t0).toBeLessThan(1000)
  })

  it('the IPC schema refuses the coordinates filter and unknown fields', () => {
    const schema = ipcRequestSchemas[IPC_CHANNELS.mapPoints]
    expect(schema.safeParse({ governorate: 'Giza' }).success).toBe(true)
    expect(schema.safeParse({ coordinates: 'without' }).success).toBe(false)
    expect(schema.safeParse({ sql: 'x' }).success).toBe(false)
  })
})

describe('boundary GeoJSON validation', () => {
  it('accepts polygons and multipolygons, detects the name property and computes the bbox', () => {
    const multi = { type: 'Feature', properties: { ADM1_EN: 'Giza' }, geometry: { type: 'MultiPolygon', coordinates: [square(29, 29), square(29.5, 29.5)] } }
    const res = parseBoundaryGeoJson(fc([polygonFeature('Cairo'), multi]))
    expect(res.collection.features).toHaveLength(2)
    expect(res.nameProperty).toBe('ADM1_EN')
    expect(res.bbox).toEqual([29, 29, 31.3, 30.1])
    expect(res.warnings).toEqual([])
  })

  it('accepts a bare geometry and a UTF-8 BOM, and drops elevation values', () => {
    const geom = { type: 'Polygon', coordinates: [[[31, 30, 12], [31.1, 30, 12], [31.1, 30.1, 12], [31, 30, 12]]] }
    const res = parseBoundaryGeoJson('﻿' + JSON.stringify(geom))
    expect(res.collection.features[0].geometry.coordinates[0][0]).toEqual([31, 30])
    expect(res.warnings.some((w) => w.includes('No area-name property'))).toBe(true)
  })

  it('skips points and lines with a warning', () => {
    const point = { type: 'Feature', properties: {}, geometry: { type: 'Point', coordinates: [31, 30] } }
    const res = parseBoundaryGeoJson(fc([polygonFeature('Cairo'), point]))
    expect(res.collection.features).toHaveLength(1)
    expect(res.warnings[0]).toContain('1 feature(s) were not polygons')
  })

  it('warns when the boundaries do not overlap Egypt (e.g. swapped coordinates)', () => {
    const far = parseBoundaryGeoJson(fc([{ type: 'Feature', properties: { name: 'X' }, geometry: { type: 'Polygon', coordinates: square(2, 48) } }]))
    expect(far.warnings.some((w) => w.includes('do not overlap Egypt'))).toBe(true)
  })

  it.each([
    ['not JSON', '{nope', 'not valid JSON'],
    ['a point collection only', fc([{ type: 'Feature', properties: {}, geometry: { type: 'Point', coordinates: [31, 30] } }]), 'no Polygon'],
    ['an open ring', fc([{ type: 'Feature', properties: {}, geometry: { type: 'Polygon', coordinates: [[[31, 30], [31.1, 30], [31.1, 30.1], [31, 30.2]]] } }]), 'closed ring'],
    ['projected (UTM) coordinates', fc([{ type: 'Feature', properties: {}, geometry: { type: 'Polygon', coordinates: [[[320000, 3300000], [321000, 3300000], [321000, 3301000], [320000, 3300000]]] } }]), 'WGS84'],
    ['a non-WGS84 crs member', JSON.stringify({ type: 'FeatureCollection', crs: { type: 'name', properties: { name: 'urn:ogc:def:crs:EPSG::32636' } }, features: [polygonFeature('x')] }), 'coordinate system'],
    ['an unsupported type', JSON.stringify({ type: 'GeometryCollection', geometries: [] }), 'Unsupported GeoJSON'],
    ['text coordinates', fc([{ type: 'Feature', properties: {}, geometry: { type: 'Polygon', coordinates: [[['31', '30'], [31.1, 30], [31.1, 30.1], ['31', '30']]] } }]), 'must be numbers']
  ])('rejects %s with a clear message', (_label, text, message) => {
    expect(() => parseBoundaryGeoJson(text)).toThrow(message)
  })

  it('accepts an explicit WGS84 crs member', () => {
    const text = JSON.stringify({ type: 'FeatureCollection', crs: { type: 'name', properties: { name: 'urn:ogc:def:crs:OGC:1.3:CRS84' } }, features: [polygonFeature('x')] })
    expect(parseBoundaryGeoJson(text).collection.features).toHaveLength(1)
  })
})

describe('boundary layers repository', () => {
  const input = { name: 'Governorates', kind: 'governorate' as const, sourceNote: 'Company GIS team, internal use', fileName: 'gov.geojson', text: fc([polygonFeature('Cairo'), polygonFeature('Giza', 31, 29.9)]) }

  it('imports, lists, returns the GeoJSON and removes a layer', () => {
    const db = freshDb()
    const { layer, warnings } = importBoundaryLayer(db, input)
    expect(warnings).toEqual([])
    expect(layer).toMatchObject({ name: 'Governorates', kind: 'governorate', featureCount: 2, nameProperty: 'ADM1_EN', fileName: 'gov.geojson' })
    expect(listBoundaryLayers(db)).toHaveLength(1)
    expect(getBoundaryLayer(db, layer.id).geojson.features[1].properties?.ADM1_EN).toBe('Giza')
    removeBoundaryLayer(db, layer.id)
    expect(listBoundaryLayers(db)).toEqual([])
    expect(() => getBoundaryLayer(db, layer.id)).toThrow('not found')
  })

  it('refuses a duplicate layer name and stores nothing for an invalid file', () => {
    const db = freshDb()
    importBoundaryLayer(db, input)
    expect(() => importBoundaryLayer(db, { ...input, name: 'governorates' })).toThrow('already exists')
    expect(() => importBoundaryLayer(db, { ...input, name: 'Bad', text: '{}' })).toThrow()
    expect(listBoundaryLayers(db)).toHaveLength(1)
  })

  it('the import request requires a source / licence note', () => {
    const schema = ipcRequestSchemas[IPC_CHANNELS.boundariesImport]
    expect(schema.safeParse({ name: 'x', kind: 'district', sourceNote: '' }).success).toBe(false)
    expect(schema.safeParse({ name: 'x', kind: 'district', sourceNote: 'GIS team' }).success).toBe(true)
    expect(schema.safeParse({ name: 'x', kind: 'zone', sourceNote: 'GIS team' }).success).toBe(false)
  })
})

describe('map settings', () => {
  it('basemap is on by default and can be turned off (offline use)', () => {
    const db = freshDb()
    expect(DEFAULT_SETTINGS.basemapEnabled).toBe(true)
    expect(updateSettings(db, { basemapEnabled: false }).basemapEnabled).toBe(false)
    expect(getSettings(db).basemapEnabled).toBe(false)
    expect(getSettings(db).tileProvider).toEqual(DEFAULT_SETTINGS.tileProvider)
  })
})
