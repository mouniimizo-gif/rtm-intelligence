import { describe, expect, it } from 'vitest'
import { DEFAULT_SETTINGS, getSettings, updateSettings } from '../../src/main/db/repositories/settings'
import { listCustomerTypes } from '../../src/main/db/repositories/customerTypes'
import { freshDb } from './helpers'

describe('settings', () => {
  it('returns defaults when nothing is stored (no routing service configured)', () => {
    const s = getSettings(freshDb())
    expect(s).toEqual(DEFAULT_SETTINGS)
    expect(s.routingServiceUrl).toBeNull()
  })

  it('saves and reads a custom tile provider', () => {
    const db = freshDb()
    const tileProvider = { name: 'Company tiles', url: 'https://tiles.example.com/{z}/{x}/{y}.png', attribution: '© Example', maxZoom: 18 }
    const saved = updateSettings(db, { tileProvider })
    expect(saved.tileProvider).toEqual(tileProvider)
    expect(getSettings(db).tileProvider).toEqual(tileProvider)
  })

  it('rejects an insecure or malformed tile URL', () => {
    const db = freshDb()
    const base = { name: 'x', attribution: 'x', maxZoom: 18 }
    expect(() => updateSettings(db, { tileProvider: { ...base, url: 'http://tiles.example.com/{z}/{x}/{y}.png' } })).toThrow()
    expect(() => updateSettings(db, { tileProvider: { ...base, url: 'https://tiles.example.com/tile.png' } })).toThrow()
  })

  it('falls back to defaults when a stored value is corrupt', () => {
    const db = freshDb()
    db.prepare("INSERT INTO settings (key, value_json) VALUES ('tileProvider', '{broken')").run()
    expect(getSettings(db).tileProvider).toEqual(DEFAULT_SETTINGS.tileProvider)
  })
})

describe('customer types', () => {
  it('lists types in configured order', () => {
    const types = listCustomerTypes(freshDb())
    expect(types).toHaveLength(8)
    expect(types[0]).toMatchObject({ code: 'KIOSK', name: 'Kiosk', isActive: true })
  })
})
