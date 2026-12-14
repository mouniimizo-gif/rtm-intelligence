import { ipcMain, type IpcMainInvokeEvent } from 'electron'
import {
  ipcRequestSchemas,
  type IpcChannel,
  type IpcRequest,
  type IpcResponse,
  type IpcResult
} from '@shared/ipc-contract'

export type Handler<C extends IpcChannel> = (request: IpcRequest<C>) => IpcResponse<C> | Promise<IpcResponse<C>>

/** Returns true only for requests coming from this app's own UI. */
export type SenderCheck = (event: IpcMainInvokeEvent) => boolean

/**
 * Wraps a handler with: sender verification, zod request validation and a uniform
 * { ok, data | error } result. Internal error details are logged, not sent to the UI.
 */
export function wrapHandler<C extends IpcChannel>(channel: C, handler: Handler<C>, isTrustedSender: SenderCheck) {
  return async (event: IpcMainInvokeEvent, raw: unknown): Promise<IpcResult<IpcResponse<C>>> => {
    if (!isTrustedSender(event)) {
      return { ok: false, error: { code: 'FORBIDDEN', message: 'Request rejected: untrusted sender.' } }
    }
    const parsed = ipcRequestSchemas[channel].safeParse(raw)
    if (!parsed.success) {
      const message = parsed.error.issues.map((i) => `${i.path.join('.') || 'request'}: ${i.message}`).join('; ')
      return { ok: false, error: { code: 'VALIDATION_ERROR', message } }
    }
    try {
      const data = await handler(parsed.data as IpcRequest<C>)
      return { ok: true, data }
    } catch (err) {
      console.error(`[ipc] ${channel} failed:`, err)
      return { ok: false, error: { code: 'INTERNAL_ERROR', message: 'An unexpected error occurred. See the application log for details.' } }
    }
  }
}

export function registerHandler<C extends IpcChannel>(channel: C, handler: Handler<C>, isTrustedSender: SenderCheck): void {
  ipcMain.handle(channel, wrapHandler(channel, handler, isTrustedSender))
}
