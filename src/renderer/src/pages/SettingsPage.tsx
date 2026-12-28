import { useCallback, useEffect, useState } from 'react'
import { AlertTriangle, CheckCircle2, Database, FolderOpen, History, Map as MapIcon, RotateCcw, Save, ShieldCheck, Tags } from 'lucide-react'
import type { AppInfo, AppSettings, BackupInfo, CustomerType, DatabaseInfo } from '@shared/types'
import { Modal } from '../components/Modal'
import { RoadsCard } from '../components/RoadsCard'
import { CustomerTypesDialog } from '../components/CustomerTypesDialog'
import { TileSettingsDialog } from '../components/map/TileSettingsDialog'
import { formatNumber } from '../lib/format'
import { backupReason, cleanBackupLabel, formatBytes, formatDateTime, isAutomaticBackup } from '../lib/backupLabels'

type Message = { kind: 'success' | 'error' | 'warning'; text: string }
type Dialog = { kind: 'restore'; backup: BackupInfo } | { kind: 'types' } | { kind: 'tiles' }

export function SettingsPage() {
  const [info, setInfo] = useState<DatabaseInfo | null>(null)
  const [appInfo, setAppInfo] = useState<AppInfo | null>(null)
  const [backups, setBackups] = useState<BackupInfo[] | null>(null)
  const [settings, setSettings] = useState<AppSettings | null>(null)
  const [types, setTypes] = useState<CustomerType[]>([])
  const [error, setError] = useState<string | null>(null)
  const [message, setMessage] = useState<Message | null>(null)
  const [label, setLabel] = useState('')
  const [busy, setBusy] = useState(false)
  const [dialog, setDialog] = useState<Dialog | null>(null)
  const [understood, setUnderstood] = useState(false)
  const [restarting, setRestarting] = useState(false)

  const load = useCallback(async () => {
    const [i, b, s, a] = await Promise.all([window.rtm.database.info(), window.rtm.backup.list(), window.rtm.settings.get(), window.rtm.app.getInfo()])
    const failed = [i, b, s, a].find((r) => !r.ok)
    if (failed && !failed.ok) setError(failed.error.message)
    else setError(null)
    if (i.ok) setInfo(i.data)
    if (b.ok) setBackups(b.data)
    if (s.ok) setSettings(s.data)
    if (a.ok) setAppInfo(a.data)
  }, [])

  const loadTypes = useCallback(async () => {
    const t = await window.rtm.customerTypes.list()
    if (t.ok) setTypes(t.data)
  }, [])

  useEffect(() => {
    void load()
    void loadTypes()
  }, [load, loadTypes])

  async function backupNow() {
    setBusy(true)
    const clean = cleanBackupLabel(label)
    const res = await window.rtm.backup.create(clean || undefined)
    setBusy(false)
    if (!res.ok) return setMessage({ kind: 'error', text: `Backup failed: ${res.error.message}` })
    setLabel('')
    setMessage({ kind: 'success', text: `Backup saved: ${res.data.fileName} (${formatBytes(res.data.sizeBytes)}).` })
    void load()
  }

  async function toggleAuto(on: boolean) {
    const res = await window.rtm.settings.update({ autoBackupDaily: on })
    if (res.ok) setSettings(res.data)
    else setMessage({ kind: 'error', text: res.error.message })
  }

  async function openFolder(folder: 'data' | 'backups') {
    const res = await window.rtm.system.openFolder(folder)
    if (!res.ok) setMessage({ kind: 'error', text: res.error.message })
  }

  async function checkDb() {
    setBusy(true)
    const res = await window.rtm.database.check()
    setBusy(false)
    if (!res.ok) setMessage({ kind: 'error', text: res.error.message })
    else setMessage({ kind: res.data.ok ? 'success' : 'error', text: res.data.message })
  }

  async function restore(backup: BackupInfo) {
    setBusy(true)
    const res = await window.rtm.backup.restore(backup.fileName)
    if (!res.ok) {
      setBusy(false)
      setDialog(null)
      return setMessage({ kind: 'error', text: `Restore not started: ${res.error.message}` })
    }
    setRestarting(true)
    const restart = await window.rtm.system.restart()
    if (!restart.ok) {
      setBusy(false)
      setRestarting(false)
      setDialog(null)
      setMessage({ kind: 'warning', text: 'The restore is ready. Close and reopen the app to apply it.' })
      void load()
    }
  }

  async function cancelPending() {
    const res = await window.rtm.backup.cancelRestore()
    if (!res.ok) return setMessage({ kind: 'error', text: res.error.message })
    setMessage({ kind: 'success', text: 'Restore cancelled. Your current data stays as it is.' })
    void load()
  }

  async function restartNow() {
    setRestarting(true)
    const res = await window.rtm.system.restart()
    if (!res.ok) {
      setRestarting(false)
      setMessage({ kind: 'error', text: res.error.message })
    }
  }

  const lastRestore = appInfo?.lastRestore ?? null
  const pending = info?.pendingRestore ?? null

  return (
    <div className="page settings-page">
      {error && <div className="alert alert-error" role="alert"><AlertTriangle size={18} aria-hidden="true" /><span>Could not load settings: {error}</span></div>}
      {lastRestore && (
        <div className={`notice notice-${lastRestore.ok ? 'success' : 'error'}`} role="status">
          {lastRestore.ok ? <CheckCircle2 size={16} aria-hidden="true" /> : <AlertTriangle size={16} aria-hidden="true" />}
          <span>
            {lastRestore.message}
            {lastRestore.preRestoreBackup && <> Your data from before the restore is kept in <strong>{lastRestore.preRestoreBackup}</strong>.</>}
          </span>
        </div>
      )}
      {pending && !restarting && (
        <div className="notice notice-warning" role="status">
          <History size={16} aria-hidden="true" />
          <span style={{ flex: 1 }}>A restore of <strong>{pending.fileName}</strong> is waiting. It is applied when the app restarts.</span>
          <button type="button" className="button button-small button-primary" onClick={() => void restartNow()}>Restart now</button>
          <button type="button" className="button button-small" onClick={() => void cancelPending()}>Cancel restore</button>
        </div>
      )}
      {restarting && <div className="notice" role="status"><RotateCcw size={16} aria-hidden="true" /><span>Restarting the app…</span></div>}
      {message && (
        <div className={`notice notice-${message.kind}`} role="status">
          {message.kind === 'success' ? <CheckCircle2 size={16} aria-hidden="true" /> : <AlertTriangle size={16} aria-hidden="true" />}
          <span style={{ flex: 1 }}>{message.text}</span>
          <button type="button" className="button-link" onClick={() => setMessage(null)}>Dismiss</button>
        </div>
      )}

      <section className="card table-card settings-backups" aria-label="Backups">
        <div className="toolbar settings-toolbar">
          <h2>Backups</h2>
          <span className="toolbar-spacer" />
          <label className="sr-only" htmlFor="backup-label">Backup label (optional)</label>
          <input id="backup-label" className="input" placeholder="Label (optional), e.g. before-cleanup" value={label} maxLength={40}
            onChange={(e) => setLabel(e.target.value)} />
          <button type="button" className="button button-primary" onClick={() => void backupNow()} disabled={busy}><Save size={15} aria-hidden="true" /> Back up now</button>
          <button type="button" className="button" onClick={() => void openFolder('backups')}><FolderOpen size={15} aria-hidden="true" /> Open backups folder</button>
        </div>
        <div className="settings-auto">
          <label className="checkbox-row">
            <input type="checkbox" checked={settings?.autoBackupDaily ?? true} disabled={!settings} onChange={(e) => void toggleAuto(e.target.checked)} />
            <span>Automatic daily backup: when the app starts and the newest backup is more than a day old. Backups are never deleted by the app.</span>
          </label>
        </div>
        <div className="table-scroll">
          <table className="data-table">
            <thead>
              <tr><th>Date</th><th>Reason</th><th className="num">Size</th><th>File</th><th aria-label="Actions" /></tr>
            </thead>
            <tbody>
              {(backups ?? []).map((b) => (
                <tr key={b.fileName}>
                  <td>{formatDateTime(b.createdAt)}</td>
                  <td>{backupReason(b.fileName)}{isAutomaticBackup(b.fileName) && <span className="chip settings-chip">Automatic</span>}</td>
                  <td className="num">{formatBytes(b.sizeBytes)}</td>
                  <td className="muted small" title={b.fullPath}>{b.fileName}</td>
                  <td>
                    <button type="button" className="button button-small" onClick={() => { setUnderstood(false); setDialog({ kind: 'restore', backup: b }) }}
                      aria-label={`Restore ${b.fileName}`} disabled={busy}>
                      <RotateCcw size={13} aria-hidden="true" /> Restore
                    </button>
                  </td>
                </tr>
              ))}
              {backups && backups.length === 0 && <tr><td colSpan={5} className="empty-state">No backups yet. Click “Back up now” to make the first one.</td></tr>}
            </tbody>
          </table>
        </div>
        <footer className="table-footer">
          <span>{backups ? `${formatNumber(backups.length)} backups · ${formatBytes(backups.reduce((s, b) => s + b.sizeBytes, 0))}` : 'Loading…'}</span>
          <span className="toolbar-spacer" />
          <span className="muted small">To keep a copy elsewhere, copy files from the backups folder to a USB drive or shared folder.</span>
        </footer>
      </section>

      <div className="settings-grid">
        <section className="card" aria-label="Database">
          <header className="card-header"><h2><Database size={16} aria-hidden="true" /> Database</h2></header>
          {info ? (
            <>
              <dl className="details-list">
                <dt>Location</dt><dd>{info.databasePath}</dd>
                <dt>Size</dt><dd>{formatBytes(info.sizeBytes)}</dd>
                <dt>Database version</dt><dd>Schema v{info.schemaVersion}</dd>
                <dt>App version</dt><dd>{info.appVersion} (Electron {info.electronVersion})</dd>
                <dt>Last backup</dt><dd>{info.lastBackupAt ? formatDateTime(info.lastBackupAt) : 'Never'}</dd>
                {info.counts.map((c) => (<div key={c.label} style={{ display: 'contents' }}><dt>{c.label}</dt><dd>{formatNumber(c.count)}</dd></div>))}
              </dl>
              <div className="toolbar settings-actions">
                <button type="button" className="button" onClick={() => void checkDb()} disabled={busy}><ShieldCheck size={15} aria-hidden="true" /> Check database</button>
                <button type="button" className="button" onClick={() => void openFolder('data')}><FolderOpen size={15} aria-hidden="true" /> Open data folder</button>
              </div>
            </>
          ) : <p className="muted">Loading…</p>}
        </section>

        <section className="card" aria-label="Lists and map">
          <header className="card-header"><h2>Lists and map</h2></header>
          <div className="settings-links">
            <div>
              <strong><Tags size={15} aria-hidden="true" /> Customer types</strong>
              <p className="muted small">{types.filter((t) => t.isActive).length} active types. Add, rename or switch off types (types are never deleted).</p>
              <button type="button" className="button" onClick={() => setDialog({ kind: 'types' })}>Manage customer types</button>
            </div>
            <div>
              <strong><MapIcon size={15} aria-hidden="true" /> Map background</strong>
              <p className="muted small">{settings ? (settings.basemapEnabled ? `Tiles from ${settings.tileProvider.name}.` : 'Off: maps show points and boundaries only (works offline).') : '…'}</p>
              <button type="button" className="button" onClick={() => setDialog({ kind: 'tiles' })} disabled={!settings}>Map background settings</button>
            </div>
          </div>
        </section>

        <RoadsCard />
      </div>

      {dialog?.kind === 'restore' && (
        <Modal title="Restore a backup" onClose={() => !restarting && setDialog(null)} width={540}
          footer={<>
            <button type="button" className="button" onClick={() => setDialog(null)} disabled={restarting}>Cancel</button>
            <button type="button" className="button button-danger" onClick={() => void restore(dialog.backup)} disabled={!understood || busy}>
              <RotateCcw size={15} aria-hidden="true" /> Restore and restart
            </button>
          </>}>
          <p>Restore <strong>{backupReason(dialog.backup.fileName)}</strong> from <strong>{formatDateTime(dialog.backup.createdAt)}</strong>?</p>
          <ul className="column-list">
            <li>All current data (customers, territories, journey plans, settings) is replaced by the data in this backup.</li>
            <li>Your current data is saved first as a new <strong>“Before a restore”</strong> backup, so you can go back.</li>
            <li>The backup is checked before anything changes. The app then restarts to finish the restore.</li>
          </ul>
          <label className="checkbox-row" style={{ marginTop: 12 }}>
            <input type="checkbox" checked={understood} onChange={(e) => setUnderstood(e.target.checked)} />
            I understand that the current data will be replaced.
          </label>
        </Modal>
      )}
      {dialog?.kind === 'types' && (
        <CustomerTypesDialog types={types} onClose={() => setDialog(null)} onChanged={() => void loadTypes()} />
      )}
      {dialog?.kind === 'tiles' && settings && (
        <TileSettingsDialog settings={settings} onClose={() => setDialog(null)} onSaved={(s) => { setSettings(s); setDialog(null) }} />
      )}
    </div>
  )
}
