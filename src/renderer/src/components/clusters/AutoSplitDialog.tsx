import { useMemo, useState } from 'react'
import { CLUSTER_LIMITS } from '@shared/constants'
import { clusterSizeSchema } from '@shared/clusterSchema'
import type { ClusterCustomer, OutletCluster } from '@shared/types'
import { Modal } from '../Modal'
import { formatNumber } from '../../lib/format'
import { splitPreview } from '../../lib/clusterLogic'

/** Last choices, kept while the app is open. */
let lastChoice = { size: String(CLUSTER_LIMITS.defaultSize), includeProspects: false }

export interface AutoSplitRequest {
  targetSize: number
  mode: 'unclustered' | 'redo'
  includeProspects: boolean
}

export function AutoSplitDialog({ territoryCode, customers, clusters, onClose, onSubmit }: {
  territoryCode: string
  customers: ClusterCustomer[]
  clusters: OutletCluster[]
  onClose: () => void
  onSubmit: (req: AutoSplitRequest) => Promise<string | null>
}) {
  const unlocked = clusters.filter((k) => !k.locked)
  const locked = clusters.filter((k) => k.locked)
  const [size, setSize] = useState(lastChoice.size)
  const [includeProspects, setIncludeProspects] = useState(lastChoice.includeProspects)
  const [mode, setMode] = useState<'unclustered' | 'redo'>('unclustered')
  const [confirmRedo, setConfirmRedo] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const parsed = clusterSizeSchema.safeParse(size.trim() === '' ? NaN : Number(size))
  const sizeError = parsed.success ? null : parsed.error.issues[0]?.message ?? 'Enter a number'

  // Outlets the split will place.
  const count = useMemo(() => {
    const lockedIds = new Set(locked.map((k) => k.id))
    return customers.filter((c) => {
      if (!c.inScope) return false
      if (c.status !== 'active' && !(includeProspects && c.status === 'prospect')) return false
      if (mode === 'unclustered') return c.clusterId === null
      return c.clusterId === null || !lockedIds.has(c.clusterId)
    }).length
  }, [customers, locked, includeProspects, mode])
  const preview = parsed.success ? splitPreview(count, parsed.data) : null
  const needsConfirm = mode === 'redo' && unlocked.length > 0

  async function submit() {
    if (!parsed.success) return
    if (needsConfirm && !confirmRedo) {
      setError('Tick the box to confirm that the unlocked clusters are replaced.')
      return
    }
    lastChoice = { size, includeProspects }
    setBusy(true)
    setError(await onSubmit({ targetSize: parsed.data, mode, includeProspects }))
    setBusy(false)
  }

  return (
    <Modal title={`Split ${territoryCode} automatically`} onClose={onClose} width={520}
      footer={<>
        <button type="button" className="button" onClick={onClose}>Cancel</button>
        <button type="button" className="button button-primary" onClick={() => void submit()} disabled={busy || !parsed.success || count === 0}>
          {busy ? 'Splitting…' : mode === 'redo' ? 'Redo the split' : 'Split'}
        </button>
      </>}>
      <p className="muted">Nearby outlets are grouped into compact clusters using straight-line distance. Sizes are kept as even as possible and never above the number you choose.</p>
      <div className="field">
        <label htmlFor="cluster-size">Outlets per cluster (at most)</label>
        <input id="cluster-size" className="input input-narrow" type="number" inputMode="numeric" min={CLUSTER_LIMITS.minSize} max={CLUSTER_LIMITS.maxSize} step={1}
          value={size} onChange={(e) => setSize(e.target.value)} aria-invalid={sizeError ? true : undefined} />
        {sizeError ? <span className="field-error">{sizeError}</span> : <span className="muted small">Any number from {CLUSTER_LIMITS.minSize} to {CLUSTER_LIMITS.maxSize}; you can split again later with another size.</span>}
      </div>

      <fieldset className="field radio-group">
        <legend>Which outlets</legend>
        <label className="checkbox-row">
          <input type="radio" name="split-mode" checked={mode === 'unclustered'} onChange={() => setMode('unclustered')} />
          <span>Only outlets that are not in a cluster yet <span className="muted small">(existing clusters do not change)</span></span>
        </label>
        <label className="checkbox-row">
          <input type="radio" name="split-mode" checked={mode === 'redo'} onChange={() => setMode('redo')} disabled={clusters.length === 0} />
          <span>Redo the split: replace the {formatNumber(unlocked.length)} clusters that are not locked{locked.length ? <> and keep the {formatNumber(locked.length)} locked ones</> : null}</span>
        </label>
      </fieldset>

      <label className="checkbox-row">
        <input type="checkbox" checked={includeProspects} onChange={(e) => setIncludeProspects(e.target.checked)} />
        Also put prospects into clusters
      </label>

      {preview && (
        <p className="notice" role="status">
          {count === 0
            ? 'No outlets to place.'
            : <>{formatNumber(count)} outlets → {formatNumber(preview.clusters)} clusters of {preview.smallest === preview.largest ? preview.largest : `${preview.smallest}–${preview.largest}`} outlets.</>}
        </p>
      )}
      {needsConfirm && (
        <label className="checkbox-row">
          <input type="checkbox" checked={confirmRedo} onChange={(e) => setConfirmRedo(e.target.checked)} />
          <span>I understand that the {formatNumber(unlocked.length)} unlocked clusters (with their names and colours) are replaced. A backup of the database is taken first.</span>
        </label>
      )}
      {error && <p className="field-error" role="alert">{error}</p>}
    </Modal>
  )
}
