import { useState, type FormEvent } from 'react'
import { AlertTriangle } from 'lucide-react'
import { DEFAULT_TILE_PROVIDER } from '@shared/constants'
import type { AppSettings } from '@shared/types'
import { Modal } from '../Modal'
import { isPublicOsmTiles } from '../../lib/mapText'

interface Props {
  settings: AppSettings
  onClose: () => void
  onSaved: (settings: AppSettings) => void
}

/** Edits the map background (tile provider). Validation happens again in the main process. */
export function TileSettingsDialog({ settings, onClose, onSaved }: Props) {
  const [enabled, setEnabled] = useState(settings.basemapEnabled)
  const [name, setName] = useState(settings.tileProvider.name)
  const [url, setUrl] = useState(settings.tileProvider.url)
  const [attribution, setAttribution] = useState(settings.tileProvider.attribution)
  const [maxZoom, setMaxZoom] = useState(String(settings.tileProvider.maxZoom))
  const [error, setError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)

  function resetToDefault() {
    setName(DEFAULT_TILE_PROVIDER.name)
    setUrl(DEFAULT_TILE_PROVIDER.url)
    setAttribution(DEFAULT_TILE_PROVIDER.attribution)
    setMaxZoom(String(DEFAULT_TILE_PROVIDER.maxZoom))
  }

  async function submit(e: FormEvent) {
    e.preventDefault()
    setError(null)
    setSaving(true)
    const res = await window.rtm.settings.update({
      basemapEnabled: enabled,
      tileProvider: { name: name.trim(), url: url.trim(), attribution: attribution.trim(), maxZoom: Number(maxZoom) }
    })
    setSaving(false)
    if (res.ok) onSaved(res.data)
    else setError(res.error.message)
  }

  return (
    <Modal title="Map background (tiles)" onClose={onClose} width={640}
      footer={<>
        <button type="button" className="button" onClick={onClose}>Cancel</button>
        <button type="submit" form="tile-settings" className="button button-primary" disabled={saving}>Save</button>
      </>}>
      <form id="tile-settings" className="form-grid" onSubmit={(e) => void submit(e)} noValidate>
        <label className="span-2 checkbox-row">
          <input type="checkbox" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} />
          Show a background map (tiles). Turn off to work fully offline: customers and boundaries are still shown.
        </label>
        <div className="field span-2">
          <label htmlFor="ts-name">Provider name</label>
          <input id="ts-name" className="input" value={name} onChange={(e) => setName(e.target.value)} disabled={!enabled} />
        </div>
        <div className="field span-2">
          <label htmlFor="ts-url">Tile URL template</label>
          <input id="ts-url" className="input" value={url} onChange={(e) => setUrl(e.target.value)} disabled={!enabled} spellCheck={false} />
          <span className="field-hint">Must start with https:// and contain {'{z}'}, {'{x}'} and {'{y}'}. Use the URL (and any API key) your tile provider gives you.</span>
        </div>
        <div className="field">
          <label htmlFor="ts-attribution">Attribution (required by most providers)</label>
          <input id="ts-attribution" className="input" value={attribution} onChange={(e) => setAttribution(e.target.value)} disabled={!enabled} />
        </div>
        <div className="field">
          <label htmlFor="ts-maxzoom">Maximum zoom</label>
          <input id="ts-maxzoom" className="input" type="number" min={1} max={22} value={maxZoom} onChange={(e) => setMaxZoom(e.target.value)} disabled={!enabled} />
        </div>
        {enabled && isPublicOsmTiles(url) && (
          <div className="notice notice-warning span-2">
            <AlertTriangle size={16} aria-hidden="true" />
            <span>{DEFAULT_TILE_PROVIDER.usageNotice} Policy: https://operations.osmfoundation.org/policies/tiles/</span>
          </div>
        )}
        {error && <div className="notice notice-error span-2" role="alert"><AlertTriangle size={16} aria-hidden="true" /><span>{error}</span></div>}
        <div className="span-2">
          <button type="button" className="button-link" onClick={resetToDefault} disabled={!enabled}>Reset to the default provider</button>
        </div>
      </form>
    </Modal>
  )
}
