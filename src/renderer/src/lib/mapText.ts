/**
 * Leaflet inserts attribution text as HTML. Settings and boundary source notes are typed by
 * users, so they are escaped and shown as plain text (the "&copy;" entity is kept as ©).
 */
export function attributionHtml(text: string): string {
  return text
    .replace(/&copy;/gi, '©')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

/** True for the public OpenStreetMap tile server (fair-use policy, not for heavy production use). */
export function isPublicOsmTiles(url: string): boolean {
  try {
    const host = new URL(url.replace(/\{[a-z]\}/g, 'a')).hostname
    return host === 'tile.openstreetmap.org' || host.endsWith('.tile.openstreetmap.org')
  } catch {
    return false
  }
}
