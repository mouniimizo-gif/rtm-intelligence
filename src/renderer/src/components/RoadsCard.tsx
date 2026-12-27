import { useCallback, useEffect, useState } from 'react'
import { AlertTriangle, CheckCircle2, RefreshCw, Route, X } from 'lucide-react'
import type { RoadStatus, RoadUpdatePhase } from '@shared/types'
import { formatBytes, formatDateTime } from '../lib/backupLabels'

const PHASES: Record<RoadUpdatePhase, string> = {
  download: 'Step 1 of 4: downloading the latest roads of Egypt',
  extract: 'Step 2 of 4: reading the roads (needs the most memory)',
  partition: 'Step 3 of 4: preparing the road network',
  customize: 'Step 4 of 4: calculating road distances',
  check: 'Checking the new roads'
}
const POLL_MS = 1500

/** Settings card: which road map is in use, and "Update roads". */
export function RoadsCard() {
  const [status, setStatus] = useState<RoadStatus | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [justUpdated, setJustUpdated] = useState(false)

  const apply = useCallback((res: Awaited<ReturnType<typeof window.rtm.roads.status>>) => {
    if (!res.ok) return setError(res.error.message)
    setError(null)
    setStatus(res.data)
  }, [])

  useEffect(() => {
    void window.rtm.roads.status().then(apply)
  }, [apply])

  const updating = Boolean(status?.update)
  useEffect(() => {
    if (!updating) return
    const before = status?.map?.updatedAt
    const timer = setInterval(() => {
      void window.rtm.roads.status().then((res) => {
        apply(res)
        if (res.ok && !res.data.update && res.data.map && res.data.map.updatedAt !== before) setJustUpdated(true)
      })
    }, POLL_MS)
    return () => clearInterval(timer)
    // eslint-disable-next-line react-hooks/exhaustive-deps -- restart only when an update starts or ends
  }, [updating, apply])

  async function start() {
    setJustUpdated(false)
    apply(await window.rtm.roads.update())
  }

  const lowMemory = status && status.freeMemoryBytes < status.neededMemoryBytes
  const percent = status?.update?.percent ?? null
  return (
    <section className="card roads-card" aria-label="Road distances">
      <header className="card-header"><h2><Route size={16} aria-hidden="true" /> Road distances</h2></header>
      {error && <div className="notice notice-error" role="alert"><AlertTriangle size={16} aria-hidden="true" /><span>{error}</span></div>}
      {justUpdated && (
        <div className="notice notice-success" role="status"><CheckCircle2 size={16} aria-hidden="true" />
          <span>Roads updated. Journey plans now show the new road km. To re-order visits in a draft, open it and choose Regenerate.</span>
        </div>
      )}
      {status?.lastError && !status.update && <div className="notice notice-error" role="alert"><AlertTriangle size={16} aria-hidden="true" /><span>{status.lastError}</span></div>}
      {!status ? <p className="muted">Loading…</p> : (
        <>
          {status.map ? (
            <dl className="details-list">
              <dt>Area</dt><dd>All Egypt</dd>
              <dt>Road data of</dt><dd>{status.map.dataDate ? formatDateTime(status.map.dataDate) : 'Unknown date'}</dd>
              <dt>Updated here</dt><dd>{formatDateTime(status.map.updatedAt)}</dd>
              <dt>Disk space</dt><dd>{formatBytes(status.map.sizeBytes)}</dd>
            </dl>
          ) : (
            <p className="muted">No roads yet: journey plans use straight-line km. Update roads to get real road km for all Egypt.</p>
          )}
          {!status.engineInstalled && (
            <div className="notice notice-warning" role="status"><AlertTriangle size={16} aria-hidden="true" />
              <span>The road engine is missing from this copy of the app. In the project folder run <code>npm run roads:engine</code>, then restart the app.</span>
            </div>
          )}
          {status.update ? (
            <div className="roads-progress" role="status">
              <span>{PHASES[status.update.phase]}{percent !== null ? ` (${percent}%)` : '…'}</span>
              <progress aria-label="Road update" {...(percent !== null ? { value: percent, max: 100 } : {})} />
              <span className="muted small">You can keep working. Leave the app open until this ends.</span>
              <button type="button" className="button button-small" onClick={() => void window.rtm.roads.cancelUpdate().then(apply)}><X size={13} aria-hidden="true" /> Cancel update</button>
            </div>
          ) : (
            <>
              {status.engineInstalled && lowMemory && (
                <p className="field-warning small">
                  This PC has {formatBytes(status.freeMemoryBytes)} of {formatBytes(status.totalMemoryBytes)} memory free. An update needs about {formatBytes(status.neededMemoryBytes)}: close other programs first.
                </p>
              )}
              <button type="button" className="button button-primary" onClick={() => void start()} disabled={!status.engineInstalled}>
                <RefreshCw size={15} aria-hidden="true" /> Update roads
              </button>
              <p className="muted small">Downloads about 200 MB, then works for several minutes. Once a month is enough. Outlet locations stay on this PC.</p>
            </>
          )}
          <p className="muted small">Road data © <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">OpenStreetMap contributors</a> (ODbL). Distances by car, without traffic.</p>
        </>
      )}
    </section>
  )
}
