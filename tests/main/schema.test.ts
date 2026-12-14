import { describe, expect, it } from 'vitest'
import { freshDb, insertCustomer } from './helpers'

describe('schema rules', () => {
  it('enforces unique customer codes (case-insensitive)', () => {
    const db = freshDb()
    insertCustomer(db, { code: 'CAI-001' })
    expect(() => insertCustomer(db, { code: 'cai-001' })).toThrow(/UNIQUE/)
  })

  it('stores Arabic names and addresses unchanged', () => {
    const db = freshDb()
    const id = insertCustomer(db, { name: 'سوبر ماركت النور' })
    db.prepare('UPDATE customers SET address = ? WHERE id = ?').run('١٢ شارع التحرير، الدقي، الجيزة', id)
    const row = db.prepare('SELECT name, address FROM customers WHERE id = ?').get(id) as { name: string; address: string }
    expect(row.name).toBe('سوبر ماركت النور')
    expect(row.address).toBe('١٢ شارع التحرير، الدقي، الجيزة')
  })

  it('rejects invalid classification, status and coordinates', () => {
    const db = freshDb()
    expect(() => insertCustomer(db, { classification: 'D' })).toThrow(/CHECK/)
    expect(() => insertCustomer(db, { status: 'deleted' })).toThrow(/CHECK/)
    expect(() => insertCustomer(db, { lat: 95, lng: 31 })).toThrow(/CHECK/)
    // Latitude without longitude is not allowed.
    expect(() => insertCustomer(db, { lat: 30, lng: null })).toThrow(/CHECK/)
  })

  it('allows customers without coordinates', () => {
    const db = freshDb()
    expect(() => insertCustomer(db, { lat: null, lng: null })).not.toThrow()
  })

  it('allows only one active territory plan', () => {
    const db = freshDb()
    const ins = db.prepare("INSERT INTO territory_plans (name, version, status) VALUES (?, ?, ?)")
    ins.run('Plan', 1, 'active')
    ins.run('Plan', 2, 'draft')
    expect(() => ins.run('Plan', 3, 'active')).toThrow(/UNIQUE/)
  })

  it('keeps assignment history and allows only one open assignment per customer per plan', () => {
    const db = freshDb()
    const customerId = insertCustomer(db)
    const planId = Number(db.prepare("INSERT INTO territory_plans (name, version, status) VALUES ('P', 1, 'active')").run().lastInsertRowid)
    const t1 = Number(db.prepare("INSERT INTO territories (plan_id, code, name) VALUES (?, 'T1', 'North')").run(planId).lastInsertRowid)
    const t2 = Number(db.prepare("INSERT INTO territories (plan_id, code, name) VALUES (?, 'T2', 'South')").run(planId).lastInsertRowid)
    const assign = db.prepare('INSERT INTO customer_territory_assignments (customer_id, plan_id, territory_id, method) VALUES (?, ?, ?, ?)')

    assign.run(customerId, planId, t1, 'manual')
    expect(() => assign.run(customerId, planId, t2, 'manual')).toThrow(/UNIQUE/)

    // Re-assign properly: close the old row, open a new one.
    db.prepare("UPDATE customer_territory_assignments SET unassigned_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE customer_id = ? AND unassigned_at IS NULL").run(customerId)
    assign.run(customerId, planId, t2, 'auto')

    const history = db.prepare('SELECT territory_id FROM customer_territory_assignments WHERE customer_id = ? ORDER BY id').all(customerId)
    expect(history).toEqual([{ territory_id: t1 }, { territory_id: t2 }])
    const current = db.prepare('SELECT territory_code FROM v_customer_current_territory WHERE customer_id = ?').get(customerId)
    expect(current).toEqual({ territory_code: 'T2' })
  })

  it('rejects invalid GeoJSON text for territory boundaries', () => {
    const db = freshDb()
    const planId = Number(db.prepare("INSERT INTO territory_plans (name, version) VALUES ('P', 1)").run().lastInsertRowid)
    expect(() => db.prepare("INSERT INTO territories (plan_id, code, name, boundary_geojson) VALUES (?, 'T', 'T', '{not json')").run(planId)).toThrow(/CHECK/)
  })

  it('updates updated_at automatically on customer edits', async () => {
    const db = freshDb()
    const id = insertCustomer(db)
    const before = (db.prepare('SELECT updated_at FROM customers WHERE id = ?').get(id) as { updated_at: string }).updated_at
    await new Promise((r) => setTimeout(r, 5))
    db.prepare("UPDATE customers SET name = 'Renamed' WHERE id = ?").run(id)
    const after = (db.prepare('SELECT updated_at FROM customers WHERE id = ?').get(id) as { updated_at: string }).updated_at
    expect(after > before).toBe(true)
  })

  it('blocks deleting a customer type that is in use', () => {
    const db = freshDb()
    insertCustomer(db, { typeCode: 'CAFE' })
    expect(() => db.prepare("DELETE FROM customer_types WHERE code = 'CAFE'").run()).toThrow(/FOREIGN KEY/)
  })
})
