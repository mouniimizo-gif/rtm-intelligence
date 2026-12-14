import { UserFacingError } from '../../errors'
import type { ImportSession } from './customerImport'

const TTL_MS = 60 * 60 * 1000
const MAX_SESSIONS = 3

/** Parsed import files waiting for the user to confirm. Kept in memory only (never on disk). */
export class ImportSessionStore {
  private sessions = new Map<string, ImportSession>()

  add(s: ImportSession): void {
    this.prune()
    while (this.sessions.size >= MAX_SESSIONS) {
      const oldest = [...this.sessions.values()].sort((a, b) => a.createdAt - b.createdAt)[0]
      this.sessions.delete(oldest.token)
    }
    this.sessions.set(s.token, s)
  }

  get(token: string): ImportSession {
    this.prune()
    const s = this.sessions.get(token)
    if (!s) throw new UserFacingError('NOT_FOUND', 'This import preview has expired. Choose the file again.')
    return s
  }

  delete(token: string): void {
    this.sessions.delete(token)
  }

  private prune(): void {
    const now = Date.now()
    for (const [k, s] of this.sessions) if (now - s.createdAt > TTL_MS) this.sessions.delete(k)
  }
}
