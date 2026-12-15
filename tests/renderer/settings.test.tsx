import { describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import type { AppSettings, BackupInfo, DatabaseInfo } from '../../src/shared/types'
import { SettingsPage } from '../../src/renderer/src/pages/SettingsPage'
import { backupReason, cleanBackupLabel, formatBytes, isAutomaticBackup } from '../../src/renderer/src/lib/backupLabels'
import { installMockApi } from './mockApi'

const ok = <T,>(data: T) => ({ ok: true as const, data })

const BACKUPS: BackupInfo[] = [
  { fileName: 'rtm-backup-20261215-101500-000-pre-route-activation.db', fullPath: 'C:\\b\\1.db', sizeBytes: 2_400_000, createdAt: '2026-12-15T10:15:00Z' },
  { fileName: 'rtm-backup-20261214-090000-000-manual.db', fullPath: 'C:\\b\\2.db', sizeBytes: 2_000_000, createdAt: '2026-12-14T09:00:00Z' }
]
const SETTINGS: AppSettings = {
  tileProvider: { name: 'OSM', url: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png', attribution: '© OSM', maxZoom: 19 },
  routingServiceUrl: null,
  basemapEnabled: true,
  autoBackupDaily: true,
  categoryColors: {}
}
const INFO = (over: Partial<DatabaseInfo> = {}): DatabaseInfo => ({
  databasePath: 'C:\\Users\\x\\AppData\\Roaming\\RTM Intelligence\\data\\rtm.db', dataDirectory: 'C:\\d', backupDirectory: 'C:\\b',
  sizeBytes: 5_000_000, schemaVersion: 5, appVersion: '0.7.0', electronVersion: '45', counts: [{ label: 'Customers', count: 10432 }],
  backupCount: 2, backupBytes: 4_400_000, lastBackupAt: '2026-12-15T10:15:00Z', pendingRestore: null, ...over
})

function setup(info = INFO()) {
  const api = installMockApi()
  api.database.info = vi.fn(async () => ok(info))
  api.database.check = vi.fn(async () => ok({ ok: true, message: 'The database passed the integrity and link checks.' }))
  api.backup.list = vi.fn(async () => ok(BACKUPS))
  api.backup.create = vi.fn(async (label?: string) => ok({ ...BACKUPS[1], fileName: `rtm-backup-20261215-120000-000-${label ?? 'manual'}.db` }))
  api.backup.restore = vi.fn(async (fileName: string) => ok({ fileName, requestedAt: '', preRestoreBackup: 'x-pre-restore.db', schemaVersion: 5, customers: 3 }))
  api.backup.cancelRestore = vi.fn(async () => ok(null))
  api.system.restart = vi.fn(async () => ok(null))
  api.system.openFolder = vi.fn(async () => ok(null))
  api.settings.get = vi.fn(async () => ok(SETTINGS))
  api.settings.update = vi.fn(async (patch) => ok({ ...SETTINGS, ...patch }))
  render(<MemoryRouter><SettingsPage /></MemoryRouter>)
  return api
}

describe('backup labels', () => {
  it('explains backup file names', () => {
    expect(backupReason('rtm-backup-20261215-101500-000-pre-import.db')).toBe('Before an Excel import')
    expect(backupReason('rtm-backup-20261215-101500-000-pre-migration-v5.db')).toBe('Before an app upgrade (database v5)')
    expect(backupReason('rtm-backup-20261215-101500-000-before-cleanup.db')).toBe('Manual: before-cleanup')
    expect(isAutomaticBackup('rtm-backup-20261215-101500-000-auto-daily.db')).toBe(true)
    expect(isAutomaticBackup('rtm-backup-20261215-101500-000-manual.db')).toBe(false)
    expect(cleanBackupLabel(' before cleanup! ')).toBe('before-cleanup')
    expect(formatBytes(2_400_000)).toBe('2.3 MB')
  })
})

describe('Settings & Backup page', () => {
  it('lists backups and database facts', async () => {
    setup()
    const table = await screen.findByRole('region', { name: 'Backups' })
    await within(table).findByText('Before activating a journey plan')
    expect(within(table).getByText('Manual')).toBeInTheDocument()
    expect(screen.getByText('10,432')).toBeInTheDocument()
    expect(screen.getByText('Schema v5')).toBeInTheDocument()
  })

  it('makes a labelled backup and switches the daily backup off', async () => {
    const api = setup()
    await screen.findByText('Before activating a journey plan')
    fireEvent.change(screen.getByLabelText('Backup label (optional)'), { target: { value: 'before cleanup' } })
    fireEvent.click(screen.getByRole('button', { name: /Back up now/ }))
    expect(await screen.findByText(/Backup saved: rtm-backup-20261215-120000-000-before-cleanup\.db/)).toBeInTheDocument()
    expect(api.backup.create).toHaveBeenCalledWith('before-cleanup')
    fireEvent.click(screen.getByRole('checkbox', { name: /Automatic daily backup/ }))
    await waitFor(() => expect(api.settings.update).toHaveBeenCalledWith({ autoBackupDaily: false }))
  })

  it('restores only after confirmation, then restarts', async () => {
    const api = setup()
    fireEvent.click(await screen.findByRole('button', { name: `Restore ${BACKUPS[1].fileName}` }))
    const dialog = screen.getByRole('dialog')
    const go = within(dialog).getByRole('button', { name: /Restore and restart/ })
    expect(go).toBeDisabled()
    fireEvent.click(within(dialog).getByRole('checkbox'))
    fireEvent.click(go)
    await waitFor(() => expect(api.system.restart).toHaveBeenCalled())
    expect(api.backup.restore).toHaveBeenCalledWith(BACKUPS[1].fileName)
    expect(await screen.findByText('Restarting the app…')).toBeInTheDocument()
  })

  it('shows a waiting restore and lets it be cancelled', async () => {
    const api = setup(INFO({ pendingRestore: { fileName: BACKUPS[1].fileName, requestedAt: '', preRestoreBackup: 'p.db' } }))
    fireEvent.click(await screen.findByRole('button', { name: 'Cancel restore' }))
    expect(await screen.findByText(/Restore cancelled/)).toBeInTheDocument()
    expect(api.backup.cancelRestore).toHaveBeenCalled()
  })

  it('checks the database and opens folders', async () => {
    const api = setup()
    fireEvent.click(await screen.findByRole('button', { name: /Check database/ }))
    expect(await screen.findByText(/passed the integrity/)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: /Open data folder/ }))
    expect(api.system.openFolder).toHaveBeenCalledWith('data')
  })
})
