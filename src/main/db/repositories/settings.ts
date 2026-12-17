import type Database from 'better-sqlite3'
import { DEFAULT_TILE_PROVIDER } from '@shared/constants'
import { settingsUpdateSchema } from '@shared/ipc-contract'
import type { AppSettings } from '@shared/types'
import type { z } from 'zod'

export const DEFAULT_SETTINGS: AppSettings = {
  tileProvider: {
    name: DEFAULT_TILE_PROVIDER.name,
    url: DEFAULT_TILE_PROVIDER.url,
    attribution: DEFAULT_TILE_PROVIDER.attribution,
    maxZoom: DEFAULT_TILE_PROVIDER.maxZoom
  },
  routingServiceUrl: null,
  basemapEnabled: true,
  autoBackupDaily: true,
  categoryColors: {}
}

type SettingKey = keyof AppSettings

/** Reads settings, falling back to defaults for missing or unreadable values. */
export function getSettings(db: Database.Database): AppSettings {
  const rows = db.prepare('SELECT key, value_json FROM settings').all() as { key: string; value_json: string }[]
  const settings: AppSettings = structuredClone(DEFAULT_SETTINGS)
  for (const row of rows) {
    if (!(row.key in DEFAULT_SETTINGS)) continue
    try {
      const parsed = settingsUpdateSchema.safeParse({ [row.key]: JSON.parse(row.value_json) })
      if (parsed.success) Object.assign(settings, parsed.data)
    } catch {
      // Corrupt value: keep the default rather than crash.
    }
  }
  return settings
}

export function updateSettings(db: Database.Database, patch: z.infer<typeof settingsUpdateSchema>): AppSettings {
  const valid = settingsUpdateSchema.parse(patch)
  const upsert = db.prepare(
    `INSERT INTO settings (key, value_json) VALUES (?, ?)
     ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json,
       updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')`
  )
  db.transaction(() => {
    for (const key of Object.keys(valid) as SettingKey[]) {
      upsert.run(key, JSON.stringify(valid[key]))
    }
  })()
  return getSettings(db)
}
