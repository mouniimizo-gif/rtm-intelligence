import { useState, type FormEvent } from 'react'
import { AlertTriangle } from 'lucide-react'
import type { BoundaryImportResult, BoundaryKind } from '@shared/types'
import { Modal } from '../Modal'

interface Props {
  onClose: () => void
  onImported: (result: BoundaryImportResult) => void
}

/**
 * Imports a governorate / district boundary layer from a GeoJSON file. The app ships no
 * boundary data; the user supplies a dataset they are allowed to use and records its source.
 */
export function BoundaryImportDialog({ onClose, onImported }: Props) {
  const [name, setName] = useState('')
  const [kind, setKind] = useState<BoundaryKind>('governorate')
  const [sourceNote, setSourceNote] = useState('')
  const [confirmed, setConfirmed] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  async function submit(e: FormEvent) {
    e.preventDefault()
    setError(null)
    if (!name.trim()) return setError('Enter a layer name.')
    if (sourceNote.trim().length < 3) return setError('Enter where the data comes from and its licence.')
    if (!confirmed) return setError('Confirm that you are allowed to use this boundary data.')
    setBusy(true)
    const res = await window.rtm.boundaries.importFile({ name: name.trim(), kind, sourceNote: sourceNote.trim() })
    setBusy(false)
    if (!res.ok) setError(res.error.message)
    else if (res.data) onImported(res.data)
  }

  return (
    <Modal title="Import boundary layer" onClose={onClose} width={620}
      footer={<>
        <button type="button" className="button" onClick={onClose}>Cancel</button>
        <button type="submit" form="boundary-import" className="button button-primary" disabled={busy}>{busy ? 'Reading file…' : 'Choose GeoJSON file…'}</button>
      </>}>
      <form id="boundary-import" className="form-grid" onSubmit={(e) => void submit(e)} noValidate>
        <p className="span-2 muted">
          RTM Intelligence does not include administrative boundaries. Import a GeoJSON file (WGS84 / EPSG:4326) of polygons
          from a source you are licensed to use, for example your company GIS team or an open dataset whose licence allows internal use.
        </p>
        <div className="field">
          <label htmlFor="bi-name">Layer name <span className="required">*</span></label>
          <input id="bi-name" className="input" value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Governorates 2026" />
        </div>
        <div className="field">
          <label htmlFor="bi-kind">Layer type</label>
          <select id="bi-kind" className="select" value={kind} onChange={(e) => setKind(e.target.value as BoundaryKind)}>
            <option value="governorate">Governorates</option>
            <option value="district">Districts</option>
            <option value="other">Other areas</option>
          </select>
        </div>
        <div className="field span-2">
          <label htmlFor="bi-source">Source and licence <span className="required">*</span></label>
          <input id="bi-source" className="input" value={sourceNote} onChange={(e) => setSourceNote(e.target.value)}
            placeholder="e.g. Company GIS team, internal use · or dataset name + licence" />
          <span className="field-hint">Shown in the map attribution.</span>
        </div>
        <label className="span-2 checkbox-row">
          <input type="checkbox" checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} />
          I confirm we are allowed to use this boundary data for internal work.
        </label>
        {error && <div className="notice notice-error span-2" role="alert"><AlertTriangle size={16} aria-hidden="true" /><span>{error}</span></div>}
      </form>
    </Modal>
  )
}
