import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { AlertTriangle, CheckCircle2, Download, FileSpreadsheet, FileWarning, Upload, Info } from 'lucide-react'
import { IMPORT_COLUMNS, IMPORT_LIMITS } from '@shared/importColumns'
import type { DuplicateMode, ImportBatch, ImportPreview, ImportResult } from '@shared/types'
import { formatNumber } from '../lib/format'

type Notice = { kind: 'success' | 'error'; text: string } | null

export function ImportExportPage() {
  const [preview, setPreview] = useState<ImportPreview | null>(null)
  const [mode, setMode] = useState<DuplicateMode>('skip')
  const [busy, setBusy] = useState<null | 'reading' | 'importing'>(null)
  const [result, setResult] = useState<ImportResult | null>(null)
  const [notice, setNotice] = useState<Notice>(null)
  const [batches, setBatches] = useState<ImportBatch[]>([])
  const [issueFilter, setIssueFilter] = useState<'all' | 'error' | 'warning'>('all')

  const loadBatches = async () => {
    const res = await window.rtm.import.listBatches()
    if (res.ok) setBatches(res.data)
  }
  useEffect(() => {
    void loadBatches()
  }, [])

  async function saveTemplate() {
    setNotice(null)
    const res = await window.rtm.import.saveTemplate()
    if (!res.ok) setNotice({ kind: 'error', text: res.error.message })
    else if (!res.data.cancelled) setNotice({ kind: 'success', text: `Template saved to ${res.data.filePath}` })
  }

  async function chooseFile() {
    setNotice(null)
    setResult(null)
    setBusy('reading')
    try {
      const res = await window.rtm.import.preview()
      if (!res.ok) setNotice({ kind: 'error', text: res.error.message })
      else if (res.data) {
        if (preview) void window.rtm.import.discard(preview.token)
        setPreview(res.data)
        setMode('skip')
        setIssueFilter('all')
      }
    } finally {
      setBusy(null)
    }
  }

  async function commit() {
    if (!preview) return
    setNotice(null)
    setBusy('importing')
    try {
      const res = await window.rtm.import.commit({ token: preview.token, duplicateMode: mode })
      if (res.ok) {
        setResult(res.data)
        void loadBatches()
      } else setNotice({ kind: 'error', text: res.error.message })
    } finally {
      setBusy(null)
    }
  }

  async function saveErrorReport() {
    if (!preview) return
    const res = await window.rtm.import.saveErrorReport(preview.token)
    if (!res.ok) setNotice({ kind: 'error', text: res.error.message })
    else if (!res.data.cancelled) setNotice({ kind: 'success', text: `Error report saved to ${res.data.filePath} (${formatNumber(res.data.rowCount)} rows to fix)` })
  }

  function reset() {
    if (preview) void window.rtm.import.discard(preview.token)
    setPreview(null)
    setResult(null)
    setNotice(null)
  }

  async function exportAll() {
    setNotice(null)
    const res = await window.rtm.customers.exportToExcel({})
    if (!res.ok) setNotice({ kind: 'error', text: res.error.message })
    else if (!res.data.cancelled) setNotice({ kind: 'success', text: `Exported ${formatNumber(res.data.rowCount)} customers to ${res.data.filePath}` })
  }

  const toImport = preview ? preview.newRows + (mode === 'update' ? preview.existingRows : 0) : 0
  const shownIssues = preview?.issues.filter((i) => issueFilter === 'all' || i.severity === issueFilter) ?? []

  return (
    <div className="page">
      {notice && (
        <div className={`notice ${notice.kind === 'success' ? 'notice-success' : 'notice-error'}`} role={notice.kind === 'error' ? 'alert' : 'status'}>
          {notice.kind === 'success' ? <CheckCircle2 size={16} aria-hidden="true" /> : <AlertTriangle size={16} aria-hidden="true" />}
          <span style={{ flex: 1 }}>{notice.text}</span>
        </div>
      )}

      <div className="import-grid">
        <div className="page">
          {/* Step 1 + 2: template and file */}
          <section className="card">
            <div className="step-title"><span className="step-number">1</span> Prepare your Excel file</div>
            <p className="muted">
              Download the template, fill one row per outlet and save it as .xlsx. Files exported from this app can also be
              edited and imported again.
            </p>
            <div className="step-actions">
              <button type="button" className="button" onClick={() => void saveTemplate()}><Download size={15} aria-hidden="true" /> Download template</button>
            </div>
            <details style={{ marginTop: 12 }}>
              <summary className="muted" style={{ cursor: 'pointer' }}>Columns ({IMPORT_COLUMNS.filter((c) => c.required).length} required)</summary>
              <ul className="column-list">
                {IMPORT_COLUMNS.map((c) => (
                  <li key={c.key}><strong>{c.header}</strong>{c.required && ' (required)'} – {c.description}</li>
                ))}
              </ul>
            </details>
          </section>

          <section className="card">
            <div className="step-title"><span className="step-number">2</span> Check the file</div>
            <p className="muted">
              The file is read and validated first. Nothing is saved until you confirm. Up to {formatNumber(IMPORT_LIMITS.maxRows)} rows per file.
            </p>
            <div className="step-actions">
              <button type="button" className="button button-primary" onClick={() => void chooseFile()} disabled={busy !== null}>
                <Upload size={15} aria-hidden="true" /> {busy === 'reading' ? 'Reading file…' : preview ? 'Choose another file' : 'Choose Excel file'}
              </button>
              {preview && !result && <button type="button" className="button" onClick={reset}>Cancel import</button>}
            </div>
          </section>

          {preview && !result && (
            <section className="card" aria-label="Import preview">
              <div className="step-title"><span className="step-number">3</span> Review and import</div>
              <p className="muted"><FileSpreadsheet size={14} aria-hidden="true" /> {preview.fileName} · sheet “{preview.sheetName}”</p>
              <div className="preview-stats">
                <div className="preview-stat"><div className="value">{formatNumber(preview.totalRows)}</div><div className="label">Rows found</div></div>
                <div className="preview-stat"><div className="value">{formatNumber(preview.newRows)}</div><div className="label">New customers</div></div>
                <div className="preview-stat"><div className="value">{formatNumber(preview.existingRows)}</div><div className="label">Already in the app</div></div>
                <div className="preview-stat error"><div className="value">{formatNumber(preview.errorRows)}</div><div className="label">Rows with errors</div></div>
                <div className="preview-stat warning"><div className="value">{formatNumber(preview.warningRows)}</div><div className="label">Rows with warnings</div></div>
              </div>

              {preview.ignoredColumns.length > 0 && (
                <div className="notice" style={{ marginBottom: 10 }}><Info size={16} aria-hidden="true" /> Columns not recognised (ignored): {preview.ignoredColumns.join(', ')}</div>
              )}
              {preview.errorRows > 0 && (
                <div className="notice notice-error" style={{ marginBottom: 10 }}>
                  <FileWarning size={16} aria-hidden="true" />
                  <span style={{ flex: 1 }}>
                    {formatNumber(preview.errorRows)} row{preview.errorRows === 1 ? '' : 's'} will <strong>not</strong> be imported. Download the error
                    report, fix those rows and import the report file again.
                  </span>
                  <button type="button" className="button button-small" onClick={() => void saveErrorReport()}>Download error report</button>
                </div>
              )}

              {preview.existingRows > 0 && (
                <fieldset className="radio-group" style={{ border: 0, padding: 0 }}>
                  <legend style={{ fontWeight: 600, marginBottom: 6 }}>{preview.existingRows === 1 ? '1 customer code already exists' : `${formatNumber(preview.existingRows)} customer codes already exist`} in the app. What should happen to {preview.existingRows === 1 ? 'it' : 'them'}?</legend>
                  <label>
                    <input type="radio" name="dup" checked={mode === 'skip'} onChange={() => setMode('skip')} />
                    <span><strong>Skip</strong> – keep the data already in the app unchanged (recommended).</span>
                  </label>
                  <label>
                    <input type="radio" name="dup" checked={mode === 'update'} onChange={() => setMode('update')} />
                    <span><strong>Update</strong> with the values in the file. Empty cells keep the current values.</span>
                  </label>
                </fieldset>
              )}

              <div className="step-actions">
                <button type="button" className="button button-primary" onClick={() => void commit()} disabled={busy !== null || toImport === 0}>
                  {busy === 'importing' ? 'Importing…' : `Import ${formatNumber(toImport)} customer${toImport === 1 ? '' : 's'}`}
                </button>
                <span className="field-hint" style={{ alignSelf: 'center' }}>A backup of your database is made automatically first.</span>
              </div>

              {preview.totalIssues > 0 && (
                <>
                  <h3 style={{ fontSize: 14, marginTop: 18 }}>
                    Issues{' '}
                    <select className="select" aria-label="Show issues" value={issueFilter} onChange={(e) => setIssueFilter(e.target.value as typeof issueFilter)} style={{ marginLeft: 8 }}>
                      <option value="all">All</option>
                      <option value="error">Errors only</option>
                      <option value="warning">Warnings only</option>
                    </select>
                  </h3>
                  {preview.totalIssues > preview.issues.length && (
                    <p className="field-hint">Showing the first {formatNumber(preview.issues.length)} of {formatNumber(preview.totalIssues)} issues. The error report lists them all.</p>
                  )}
                  <div className="subtable">
                    <table className="data-table">
                      <thead><tr><th>Row</th><th>Type</th><th>Column</th><th>Message</th></tr></thead>
                      <tbody>
                        {shownIssues.map((i, idx) => (
                          <tr key={idx}>
                            <td className="num">{i.row}</td>
                            <td><span className={`chip chip-${i.severity}`}>{i.severity === 'error' ? 'Error' : 'Warning'}</span></td>
                            <td>{i.column ?? ''}</td>
                            <td className="wrap" dir="auto">{i.message}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </>
              )}

              <h3 style={{ fontSize: 14, marginTop: 18 }}>First {Math.min(preview.sample.length, preview.totalRows)} rows</h3>
              <div className="subtable">
                <table className="data-table">
                  <thead><tr><th>Row</th><th>Result</th><th>Code</th><th>Name</th><th>Type</th><th>Class</th><th>Governorate</th><th>District</th><th>Coordinates</th></tr></thead>
                  <tbody>
                    {preview.sample.map((r) => (
                      <tr key={r.row}>
                        <td className="num">{r.row}</td>
                        <td>
                          <span className={`chip chip-${r.action}`}>{r.action === 'new' ? 'New' : r.action === 'existing' ? (mode === 'update' ? 'Update' : 'Skip') : 'Error'}</span>
                          {r.hasWarning && r.action !== 'error' && <> <span className="chip chip-warning">Warning</span></>}
                        </td>
                        <td>{r.customerCode}</td>
                        <td dir="auto">{r.name}</td>
                        <td>{r.customerType}</td>
                        <td>{r.classification}</td>
                        <td dir="auto">{r.governorate}</td>
                        <td dir="auto">{r.district}</td>
                        <td>{r.latitude !== null ? `${r.latitude}, ${r.longitude}` : ''}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          )}

          {result && (
            <section className="card" aria-label="Import result">
              <div className="notice notice-success"><CheckCircle2 size={16} aria-hidden="true" /> <strong>Import complete.</strong></div>
              <div className="preview-stats">
                <div className="preview-stat"><div className="value">{formatNumber(result.inserted)}</div><div className="label">Added</div></div>
                <div className="preview-stat"><div className="value">{formatNumber(result.updated)}</div><div className="label">Updated</div></div>
                <div className="preview-stat"><div className="value">{formatNumber(result.skippedExisting)}</div><div className="label">Skipped (already existed)</div></div>
                <div className="preview-stat error"><div className="value">{formatNumber(result.errorRows)}</div><div className="label">Not imported (errors)</div></div>
              </div>
              <p className="field-hint">Backup taken before the import: {result.backupFileName}</p>
              <div className="step-actions">
                <Link className="button button-primary" to="/customers">View customers</Link>
                {result.errorRows > 0 && <button type="button" className="button" onClick={() => void saveErrorReport()}>Download error report</button>}
                <button type="button" className="button" onClick={reset}>Import another file</button>
              </div>
            </section>
          )}
        </div>

        <div className="page">
          <section className="card">
            <div className="step-title"><Download size={16} aria-hidden="true" /> Export</div>
            <p className="muted">Save all customers to Excel. To export a filtered list, use Export on the Customers screen.</p>
            <div className="step-actions">
              <button type="button" className="button" onClick={() => void exportAll()}>Export all customers</button>
            </div>
          </section>
          <section className="card">
            <div className="step-title">Recent imports</div>
            {batches.length === 0 ? (
              <p className="empty">No imports yet.</p>
            ) : (
              <ul className="history-list">
                {batches.map((b) => (
                  <li key={b.id}>
                    <div><strong>{b.fileName}</strong></div>
                    <div className="field-hint">
                      {new Date(b.importedAt).toLocaleString('en-GB')} · {formatNumber(b.inserted)} added · {formatNumber(b.updated)} updated ·{' '}
                      {formatNumber(b.skippedExisting)} skipped · {formatNumber(b.errorRows)} errors
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>
      </div>
    </div>
  )
}
