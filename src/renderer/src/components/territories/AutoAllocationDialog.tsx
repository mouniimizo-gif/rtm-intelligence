import { useEffect, useState } from 'react'
import { ALLOCATION_BALANCE, ALLOCATION_BALANCE_LABELS, ALLOCATION_LIMITS, ROUTE_FREQUENCIES } from '@shared/constants'
import { autoAllocationSchema, DEFAULT_ALLOCATION_SETTINGS, type AutoAllocationSettings } from '@shared/allocationSchema'
import type { ClassKey } from '@shared/routeSchema'
import type { AllocationInfo, AutoAllocationResult } from '@shared/types'
import { Modal } from '../Modal'
import { formatNumber } from '../../lib/format'
import { frequencyLabel } from '../../lib/routeLogic'
import { defaultAllocationName, formatDeviation, formatLoad, LOAD_HEADING } from '../../lib/allocationLogic'

const CLASSES: { key: ClassKey; label: string }[] = [
  { key: 'A', label: 'Class A' },
  { key: 'B', label: 'Class B' },
  { key: 'C', label: 'Class C' },
  { key: 'none', label: 'Not classified' }
]

interface Props {
  onClose: () => void
  /** Called after a draft was created; the page selects it. */
  onCreated: (result: AutoAllocationResult) => void
}

type Form = Omit<AutoAllocationSettings, 'territoryCount'> & { territoryCount: string }

/**
 * Auto Allocation: number of territories and what to balance → a NEW draft plan. The result is
 * shown here (balance per territory); the person reviews and edits the draft, then activates it.
 */
export function AutoAllocationDialog({ onClose, onCreated }: Props) {
  const [info, setInfo] = useState<AllocationInfo | null>(null)
  const [form, setForm] = useState<Form>(() => ({ ...structuredClone(DEFAULT_ALLOCATION_SETTINGS), planName: defaultAllocationName(), territoryCount: '5' }))
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState<AutoAllocationResult | null>(null)

  useEffect(() => {
    void window.rtm.allocation.info().then((res) => {
      if (!res.ok) return setError(res.error.message)
      const i = res.data
      setInfo(i)
      setForm((f) => ({
        ...f,
        territoryCount: String(Math.max(ALLOCATION_LIMITS.minTerritories, i.activePlan?.territoryCount ?? 5)),
        frequency: { ...i.suggestedFrequency },
        visitMinutes: { ...i.suggestedVisitMinutes },
        keepFromActivePlan: i.activePlan !== null
      }))
    })
  }, [])

  const count = Number(form.territoryCount)
  const disabled = busy || info === null

  async function submit() {
    const parsed = autoAllocationSchema.safeParse({ ...form, territoryCount: count, keepFromActivePlan: form.keepFromActivePlan && info?.activePlan != null })
    if (!parsed.success) return setError(parsed.error.issues.map((i) => i.message).join('. '))
    if (info && parsed.data.territoryCount > info.locations) {
      return setError(`There are only ${formatNumber(info.locations)} distinct outlet locations. Choose at most that many territories.`)
    }
    setError(null)
    setBusy(true)
    const res = await window.rtm.allocation.generate(parsed.data)
    setBusy(false)
    if (!res.ok) return setError(res.error.message)
    setResult(res.data)
    onCreated(res.data)
  }

  if (result) {
    const r = result
    return (
      <Modal title="Draft plan created" onClose={onClose} width={760}
        footer={<button type="button" className="button button-primary" onClick={onClose}>Review on the map</button>}>
        <div className="allocation-result">
          <p>
            <strong>{r.plan.name}</strong> was saved as a <strong>draft</strong> with {r.territories.length} territories
            from {formatNumber(r.outlets)} outlets ({(r.durationMs / 1000).toFixed(1)} s). Nothing is live yet: review the shapes,
            set or check the salesman of each territory, then activate the plan.
          </p>
          <ul className="column-list">
            <li>Balanced by {ALLOCATION_BALANCE_LABELS[r.balanceBy].toLowerCase()}: average {formatLoad(r.balanceBy, r.targetLoad)} per territory, largest gap {formatDeviation(r.maxDeviationPct).replace('+', '')}.</li>
            {(r.pinsKept > 0 || r.pinsDropped > 0) && (
              <li>{formatNumber(r.pinsKept)} key-account pin{r.pinsKept === 1 ? '' : 's'} kept{r.pinsDropped > 0 ? `, ${formatNumber(r.pinsDropped)} not carried over (their territory has no successor, or the outlet is closed / has no coordinates)` : ''}.</li>
            )}
            <li className="muted">All km are straight-line estimates, not road distances or travel times. <em>Est. km / 4 weeks</em> = visits × distance to the nearest other outlet; <em>Avg / Max km</em> = distance from the territory’s centre.</li>
          </ul>
          <div className="table-scroll allocation-table">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Code</th><th>Salesman</th><th className="num">Outlets</th><th className="num">{LOAD_HEADING[r.balanceBy]}</th>
                  <th className="num">vs average</th>{r.balanceBy !== 'distance' && <th className="num">Est. km / 4 weeks</th>}
                  <th className="num">Avg km</th><th className="num">Max km</th><th>Most outlets from</th>
                </tr>
              </thead>
              <tbody>
                {r.territories.map((t) => (
                  <tr key={t.territoryId}>
                    <td>{t.code}</td>
                    <td>{t.ownerName ?? <span className="muted">Not set</span>}</td>
                    <td className="num">{formatNumber(t.outlets)}</td>
                    <td className="num">{formatLoad(r.balanceBy, t.load)}</td>
                    <td className="num">{formatDeviation(t.deviationPct)}</td>
                    {r.balanceBy !== 'distance' && <td className="num">{formatLoad('distance', t.travelKm)}</td>}
                    <td className="num">{t.meanKm.toFixed(1)}</td>
                    <td className="num">{t.maxKm.toFixed(1)}</td>
                    <td>{t.takenOverFrom ?? <span className="muted">—</span>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </Modal>
    )
  }

  const perTerritory = info && count > 0 ? Math.round(info.outlets / count) : null
  return (
    <Modal title="Auto allocate territories" onClose={onClose} width={680}
      footer={<>
        <button type="button" className="button" onClick={onClose}>Cancel</button>
        <button type="submit" form="auto-allocation" className="button button-primary" disabled={disabled || (info?.outlets ?? 0) === 0}>
          {busy ? 'Allocating…' : 'Create draft plan'}
        </button>
      </>}>
      <form id="auto-allocation" className="form-grid" noValidate onSubmit={(e) => { e.preventDefault(); void submit() }}>
        <p className="span-2 muted">
          Splits your outlets into compact, balanced territories and saves them as a <strong>new draft plan</strong>.
          The active plan and your other drafts are not changed. You review and adjust the draft, then activate it yourself.
        </p>
        {info && (
          <p className="span-2 allocation-scope">
            {formatNumber(info.outlets)} outlets with coordinates ({formatNumber(info.active)} active, {formatNumber(info.prospects)} prospects,
            {' '}{formatNumber(info.inactive)} inactive) at {formatNumber(info.locations)} locations.
            {info.withoutCoordinates > 0 && <> {formatNumber(info.withoutCoordinates)} outlets have no coordinates and cannot be allocated.</>}
          </p>
        )}
        {info && info.outlets === 0 && <div className="span-2 notice notice-warning" role="status">No outlets with coordinates yet. Import customers with latitude/longitude first.</div>}
        {error && <div className="span-2 notice notice-error" role="alert">{error}</div>}

        <div className="field">
          <label htmlFor="aa-count">Number of territories (salesmen) <span className="required">*</span></label>
          <input id="aa-count" className="input" type="number" min={ALLOCATION_LIMITS.minTerritories} max={ALLOCATION_LIMITS.maxTerritories}
            value={form.territoryCount} disabled={disabled} onChange={(e) => setForm((f) => ({ ...f, territoryCount: e.target.value }))} />
          {perTerritory !== null && <span className="field-hint">About {formatNumber(perTerritory)} outlets per territory.</span>}
        </div>
        <div className="field">
          <label htmlFor="aa-name">New draft plan name <span className="required">*</span></label>
          <input id="aa-name" className="input" dir="auto" maxLength={80} value={form.planName} disabled={disabled}
            onChange={(e) => setForm((f) => ({ ...f, planName: e.target.value }))} />
        </div>

        <div className="field">
          <label htmlFor="aa-balance">Balance by</label>
          <select id="aa-balance" className="select" value={form.balanceBy} disabled={disabled}
            onChange={(e) => setForm((f) => ({ ...f, balanceBy: e.target.value as Form['balanceBy'] }))}>
            {ALLOCATION_BALANCE.map((b) => <option key={b} value={b}>{ALLOCATION_BALANCE_LABELS[b]}</option>)}
          </select>
          {form.balanceBy === 'distance' && (
            <span className="field-hint">Each salesman drives about the same straight-line km between outlets per 4 weeks (visits × distance to the nearest outlet). Rural territories get fewer outlets. Not road km.</span>
          )}
          {form.balanceBy === 'potential' && info && info.withPotential < info.outlets && (
            <span className="field-hint">{formatNumber(info.outlets - info.withPotential)} outlets have no potential score and count as 0.</span>
          )}
        </div>
        <div className="field">
          <label htmlFor="aa-tol">Allowed difference from the average (%)</label>
          <input id="aa-tol" className="input" type="number" min={ALLOCATION_LIMITS.minTolerancePct} max={ALLOCATION_LIMITS.maxTolerancePct}
            value={form.tolerancePct} disabled={disabled} onChange={(e) => setForm((f) => ({ ...f, tolerancePct: Math.round(Number(e.target.value)) }))} />
          <span className="field-hint">Smaller = more even, but shapes can get less compact.</span>
        </div>

        {(form.balanceBy === 'workload' || form.balanceBy === 'distance') && (
          <table className="data-table span-2 route-class-table">
            <thead>
              <tr><th>Customers</th><th>Visit frequency</th>{form.balanceBy === 'workload' && <th>Minutes per visit</th>}</tr>
            </thead>
            <tbody>
              {CLASSES.map((c) => (
                <tr key={c.key}>
                  <td>{c.label}</td>
                  <td>
                    <select className="select" aria-label={`Visit frequency ${c.label}`} value={form.frequency[c.key]} disabled={disabled}
                      onChange={(e) => setForm((f) => ({ ...f, frequency: { ...f.frequency, [c.key]: Number(e.target.value) } }))}>
                      {ROUTE_FREQUENCIES.map((x) => <option key={x} value={x}>{frequencyLabel(x)}</option>)}
                    </select>
                  </td>
                  {form.balanceBy === 'workload' && (
                    <td>
                      <input className="input" type="number" min={1} max={480} aria-label={`Minutes per visit ${c.label}`} value={form.visitMinutes[c.key]} disabled={disabled}
                        onChange={(e) => setForm((f) => ({ ...f, visitMinutes: { ...f.visitMinutes, [c.key]: Math.round(Number(e.target.value)) } }))} />
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        )}

        <label className="checkbox-row span-2">
          <input type="checkbox" checked={form.includeProspects} disabled={disabled} onChange={(e) => setForm((f) => ({ ...f, includeProspects: e.target.checked }))} />
          Count prospects in the balance (active outlets always count; inactive ones are placed but not counted)
        </label>
        <label className="checkbox-row span-2">
          <input type="checkbox" checked={form.keepFromActivePlan && info?.activePlan != null} disabled={disabled || !info?.activePlan}
            onChange={(e) => setForm((f) => ({ ...f, keepFromActivePlan: e.target.checked }))} />
          {info?.activePlan
            ? <>Keep salesmen and key-account pins from the active plan “{info.activePlan.name} v{info.activePlan.version}” ({formatNumber(info.activePlan.owners)} salesmen, {formatNumber(info.activePlan.pins)} pins). Each new territory takes the salesman of the current territory it shares most outlets with.</>
            : <>Keep salesmen and key-account pins from the active plan (there is no active plan yet)</>}
        </label>
        {form.keepFromActivePlan && info?.activePlan && count > 0 && count < info.activePlan.territoryCount && (
          <p className="span-2 field-hint">The active plan has {info.activePlan.territoryCount} territories. With {count}, some current territories get no successor; their pins are not carried over.</p>
        )}
      </form>
    </Modal>
  )
}
