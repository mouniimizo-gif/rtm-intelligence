import { describe, expect, it, vi } from 'vitest'
import type { IpcMainInvokeEvent } from 'electron'

vi.mock('electron', () => ({ ipcMain: { handle: vi.fn() }, shell: { openExternal: vi.fn() } }))

const { wrapHandler } = await import('../../src/main/ipc/register')
const { isTrustedUrl } = await import('../../src/main/security')
const { IPC_CHANNELS } = await import('../../src/shared/ipc-contract')

const event = {} as IpcMainInvokeEvent
const trusted = () => true
const untrusted = () => false

describe('IPC wrapper', () => {
  it('returns data in an ok envelope', async () => {
    const h = wrapHandler(IPC_CHANNELS.backupList, () => [], trusted)
    await expect(h(event, undefined)).resolves.toEqual({ ok: true, data: [] })
  })

  it('rejects requests from untrusted senders without running the handler', async () => {
    const fn = vi.fn(() => [])
    const h = wrapHandler(IPC_CHANNELS.backupList, fn, untrusted)
    const res = await h(event, undefined)
    expect(res).toMatchObject({ ok: false, error: { code: 'FORBIDDEN' } })
    expect(fn).not.toHaveBeenCalled()
  })

  it('validates request payloads with zod', async () => {
    const fn = vi.fn()
    const h = wrapHandler(IPC_CHANNELS.backupCreate, fn, trusted)
    const res = await h(event, { label: '../../etc' })
    expect(res).toMatchObject({ ok: false, error: { code: 'VALIDATION_ERROR' } })
    const extra = await h(event, { label: 'ok', sql: 'DROP TABLE customers' })
    expect(extra).toMatchObject({ ok: false, error: { code: 'VALIDATION_ERROR' } })
    expect(fn).not.toHaveBeenCalled()
  })

  it('hides internal error details from the UI', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const h = wrapHandler(IPC_CHANNELS.backupList, () => { throw new Error('SQLITE_CORRUPT at /secret/path') }, trusted)
    const res = await h(event, undefined)
    expect(res).toMatchObject({ ok: false, error: { code: 'INTERNAL_ERROR' } })
    expect(JSON.stringify(res)).not.toContain('/secret/path')
  })
})

describe('trusted sender URL check', () => {
  const prod = 'file:///C:/Program%20Files/RTM%20Intelligence/resources/app.asar/out/renderer/index.html'
  it('accepts the bundled UI file, including router hashes', () => {
    expect(isTrustedUrl(prod, undefined, prod)).toBe(true)
    expect(isTrustedUrl(`${prod}#/dashboard`, undefined, prod)).toBe(true)
  })
  it('rejects other files and remote pages', () => {
    expect(isTrustedUrl('file:///C:/Users/x/Downloads/evil.html', undefined, prod)).toBe(false)
    expect(isTrustedUrl('https://example.com', undefined, prod)).toBe(false)
  })
  it('in development accepts only the dev server origin', () => {
    expect(isTrustedUrl('http://localhost:5173/#/x', 'http://localhost:5173', prod)).toBe(true)
    expect(isTrustedUrl('http://localhost:9999/', 'http://localhost:5173', prod)).toBe(false)
  })
})
