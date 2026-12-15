import { useState, type FormEvent } from 'react'
import { TERRITORY_COLORS, TERRITORY_LIMITS } from '@shared/constants'
import { territoryAttributesSchema, type TerritoryAttributesInput } from '@shared/territorySchema'
import type { PlanStatus } from '@shared/constants'
import { Modal } from '../Modal'

interface Props {
  title: string
  initial: TerritoryAttributesInput
  planStatus: PlanStatus
  /** Shown above the form, e.g. what the shape contains. */
  intro?: string
  onClose: () => void
  /** Returns an error message to show, or null when saved. */
  onSubmit: (values: TerritoryAttributesInput) => Promise<string | null>
}

type Errors = Partial<Record<keyof TerritoryAttributesInput, string>>

/** Territory attributes: code, name, salesman / owner, colour and notes. */
export function TerritoryFormDialog({ title, initial, planStatus, intro, onClose, onSubmit }: Props) {
  const [values, setValues] = useState<TerritoryAttributesInput>(initial)
  const [errors, setErrors] = useState<Errors>({})
  const [formError, setFormError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const codeLocked = planStatus !== 'draft'

  const set = <K extends keyof TerritoryAttributesInput>(key: K, value: TerritoryAttributesInput[K]) => setValues((v) => ({ ...v, [key]: value }))

  async function submit(e: FormEvent) {
    e.preventDefault()
    setFormError(null)
    const parsed = territoryAttributesSchema.safeParse(values)
    if (!parsed.success) {
      const next: Errors = {}
      for (const issue of parsed.error.issues) {
        const key = issue.path[0] as keyof TerritoryAttributesInput
        if (key && !next[key]) next[key] = issue.message
      }
      return setErrors(next)
    }
    setErrors({})
    setBusy(true)
    const error = await onSubmit(values)
    setBusy(false)
    if (error) setFormError(error)
  }

  return (
    <Modal title={title} onClose={onClose} width={560}
      footer={<>
        <button type="button" className="button" onClick={onClose}>Cancel</button>
        <button type="submit" form="territory-form" className="button button-primary" disabled={busy}>{busy ? 'Saving…' : 'Save territory'}</button>
      </>}>
      <form id="territory-form" className="form-grid" onSubmit={(e) => void submit(e)} noValidate>
        {intro && <p className="span-2 muted">{intro}</p>}
        {formError && <div className="span-2 notice notice-error" role="alert">{formError}</div>}
        <div className="field">
          <label htmlFor="tf-code">Code <span className="required">*</span></label>
          <input id="tf-code" className="input" value={values.code} maxLength={TERRITORY_LIMITS.code} disabled={codeLocked}
            onChange={(e) => set('code', e.target.value)} aria-invalid={!!errors.code} />
          {errors.code ? <span className="field-error">{errors.code}</span> : codeLocked && <span className="field-hint">The code is fixed in the active plan.</span>}
        </div>
        <div className="field">
          <label htmlFor="tf-name">Name <span className="required">*</span></label>
          <input id="tf-name" className="input" dir="auto" value={values.name} maxLength={TERRITORY_LIMITS.name}
            onChange={(e) => set('name', e.target.value)} aria-invalid={!!errors.name} />
          {errors.name && <span className="field-error">{errors.name}</span>}
        </div>
        <div className="field">
          <label htmlFor="tf-owner">Salesman / owner</label>
          <input id="tf-owner" className="input" dir="auto" value={values.ownerName ?? ''} maxLength={TERRITORY_LIMITS.ownerName}
            onChange={(e) => set('ownerName', e.target.value)} placeholder="e.g. Brand Ambassador name" />
          {errors.ownerName && <span className="field-error">{errors.ownerName}</span>}
        </div>
        <div className="field">
          <span id="tf-color-label">Colour</span>
          <div className="color-swatches" role="radiogroup" aria-labelledby="tf-color-label">
            {TERRITORY_COLORS.map((c) => (
              <button key={c} type="button" role="radio" aria-checked={values.color === c} aria-label={`Colour ${c}`}
                className={`color-swatch${values.color === c ? ' selected' : ''}`} style={{ background: c }} onClick={() => set('color', c)} />
            ))}
            <input type="color" aria-label="Custom colour" value={/^#[0-9a-fA-F]{6}$/.test(values.color) ? values.color : '#257de0'}
              onChange={(e) => set('color', e.target.value)} />
          </div>
          {errors.color && <span className="field-error">{errors.color}</span>}
        </div>
        <div className="field span-2">
          <label htmlFor="tf-notes">Notes</label>
          <textarea id="tf-notes" className="textarea" dir="auto" value={values.notes ?? ''} maxLength={TERRITORY_LIMITS.notes}
            onChange={(e) => set('notes', e.target.value)} />
        </div>
      </form>
    </Modal>
  )
}
