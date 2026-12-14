import type Database from 'better-sqlite3'
import { BOUNDARY_LIMITS } from '@shared/constants'
import type { BoundaryImportResult, BoundaryKind, BoundaryLayerData, BoundaryLayerInfo } from '@shared/types'
import { UserFacingError } from '../../errors'
import { parseBoundaryGeoJson } from '../../services/boundaries/geojson'

interface LayerRow {
  id: number
  name: string
  kind: BoundaryKind
  source_note: string
  file_name: string
  name_property: string | null
  feature_count: number
  bbox_json: string
  imported_at: string
}

const INFO_COLUMNS = 'id, name, kind, source_note, file_name, name_property, feature_count, bbox_json, imported_at'

function toInfo(r: LayerRow): BoundaryLayerInfo {
  return {
    id: r.id,
    name: r.name,
    kind: r.kind,
    sourceNote: r.source_note,
    fileName: r.file_name,
    nameProperty: r.name_property,
    featureCount: r.feature_count,
    bbox: JSON.parse(r.bbox_json) as BoundaryLayerInfo['bbox'],
    importedAt: r.imported_at
  }
}

export function listBoundaryLayers(db: Database.Database): BoundaryLayerInfo[] {
  return (db.prepare(`SELECT ${INFO_COLUMNS} FROM boundary_layers ORDER BY kind, name COLLATE NOCASE`).all() as LayerRow[]).map(toInfo)
}

export function getBoundaryLayer(db: Database.Database, id: number): BoundaryLayerData {
  const row = db.prepare('SELECT id, geojson FROM boundary_layers WHERE id = ?').get(id) as { id: number; geojson: string } | undefined
  if (!row) throw new UserFacingError('NOT_FOUND', 'Boundary layer not found.')
  return { id: row.id, geojson: JSON.parse(row.geojson) as BoundaryLayerData['geojson'] }
}

export interface BoundaryImportInput {
  name: string
  kind: BoundaryKind
  sourceNote: string
  fileName: string
  text: string
}

/** Validates a GeoJSON text and stores it as a new boundary layer. */
export function importBoundaryLayer(db: Database.Database, input: BoundaryImportInput): BoundaryImportResult {
  const count = (db.prepare('SELECT COUNT(*) AS n FROM boundary_layers').get() as { n: number }).n
  if (count >= BOUNDARY_LIMITS.maxLayers) {
    throw new UserFacingError('CONFLICT', `There are already ${count} boundary layers (maximum ${BOUNDARY_LIMITS.maxLayers}). Remove one first.`)
  }
  if (db.prepare('SELECT 1 FROM boundary_layers WHERE name = ?').get(input.name)) {
    throw new UserFacingError('CONFLICT', `A boundary layer named "${input.name}" already exists.`)
  }
  const parsed = parseBoundaryGeoJson(input.text)
  const info = db
    .prepare(
      `INSERT INTO boundary_layers (name, kind, source_note, file_name, name_property, feature_count, bbox_json, geojson)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      input.name,
      input.kind,
      input.sourceNote,
      input.fileName,
      parsed.nameProperty,
      parsed.collection.features.length,
      JSON.stringify(parsed.bbox),
      JSON.stringify(parsed.collection)
    )
  const row = db.prepare(`SELECT ${INFO_COLUMNS} FROM boundary_layers WHERE id = ?`).get(Number(info.lastInsertRowid)) as LayerRow
  return { layer: toInfo(row), warnings: parsed.warnings }
}

export function removeBoundaryLayer(db: Database.Database, id: number): void {
  const res = db.prepare('DELETE FROM boundary_layers WHERE id = ?').run(id)
  if (res.changes === 0) throw new UserFacingError('NOT_FOUND', 'Boundary layer not found.')
}
