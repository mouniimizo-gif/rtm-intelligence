/** Turns backup file names into words people understand. */

const KNOWN: Record<string, string> = {
  manual: 'Manual',
  'auto-daily': 'Automatic daily backup',
  'pre-import': 'Before an Excel import',
  'pre-restore': 'Before a restore',
  'pre-boundary-remove': 'Before removing a boundary layer',
  'pre-plan-activation': 'Before activating a territory plan',
  'pre-plan-delete': 'Before deleting a territory plan draft',
  'pre-route-activation': 'Before activating a journey plan',
  'pre-route-delete': 'Before deleting a journey plan draft',
  'pre-cluster-redo': 'Before redoing outlet clusters',
  'pre-cluster-delete': 'Before deleting an outlet cluster'
}

/** The label part of rtm-backup-YYYYMMDD-HHMMSS-mmm-<label>.db */
export function backupLabel(fileName: string): string {
  const m = /^rtm-backup-\d{8}-\d{6}-\d{3}-(.+)\.db$/.exec(fileName)
  return m ? m[1] : fileName
}

export function backupReason(fileName: string): string {
  const label = backupLabel(fileName)
  if (KNOWN[label]) return KNOWN[label]
  const mig = /^pre-migration-v(\d+)$/.exec(label)
  if (mig) return `Before an app upgrade (database v${mig[1]})`
  return `Manual: ${label}`
}

/** True for backups the app made on its own (not by a person). */
export function isAutomaticBackup(fileName: string): boolean {
  const label = backupLabel(fileName)
  return label !== 'manual' && (label in KNOWN || label.startsWith('pre-migration-v'))
}

/** Letters, digits and dashes only (the main process enforces the same rule). */
export function cleanBackupLabel(input: string): string {
  return input.trim().replace(/\s+/g, '-').replace(/[^A-Za-z0-9-]/g, '').slice(0, 30)
}

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`
  if (n < 1024 ** 3) return `${(n / 1024 / 1024).toFixed(1)} MB`
  return `${(n / 1024 ** 3).toFixed(2)} GB`
}

export function formatDateTime(iso: string): string {
  return new Date(iso).toLocaleString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' })
}
