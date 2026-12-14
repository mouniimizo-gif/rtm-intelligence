import { useMemo, useState, type FormEvent, type ReactNode } from 'react'
import { AlertTriangle } from 'lucide-react'
import { CLASSIFICATIONS, CUSTOMER_STATUSES, type CustomerStatus } from '@shared/constants'
import {
  CUSTOMER_LIMITS,
  coordinateWarnings,
  customerInputSchema,
  parseCoordinatePair,
  parseLooseNumber,
  type CustomerInput
} from '@shared/customerSchema'
import type { Customer, CustomerFacets, CustomerType } from '@shared/types'
import { Modal } from './Modal'
import { STATUS_LABELS, formatCoord } from '../lib/labels'

interface FormState {
  customerCode: string
  name: string
  customerTypeId: string
  classification: string
  potentialScore: string
  status: CustomerStatus
  address: string
  governorate: string
  district: string
  latitude: string
  longitude: string
  phone: string
  notes: string
}

type FieldKey = keyof FormState

function initialState(c: Customer | null, types: CustomerType[]): FormState {
  return {
    customerCode: c?.customerCode ?? '',
    name: c?.name ?? '',
    customerTypeId: String(c?.customerTypeId ?? types.find((t) => t.isActive)?.id ?? ''),
    classification: c?.classification ?? '',
    potentialScore: c?.potentialScore === null || c?.potentialScore === undefined ? '' : String(c.potentialScore),
    status: c?.status ?? 'active',
    address: c?.address ?? '',
    governorate: c?.governorate ?? '',
    district: c?.district ?? '',
    latitude: formatCoord(c?.latitude ?? null),
    longitude: formatCoord(c?.longitude ?? null),
    phone: c?.phone ?? '',
    notes: c?.notes ?? ''
  }
}

/** Converts the text fields to a CustomerInput; number fields that are not numbers become errors. */
function toInput(f: FormState): { input: CustomerInput; errors: Partial<Record<FieldKey, string>> } {
  const errors: Partial<Record<FieldKey, string>> = {}
  const num = (key: FieldKey, allowPercent = false): number | null => {
    const n = parseLooseNumber(f[key], allowPercent)
    if (n === undefined) return null
    if (Number.isNaN(n)) {
      errors[key] = 'Enter a number'
      return null
    }
    return n
  }
  const input: CustomerInput = {
    customerCode: f.customerCode,
    name: f.name,
    customerTypeId: Number(f.customerTypeId) || 0,
    classification: (f.classification || null) as CustomerInput['classification'],
    potentialScore: num('potentialScore', true),
    status: f.status,
    address: f.address,
    governorate: f.governorate,
    district: f.district,
    latitude: num('latitude'),
    longitude: num('longitude'),
    phone: f.phone,
    notes: f.notes
  }
  return { input, errors }
}

function validate(f: FormState): { input: CustomerInput; errors: Partial<Record<FieldKey, string>> } {
  const { input, errors } = toInput(f)
  const parsed = customerInputSchema.safeParse(input)
  if (!parsed.success) {
    for (const issue of parsed.error.issues) {
      const key = String(issue.path[0]) as FieldKey
      if (!errors[key]) errors[key] = issue.message
    }
  }
  return { input, errors }
}

interface Props {
  customer: Customer | null
  types: CustomerType[]
  facets: CustomerFacets | null
  onClose: () => void
  onSaved: (c: Customer) => void
}

export function CustomerFormDialog({ customer, types, facets, onClose, onSaved }: Props) {
  const [form, setForm] = useState<FormState>(() => initialState(customer, types))
  const [touched, setTouched] = useState(false)
  const [saving, setSaving] = useState(false)
  const [serverError, setServerError] = useState<string | null>(null)

  const { input, errors } = useMemo(() => validate(form), [form])
  const shownErrors = touched ? errors : {}
  const warnings = coordinateWarnings(input.latitude, input.longitude)
  const typeOptions = types.filter((t) => t.isActive || t.id === customer?.customerTypeId)
  const districtOptions = (facets?.districts ?? []).filter(
    (d) => !form.governorate || !d.governorate || d.governorate.toLowerCase() === form.governorate.trim().toLowerCase()
  )

  const set = (key: FieldKey) => (e: { target: { value: string } }) => {
    const value = e.target.value
    // Pasting "30.0444, 31.2357" (Google Maps) into Latitude fills both fields.
    if (key === 'latitude' || key === 'longitude') {
      const pair = parseCoordinatePair(value)
      if (pair && /[,;\s]/.test(value.trim())) {
        setForm((f) => ({ ...f, latitude: String(pair.lat), longitude: String(pair.lng) }))
        return
      }
    }
    setForm((f) => ({ ...f, [key]: value }))
  }

  async function submit(e: FormEvent) {
    e.preventDefault()
    setTouched(true)
    setServerError(null)
    if (Object.keys(errors).length > 0) return
    setSaving(true)
    try {
      const res = customer
        ? await window.rtm.customers.update({ id: customer.id, values: input })
        : await window.rtm.customers.create(input)
      if (res.ok) onSaved(res.data)
      else setServerError(res.error.message)
    } catch (err) {
      setServerError(err instanceof Error ? err.message : String(err))
    } finally {
      setSaving(false)
    }
  }

  const field = (key: FieldKey, label: string, el: ReactNode, opts: { required?: boolean; hint?: string; span?: boolean } = {}) => (
    <div className={`field${opts.span ? ' span-2' : ''}`}>
      <label htmlFor={`cf-${key}`}>
        {label} {opts.required && <span className="required" aria-hidden="true">*</span>}
      </label>
      {el}
      {shownErrors[key] ? (
        <span className="field-error" id={`cf-${key}-error`}>{shownErrors[key]}</span>
      ) : (
        opts.hint && <span className="field-hint">{opts.hint}</span>
      )}
    </div>
  )
  const inputProps = (key: FieldKey, max?: number) => ({
    id: `cf-${key}`,
    value: form[key],
    onChange: set(key),
    maxLength: max,
    'aria-invalid': Boolean(shownErrors[key]),
    'aria-describedby': shownErrors[key] ? `cf-${key}-error` : undefined
  })

  return (
    <Modal
      title={customer ? `Edit customer ${customer.customerCode}` : 'Add customer'}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="button" onClick={onClose} disabled={saving}>Cancel</button>
          <button type="submit" form="customer-form" className="button button-primary" disabled={saving}>
            {saving ? 'Saving…' : customer ? 'Save changes' : 'Add customer'}
          </button>
        </>
      }
    >
      {serverError && (
        <div className="notice notice-error" role="alert"><AlertTriangle size={16} aria-hidden="true" /> {serverError}</div>
      )}
      <form id="customer-form" className="form-grid" onSubmit={submit} noValidate>
        <div className="form-section">Identity</div>
        {field('customerCode', 'Customer code', <input className="input" {...inputProps('customerCode', CUSTOMER_LIMITS.customerCode)} autoComplete="off" />, { required: true, hint: 'Unique. Used to match Excel imports.' })}
        {field('customerTypeId', 'Customer type',
          <select className="select" {...inputProps('customerTypeId')}>
            {typeOptions.map((t) => <option key={t.id} value={t.id}>{t.name}{t.isActive ? '' : ' (deactivated)'}</option>)}
          </select>, { required: true })}
        {field('name', 'Customer name', <input className="input" dir="auto" {...inputProps('name', CUSTOMER_LIMITS.name)} autoComplete="off" />, { required: true, span: true, hint: 'Arabic or English.' })}

        <div className="form-section">Classification</div>
        {field('classification', 'Classification',
          <select className="select" {...inputProps('classification')}>
            <option value="">Not classified</option>
            {CLASSIFICATIONS.map((c) => <option key={c} value={c}>{c}</option>)}
          </select>)}
        {field('potentialScore', 'Potential score', <input className="input" inputMode="decimal" {...inputProps('potentialScore')} placeholder="0 – 100" />)}
        {field('status', 'Status',
          <select className="select" {...inputProps('status')}>
            {CUSTOMER_STATUSES.map((s) => <option key={s} value={s}>{STATUS_LABELS[s]}</option>)}
          </select>)}
        {field('phone', 'Phone', <input className="input" dir="ltr" {...inputProps('phone', CUSTOMER_LIMITS.phone)} autoComplete="off" />)}

        <div className="form-section">Location</div>
        {field('address', 'Address', <textarea className="textarea" dir="auto" rows={2} {...inputProps('address', CUSTOMER_LIMITS.address)} />, { span: true })}
        {field('governorate', 'Governorate', <><input className="input" dir="auto" list="cf-governorates" {...inputProps('governorate', CUSTOMER_LIMITS.governorate)} autoComplete="off" />
          <datalist id="cf-governorates">{facets?.governorates.map((g) => <option key={g} value={g} />)}</datalist></>)}
        {field('district', 'District', <><input className="input" dir="auto" list="cf-districts" {...inputProps('district', CUSTOMER_LIMITS.district)} autoComplete="off" />
          <datalist id="cf-districts">{[...new Set(districtOptions.map((d) => d.district))].map((d) => <option key={d} value={d} />)}</datalist></>)}
        {field('latitude', 'Latitude', <input className="input" dir="ltr" inputMode="decimal" {...inputProps('latitude')} placeholder="e.g. 30.044420" />, { hint: 'Tip: paste "lat, lng" from Google Maps here.' })}
        {field('longitude', 'Longitude', <input className="input" dir="ltr" inputMode="decimal" {...inputProps('longitude')} placeholder="e.g. 31.235712" />)}
        {warnings.length > 0 && !shownErrors.latitude && (
          <div className="span-2 field-warning" role="status"><AlertTriangle size={13} aria-hidden="true" /> {warnings.join('. ')}. You can still save.</div>
        )}

        <div className="form-section">Other</div>
        {field('notes', 'Notes', <textarea className="textarea" dir="auto" rows={2} {...inputProps('notes', CUSTOMER_LIMITS.notes)} />, { span: true })}
        {customer && (
          <div className="span-2 readonly-meta">
            <span>Internal ID: {customer.uid}</span>
            <span>Territory: {customer.territoryName ?? 'Not assigned'}</span>
            <span>Created: {new Date(customer.createdAt).toLocaleString('en-GB')}</span>
            <span>Updated: {new Date(customer.updatedAt).toLocaleString('en-GB')}</span>
          </div>
        )}
      </form>
    </Modal>
  )
}
