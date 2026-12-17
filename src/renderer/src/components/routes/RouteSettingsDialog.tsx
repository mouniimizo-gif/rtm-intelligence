import { useState } from 'react'
import { ROUTE_FREQUENCIES, WEEKDAYS } from '@shared/constants'
import { routeSettingsSchema, type ClassKey, type RouteSettings } from '@shared/routeSchema'
import { Modal } from '../Modal'
import { frequencyLabel, parseLatLng } from '../../lib/routeLogic'

const CLASSES: { key: ClassKey; label: string }[] = [
  { key: 'A', label: 'Class A' },
  { key: 'B', label: 'Class B' },
  { key: 'C', label: 'Class C' },
  { key: 'none', label: 'Not classified' }
]

interface Props {
  title: string
  initial: RouteSettings
  /** false = view only (active or archived plan). */
  editable: boolean
  /** Shown above the form, e.g. that saving regenerates the plan. */
  intro?: string
  submitLabel: string
  /** Outlet clusters in the territory now (to explain the "keep clusters together" option); unknown = undefined. */
  clusterCount?: number
  onClose: () => void
  /** Returns an error message, or null when saved. */
  onSubmit?: (settings: RouteSettings) => Promise<string | null>
}

/** Journey plan settings: working days, visit frequency and duration by class, daily limits and the start point. */
export function RouteSettingsDialog({ title, initial, editable, intro, submitLabel, clusterCount, onClose, onSubmit }: Props) {
  const [s, setS] = useState<RouteSettings>(() => structuredClone(initial))
  const [startText, setStartText] = useState(initial.start ? `${initial.start.lat}, ${initial.start.lng}` : '')
  const [startLabel, setStartLabel] = useState(initial.start?.label ?? '')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const disabled = !editable || busy

  function toggleDay(day: number) {
    setS((x) => ({ ...x, workingDays: x.workingDays.includes(day) ? x.workingDays.filter((d) => d !== day) : [...x.workingDays, day] }))
  }

  async function submit() {
    let start: RouteSettings['start'] = null
    if (startText.trim()) {
      const p = parseLatLng(startText)
      if (!p) return setError('Start point: enter latitude, longitude, e.g. 30.0444, 31.2357')
      start = { ...p, label: startLabel }
    }
    const parsed = routeSettingsSchema.safeParse({ ...s, start, returnToStart: start ? s.returnToStart : false })
    if (!parsed.success) return setError(parsed.error.issues.map((i) => i.message).join('. '))
    if (!onSubmit) return
    setBusy(true)
    const err = await onSubmit(parsed.data)
    setBusy(false)
    setError(err)
  }

  return (
    <Modal title={title} onClose={onClose} width={640}
      footer={<>
        <button type="button" className="button" onClick={onClose}>{editable ? 'Cancel' : 'Close'}</button>
        {editable && <button type="submit" form="route-settings" className="button button-primary" disabled={busy}>{busy ? 'Working…' : submitLabel}</button>}
      </>}>
      <form id="route-settings" className="form-grid" noValidate onSubmit={(e) => { e.preventDefault(); void submit() }}>
        {intro && <p className="span-2 muted">{intro}</p>}
        {!editable && <p className="span-2 notice" role="note">This journey plan is fixed: create a new version to change its settings.</p>}
        {error && <div className="span-2 notice notice-error" role="alert">{error}</div>}

        <fieldset className="field span-2 route-days">
          <legend>Working days</legend>
          <div className="day-toggles">
            {WEEKDAYS.map((w) => (
              <label key={w.day} className="checkbox-row">
                <input type="checkbox" checked={s.workingDays.includes(w.day)} onChange={() => toggleDay(w.day)} disabled={disabled} aria-label={w.name} />
                {w.short}
              </label>
            ))}
          </div>
          <span className="field-hint">Each working day gets its own area of the territory (a beat).</span>
        </fieldset>

        <table className="data-table span-2 route-class-table">
          <thead>
            <tr><th>Customers</th><th>Visit frequency</th><th>Minutes per visit</th></tr>
          </thead>
          <tbody>
            {CLASSES.map((c) => (
              <tr key={c.key}>
                <td>{c.label}</td>
                <td>
                  <select className="select" aria-label={`Visit frequency ${c.label}`} value={s.frequency[c.key]} disabled={disabled}
                    onChange={(e) => setS((x) => ({ ...x, frequency: { ...x.frequency, [c.key]: Number(e.target.value) } }))}>
                    {ROUTE_FREQUENCIES.map((f) => <option key={f} value={f}>{frequencyLabel(f)}</option>)}
                  </select>
                </td>
                <td>
                  <input className="input" type="number" min={1} max={480} aria-label={`Minutes per visit ${c.label}`} value={s.visitMinutes[c.key]} disabled={disabled}
                    onChange={(e) => setS((x) => ({ ...x, visitMinutes: { ...x.visitMinutes, [c.key]: Math.round(Number(e.target.value)) } }))} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>

        <div className="field">
          <label htmlFor="rs-max">Max visits per day</label>
          <input id="rs-max" className="input" type="number" min={1} max={200} value={s.maxVisitsPerDay} disabled={disabled}
            onChange={(e) => setS((x) => ({ ...x, maxVisitsPerDay: Math.round(Number(e.target.value)) }))} />
        </div>
        <div className="field">
          <label htmlFor="rs-minutes">Visit time per day (minutes)</label>
          <input id="rs-minutes" className="input" type="number" min={30} max={1440} value={s.dayMinutes} disabled={disabled}
            onChange={(e) => setS((x) => ({ ...x, dayMinutes: Math.round(Number(e.target.value)) }))} />
          <span className="field-hint">Time at outlets only. Travel time is not estimated.</span>
        </div>

        <div className="field">
          <label htmlFor="rs-start">Start point (optional)</label>
          <input id="rs-start" className="input" value={startText} placeholder="Latitude, longitude e.g. 30.0444, 31.2357" disabled={disabled}
            onChange={(e) => setStartText(e.target.value)} />
          <span className="field-hint">Where the salesman starts the day (home or depot).</span>
        </div>
        <div className="field">
          <label htmlFor="rs-start-label">Start point name</label>
          <input id="rs-start-label" className="input" dir="auto" value={startLabel} maxLength={60} placeholder="e.g. Nasr City depot" disabled={disabled || !startText.trim()}
            onChange={(e) => setStartLabel(e.target.value)} />
        </div>
        <label className="checkbox-row span-2">
          <input type="checkbox" checked={s.returnToStart} disabled={disabled || !startText.trim()} onChange={(e) => setS((x) => ({ ...x, returnToStart: e.target.checked }))} />
          Count the way back to the start point in the day’s distance
        </label>
        <label className="checkbox-row span-2">
          <input type="checkbox" checked={s.includeProspects} disabled={disabled} onChange={(e) => setS((x) => ({ ...x, includeProspects: e.target.checked }))} />
          Also plan visits to prospects (active customers are always planned; inactive and closed ones never)
        </label>
        <label className="checkbox-row span-2">
          <input type="checkbox" checked={s.keepClustersTogether} disabled={disabled} onChange={(e) => setS((x) => ({ ...x, keepClustersTogether: e.target.checked }))} />
          <span>
            Keep each outlet cluster on the same day
            <span className="muted small" style={{ display: 'block' }}>
              Clusters are made in Outlet Clusters{clusterCount === 0 ? ' (this territory has none yet)' : clusterCount ? ` (this territory has ${clusterCount})` : ''}. A cluster with more
              visits or minutes than one day allows is split across consecutive days. Outlets not in a cluster are planned as usual.
            </span>
          </span>
        </label>
      </form>
    </Modal>
  )
}
