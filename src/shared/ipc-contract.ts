/**
 * The single source of truth for every IPC call between the UI (renderer) and the
 * Electron main process. Main, preload and renderer all import this file, so a
 * mismatch between them is a TypeScript compile error.
 *
 * To add a new call:
 *   1. Add a channel name to IPC_CHANNELS (ipc-channels.ts).
 *   2. Add its request/response types to IpcContract.
 *   3. Add a zod schema for the request to ipcRequestSchemas (main validates with it).
 *   4. Register a handler in src/main/ipc/handlers.ts.
 */
import { z } from 'zod'
import { IPC_CHANNELS, type IpcChannel } from './ipc-channels'
import type { AppInfo, AppSettings, BackupInfo, CustomerType, DashboardSummary } from './types'

export { IPC_CHANNELS, type IpcChannel }

const tileProviderSchema = z.object({
  name: z.string().trim().min(1).max(100),
  url: z
    .url()
    .refine((u) => u.startsWith('https://'), 'Tile URL must use https')
    .refine((u) => u.includes('{z}') && u.includes('{x}') && u.includes('{y}'), 'Tile URL must contain {z}, {x} and {y}'),
  attribution: z.string().trim().min(1).max(300),
  maxZoom: z.number().int().min(1).max(22)
})

export const settingsUpdateSchema = z
  .object({
    tileProvider: tileProviderSchema,
    routingServiceUrl: z.url({ protocol: /^https?$/ }).nullable()
  })
  .partial()
  .strict()

/** Request validation, executed in the main process for every call. */
export const ipcRequestSchemas = {
  [IPC_CHANNELS.appGetInfo]: z.undefined(),
  [IPC_CHANNELS.dashboardGetSummary]: z.undefined(),
  [IPC_CHANNELS.customerTypesList]: z.undefined(),
  [IPC_CHANNELS.settingsGet]: z.undefined(),
  [IPC_CHANNELS.settingsUpdate]: settingsUpdateSchema,
  [IPC_CHANNELS.backupCreate]: z
    .object({ label: z.string().trim().regex(/^[a-zA-Z0-9-]{0,30}$/, 'Letters, digits and dashes only').optional() })
    .strict(),
  [IPC_CHANNELS.backupList]: z.undefined()
} satisfies Record<IpcChannel, z.ZodType>

export interface IpcContract {
  [IPC_CHANNELS.appGetInfo]: { request: undefined; response: AppInfo }
  [IPC_CHANNELS.dashboardGetSummary]: { request: undefined; response: DashboardSummary }
  [IPC_CHANNELS.customerTypesList]: { request: undefined; response: CustomerType[] }
  [IPC_CHANNELS.settingsGet]: { request: undefined; response: AppSettings }
  [IPC_CHANNELS.settingsUpdate]: { request: z.infer<typeof settingsUpdateSchema>; response: AppSettings }
  [IPC_CHANNELS.backupCreate]: { request: { label?: string }; response: BackupInfo }
  [IPC_CHANNELS.backupList]: { request: undefined; response: BackupInfo[] }
}

export type IpcRequest<C extends IpcChannel> = IpcContract[C]['request']
export type IpcResponse<C extends IpcChannel> = IpcContract[C]['response']

/** Every IPC call resolves to this envelope, so the UI never has to parse raw errors. */
export type IpcResult<T> = { ok: true; data: T } | { ok: false; error: { code: IpcErrorCode; message: string } }
export type IpcErrorCode = 'VALIDATION_ERROR' | 'NOT_FOUND' | 'FORBIDDEN' | 'INTERNAL_ERROR'

/** The typed API that preload exposes to the UI as `window.rtm`. */
export interface RtmApi {
  app: { getInfo(): Promise<IpcResult<AppInfo>> }
  dashboard: { getSummary(): Promise<IpcResult<DashboardSummary>> }
  customerTypes: { list(): Promise<IpcResult<CustomerType[]>> }
  settings: {
    get(): Promise<IpcResult<AppSettings>>
    update(patch: IpcRequest<typeof IPC_CHANNELS.settingsUpdate>): Promise<IpcResult<AppSettings>>
  }
  backup: {
    create(label?: string): Promise<IpcResult<BackupInfo>>
    list(): Promise<IpcResult<BackupInfo[]>>
  }
}
