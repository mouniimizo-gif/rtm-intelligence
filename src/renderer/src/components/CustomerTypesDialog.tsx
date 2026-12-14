import { useState } from 'react'
import { AlertTriangle, Plus } from 'lucide-react'
import type { CustomerType } from '@shared/types'
import { Modal } from './Modal'

interface Props {
  types: CustomerType[]
  onClose: () => void
  /** Called after every successful change so the caller can reload the list. */
  onChanged: () => void
}

/** Add, rename, deactivate or re-activate customer types. Types are never deleted. */
export function CustomerTypesDialog({ types, onClose, onChanged }: Props) {
  const [names, setNames] = useState<Record<number, string>>(() => Object.fromEntries(types.map((t) => [t.id, t.name])))
  const [newName, setNewName] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  async function run(action: () => Promise<{ ok: boolean; error?: { message: string } }>) {
    setBusy(true)
    setError(null)
    try {
      const res = await action()
      if (res.ok) onChanged()
      else setError(res.error?.message ?? 'The change could not be saved.')
      return res.ok
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal title="Customer types" onClose={onClose} width={560} footer={<button type="button" className="button" onClick={onClose}>Done</button>}>
      <p className="muted">
        Rename or deactivate types here. Types are never deleted: customers keep their type, but deactivated types cannot be
        chosen for new customers or imports.
      </p>
      {error && <div className="notice notice-error" role="alert"><AlertTriangle size={16} aria-hidden="true" /> {error}</div>}
      <div>
        {types.map((t) => {
          const current = names[t.id] ?? t.name
          const changed = current.trim() !== t.name
          return (
            <div key={t.id} className={`type-row${t.isActive ? '' : ' inactive'}`}>
              <input
                className="input"
                aria-label={`Name of type ${t.name}`}
                value={current}
                maxLength={60}
                onChange={(e) => setNames((n) => ({ ...n, [t.id]: e.target.value }))}
              />
              {changed ? (
                <button type="button" className="button button-small button-primary" disabled={busy || !current.trim()}
                  onClick={() => void run(() => window.rtm.customerTypes.update({ id: t.id, name: current }))}>Save</button>
              ) : (
                <span className={`chip ${t.isActive ? 'chip-active' : 'chip-inactive'}`}>{t.isActive ? 'Active' : 'Inactive'}</span>
              )}
              <button type="button" className="button button-small" disabled={busy}
                onClick={() => void run(() => window.rtm.customerTypes.update({ id: t.id, isActive: !t.isActive }))}>
                {t.isActive ? 'Deactivate' : 'Activate'}
              </button>
            </div>
          )
        })}
      </div>
      <form
        className="toolbar"
        onSubmit={async (e) => {
          e.preventDefault()
          if (!newName.trim()) return
          if (await run(() => window.rtm.customerTypes.create({ name: newName }))) setNewName('')
        }}
      >
        <input className="input" style={{ flex: 1 }} placeholder="New type name, e.g. Pharmacy" aria-label="New type name" value={newName} maxLength={60} onChange={(e) => setNewName(e.target.value)} />
        <button type="submit" className="button" disabled={busy || !newName.trim()}><Plus size={15} aria-hidden="true" /> Add type</button>
      </form>
    </Modal>
  )
}
