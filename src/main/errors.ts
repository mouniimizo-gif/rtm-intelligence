import type { IpcErrorCode } from '@shared/ipc-contract'

/**
 * An error whose message is safe and useful to show in the UI (e.g. "code already used").
 * Any other error is logged and replaced by a generic message.
 */
export class UserFacingError extends Error {
  constructor(
    readonly code: Exclude<IpcErrorCode, 'INTERNAL_ERROR' | 'FORBIDDEN'>,
    message: string
  ) {
    super(message)
    this.name = 'UserFacingError'
  }
}
