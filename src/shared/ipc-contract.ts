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
import type {
  AllocationInfo,
  AutoAllocationResult,
  ClusterAutoResult,
  ClusterDetail,
  ClusterOverview,
  AppInfo,
  AppSettings,
  AssignmentHistoryEntry,
  AssignmentUpdateResult,
  BackupInfo,
  BoundaryImportResult,
  BoundaryLayerData,
  BoundaryLayerInfo,
  CoverageReport,
  Customer,
  CustomerFacets,
  CustomerListResult,
  CustomerType,
  DatabaseInfo,
  PendingRestore,
  DashboardSummary,
  ImportBatch,
  ImportPreview,
  ImportResult,
  MapPointsResult,
  PlanActivationResult,
  PlanAnalysis,
  RoadStatus,
  RouteActivationResult,
  RouteOverview,
  RoutePlanDetail,
  RoutePlanSummary,
  SaveFileResult,
  Territory,
  TerritoryPlanDetail,
  TerritoryPlanSummary
} from './types'
import { CUSTOMER_SORT_FIELDS } from './types'
import { BACKUP_FILE_PATTERN, BOUNDARY_KINDS, CLASSIFICATIONS, CUSTOMER_STATUSES } from './constants'
import { customerInputSchema, customerUpdateSchema } from './customerSchema'
import { planNameSchema, planNotesSchema, territoryAttributesSchema, territoryGeometrySchema } from './territorySchema'
import { routeNotesSchema, routeSettingsSchema } from './routeSchema'
import { autoAllocationSchema } from './allocationSchema'
import { clusterAutoSchema, clusterCreateSchema, clusterMoveSchema, clusterRemoveMembersSchema, clusterUpdateSchema } from './clusterSchema'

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
    routingServiceUrl: z.url({ protocol: /^https?$/ }).nullable(),
    basemapEnabled: z.boolean(),
    autoBackupDaily: z.boolean(),
    /** Outlet colours on the map chosen by a person, e.g. { "type:3": "#aa0000", "classification:A": "#00aa00" }. */
    categoryColors: z
      .record(
        z.string().regex(/^(type:\d{1,9}|classification:(A|B|C|none)|status:[a-z]{1,20})$/, 'Unknown colour key'),
        z.string().regex(/^#[0-9a-fA-F]{6}$/, 'Choose a colour').transform((c) => c.toLowerCase())
      )
      .refine((r) => Object.keys(r).length <= 300, 'Too many colours')
  })
  .partial()
  .strict()

const id = z.number().int().positive()

export const customerFilterSchema = z
  .object({
    search: z.string().max(200).optional(),
    customerTypeIds: z.array(id).max(100).optional(),
    classifications: z.array(z.enum([...CLASSIFICATIONS, 'none'])).max(4).optional(),
    statuses: z.array(z.enum(CUSTOMER_STATUSES)).max(4).optional(),
    governorate: z.string().max(100).optional(),
    district: z.string().max(100).optional(),
    coordinates: z.enum(['any', 'with', 'without']).optional()
  })
  .strict()

export const customerListQuerySchema = customerFilterSchema
  .extend({
    sortBy: z.enum(CUSTOMER_SORT_FIELDS).optional(),
    sortDir: z.enum(['asc', 'desc']).optional(),
    offset: z.number().int().min(0).max(10_000_000).optional(),
    limit: z.number().int().min(1).max(500).optional()
  })
  .strict()

export const customerTypeCreateSchema = z
  .object({ name: z.string().trim().min(1, 'Name is required').max(60) })
  .strict()

export const customerTypeUpdateSchema = z
  .object({
    id,
    name: z.string().trim().min(1, 'Name is required').max(60).optional(),
    isActive: z.boolean().optional(),
    sortOrder: z.number().int().min(0).max(100_000).optional()
  })
  .strict()

/** The map always shows customers WITH coordinates, so the coordinates filter does not apply. */
export const mapPointsQuerySchema = customerFilterSchema.omit({ coordinates: true }).strict()

export const boundaryImportSchema = z
  .object({
    name: z.string().trim().min(1, 'Layer name is required').max(80),
    kind: z.enum(BOUNDARY_KINDS),
    sourceNote: z
      .string()
      .trim()
      .min(3, 'Enter where the data comes from and its licence')
      .max(500)
  })
  .strict()

export const planCreateSchema = z.object({ name: planNameSchema, notes: planNotesSchema }).strict()
export const planUpdateSchema = z.object({ id, name: planNameSchema.optional(), notes: planNotesSchema }).strict()
export const territoryCreateSchema = territoryAttributesSchema.extend({ planId: id, geometry: territoryGeometrySchema }).strict()
export const territoryUpdateSchema = z
  .object({ id, values: territoryAttributesSchema.partial().strict().optional(), geometry: territoryGeometrySchema.optional() })
  .strict()
export const assignmentPinSchema = z
  .object({
    planId: id,
    customerId: id,
    /** null removes the pin: the boundaries decide again. */
    territoryId: id.nullable(),
    reason: z.string().trim().max(300).optional()
  })
  .strict()

const weekday = z.number().int().min(0).max(6)
export const routeCreateSchema = z.object({ territoryId: id, settings: routeSettingsSchema.optional(), notes: routeNotesSchema }).strict()
export const routeUpdateSchema = z.object({ id, settings: routeSettingsSchema.optional(), notes: routeNotesSchema }).strict()
export const routeMoveSchema = z.object({ id, customerId: id, fromWeekday: weekday, toWeekday: weekday }).strict()

export const coverageQuerySchema = z.object({ includeProspects: z.boolean() }).strict()

const importToken = z.string().regex(/^[0-9a-f-]{36}$/, 'Invalid import token')

/** Request validation, executed in the main process for every call. */
export const ipcRequestSchemas = {
  [IPC_CHANNELS.appGetInfo]: z.undefined(),
  [IPC_CHANNELS.dashboardGetSummary]: z.undefined(),
  [IPC_CHANNELS.customerTypesList]: z.undefined(),
  [IPC_CHANNELS.customerTypesCreate]: customerTypeCreateSchema,
  [IPC_CHANNELS.customerTypesUpdate]: customerTypeUpdateSchema,
  [IPC_CHANNELS.customersList]: customerListQuerySchema,
  [IPC_CHANNELS.customersGet]: z.object({ id }).strict(),
  [IPC_CHANNELS.customersCreate]: customerInputSchema,
  [IPC_CHANNELS.customersUpdate]: customerUpdateSchema,
  [IPC_CHANNELS.customersFacets]: z.undefined(),
  [IPC_CHANNELS.customersExport]: customerFilterSchema,
  [IPC_CHANNELS.importSaveTemplate]: z.undefined(),
  [IPC_CHANNELS.importPreview]: z.undefined(),
  [IPC_CHANNELS.importCommit]: z.object({ token: importToken, duplicateMode: z.enum(['skip', 'update']) }).strict(),
  [IPC_CHANNELS.importSaveErrorReport]: z.object({ token: importToken }).strict(),
  [IPC_CHANNELS.importDiscard]: z.object({ token: importToken }).strict(),
  [IPC_CHANNELS.importListBatches]: z.undefined(),
  [IPC_CHANNELS.settingsGet]: z.undefined(),
  [IPC_CHANNELS.settingsUpdate]: settingsUpdateSchema,
  [IPC_CHANNELS.backupCreate]: z
    .object({ label: z.string().trim().regex(/^[a-zA-Z0-9-]{0,30}$/, 'Letters, digits and dashes only').optional() })
    .strict(),
  [IPC_CHANNELS.backupList]: z.undefined(),
  [IPC_CHANNELS.backupRestore]: z.object({ fileName: z.string().max(120).regex(BACKUP_FILE_PATTERN, 'Not a backup file name') }).strict(),
  [IPC_CHANNELS.backupCancelRestore]: z.undefined(),
  [IPC_CHANNELS.appRestart]: z.undefined(),
  [IPC_CHANNELS.systemOpenFolder]: z.object({ folder: z.enum(['data', 'backups']) }).strict(),
  [IPC_CHANNELS.databaseInfo]: z.undefined(),
  [IPC_CHANNELS.databaseCheck]: z.undefined(),
  [IPC_CHANNELS.mapPoints]: mapPointsQuerySchema,
  [IPC_CHANNELS.boundariesList]: z.undefined(),
  [IPC_CHANNELS.boundariesGet]: z.object({ id }).strict(),
  [IPC_CHANNELS.boundariesImport]: boundaryImportSchema,
  [IPC_CHANNELS.boundariesRemove]: z.object({ id }).strict(),
  [IPC_CHANNELS.plansList]: z.undefined(),
  [IPC_CHANNELS.plansGet]: z.object({ id }).strict(),
  [IPC_CHANNELS.plansCreate]: planCreateSchema,
  [IPC_CHANNELS.plansCreateVersion]: z.object({ fromPlanId: id }).strict(),
  [IPC_CHANNELS.plansUpdate]: planUpdateSchema,
  [IPC_CHANNELS.plansDeleteDraft]: z.object({ id }).strict(),
  [IPC_CHANNELS.plansActivate]: z.object({ id }).strict(),
  [IPC_CHANNELS.plansAnalyze]: z.object({ id }).strict(),
  [IPC_CHANNELS.plansUpdateAssignments]: z.object({ id }).strict(),
  [IPC_CHANNELS.territoriesCreate]: territoryCreateSchema,
  [IPC_CHANNELS.territoriesUpdate]: territoryUpdateSchema,
  [IPC_CHANNELS.territoriesDelete]: z.object({ id }).strict(),
  [IPC_CHANNELS.allocationInfo]: z.undefined(),
  [IPC_CHANNELS.allocationGenerate]: autoAllocationSchema,
  [IPC_CHANNELS.assignmentsPin]: assignmentPinSchema,
  [IPC_CHANNELS.assignmentsHistory]: z.object({ customerId: id }).strict(),
  [IPC_CHANNELS.routesOverview]: z.undefined(),
  [IPC_CHANNELS.routesGet]: z.object({ id }).strict(),
  [IPC_CHANNELS.routesCreate]: routeCreateSchema,
  [IPC_CHANNELS.routesUpdate]: routeUpdateSchema,
  [IPC_CHANNELS.routesGenerate]: z.object({ id }).strict(),
  [IPC_CHANNELS.routesMoveCustomer]: routeMoveSchema,
  [IPC_CHANNELS.routesCreateVersion]: z.object({ fromId: id }).strict(),
  [IPC_CHANNELS.routesActivate]: z.object({ id }).strict(),
  [IPC_CHANNELS.routesDeleteDraft]: z.object({ id }).strict(),
  [IPC_CHANNELS.routesExport]: z.object({ id }).strict(),
  [IPC_CHANNELS.roadsStatus]: z.undefined(),
  [IPC_CHANNELS.roadsUpdate]: z.undefined(),
  [IPC_CHANNELS.roadsCancelUpdate]: z.undefined(),
  [IPC_CHANNELS.coverageGet]: coverageQuerySchema,
  [IPC_CHANNELS.coverageExport]: coverageQuerySchema,
  [IPC_CHANNELS.clustersOverview]: z.undefined(),
  [IPC_CHANNELS.clustersGet]: z.object({ territoryId: id }).strict(),
  [IPC_CHANNELS.clustersAutoSplit]: clusterAutoSchema,
  [IPC_CHANNELS.clustersCreate]: clusterCreateSchema,
  [IPC_CHANNELS.clustersMove]: clusterMoveSchema,
  [IPC_CHANNELS.clustersRemoveMembers]: clusterRemoveMembersSchema,
  [IPC_CHANNELS.clustersUpdate]: clusterUpdateSchema,
  [IPC_CHANNELS.clustersDelete]: z.object({ id }).strict(),
  [IPC_CHANNELS.clustersCopyPrevious]: z.object({ territoryId: id }).strict(),
  [IPC_CHANNELS.clustersExport]: z.object({ territoryId: id }).strict()
} satisfies Record<IpcChannel, z.ZodType>

export interface IpcContract {
  [IPC_CHANNELS.appGetInfo]: { request: undefined; response: AppInfo }
  [IPC_CHANNELS.dashboardGetSummary]: { request: undefined; response: DashboardSummary }
  [IPC_CHANNELS.customerTypesList]: { request: undefined; response: CustomerType[] }
  [IPC_CHANNELS.customerTypesCreate]: { request: z.input<typeof customerTypeCreateSchema>; response: CustomerType }
  [IPC_CHANNELS.customerTypesUpdate]: { request: z.input<typeof customerTypeUpdateSchema>; response: CustomerType }
  [IPC_CHANNELS.customersList]: { request: z.input<typeof customerListQuerySchema>; response: CustomerListResult }
  [IPC_CHANNELS.customersGet]: { request: { id: number }; response: Customer }
  [IPC_CHANNELS.customersCreate]: { request: z.input<typeof customerInputSchema>; response: Customer }
  [IPC_CHANNELS.customersUpdate]: { request: z.input<typeof customerUpdateSchema>; response: Customer }
  [IPC_CHANNELS.customersFacets]: { request: undefined; response: CustomerFacets }
  [IPC_CHANNELS.customersExport]: { request: z.input<typeof customerFilterSchema>; response: SaveFileResult }
  [IPC_CHANNELS.importSaveTemplate]: { request: undefined; response: SaveFileResult }
  /** Opens a file dialog; null when the user cancels. */
  [IPC_CHANNELS.importPreview]: { request: undefined; response: ImportPreview | null }
  [IPC_CHANNELS.importCommit]: { request: { token: string; duplicateMode: DuplicateModeT }; response: ImportResult }
  [IPC_CHANNELS.importSaveErrorReport]: { request: { token: string }; response: SaveFileResult }
  [IPC_CHANNELS.importDiscard]: { request: { token: string }; response: null }
  [IPC_CHANNELS.importListBatches]: { request: undefined; response: ImportBatch[] }
  [IPC_CHANNELS.settingsGet]: { request: undefined; response: AppSettings }
  [IPC_CHANNELS.settingsUpdate]: { request: z.infer<typeof settingsUpdateSchema>; response: AppSettings }
  [IPC_CHANNELS.backupCreate]: { request: { label?: string }; response: BackupInfo }
  [IPC_CHANNELS.backupList]: { request: undefined; response: BackupInfo[] }
  /** Checks a backup, saves the current data as a `pre-restore` backup and restores at the next start. */
  [IPC_CHANNELS.backupRestore]: { request: { fileName: string }; response: PendingRestore & { schemaVersion: number; customers: number } }
  /** Cancels a restore that has not been applied yet (the pre-restore backup stays). */
  [IPC_CHANNELS.backupCancelRestore]: { request: undefined; response: null }
  /** Restarts the app (used to apply a restore). */
  [IPC_CHANNELS.appRestart]: { request: undefined; response: null }
  /** Opens the data or backups folder in File Explorer (main decides the path). */
  [IPC_CHANNELS.systemOpenFolder]: { request: { folder: 'data' | 'backups' }; response: null }
  [IPC_CHANNELS.databaseInfo]: { request: undefined; response: DatabaseInfo }
  /** Full integrity + foreign-key check (read-only). */
  [IPC_CHANNELS.databaseCheck]: { request: undefined; response: { ok: boolean; message: string } }
  [IPC_CHANNELS.mapPoints]: { request: z.input<typeof mapPointsQuerySchema>; response: MapPointsResult }
  [IPC_CHANNELS.boundariesList]: { request: undefined; response: BoundaryLayerInfo[] }
  [IPC_CHANNELS.boundariesGet]: { request: { id: number }; response: BoundaryLayerData }
  /** Opens a file dialog for a GeoJSON file; null when the user cancels. */
  [IPC_CHANNELS.boundariesImport]: { request: z.input<typeof boundaryImportSchema>; response: BoundaryImportResult | null }
  /** Removes an imported boundary layer (the user confirms in the UI first). */
  [IPC_CHANNELS.boundariesRemove]: { request: { id: number }; response: null }
  [IPC_CHANNELS.plansList]: { request: undefined; response: TerritoryPlanSummary[] }
  [IPC_CHANNELS.plansGet]: { request: { id: number }; response: TerritoryPlanDetail }
  /** A new, empty draft plan (version 1). */
  [IPC_CHANNELS.plansCreate]: { request: z.input<typeof planCreateSchema>; response: TerritoryPlanSummary }
  /** A new draft version of a plan: a copy of its territories and manual pins. */
  [IPC_CHANNELS.plansCreateVersion]: { request: { fromPlanId: number }; response: TerritoryPlanSummary }
  [IPC_CHANNELS.plansUpdate]: { request: z.input<typeof planUpdateSchema>; response: TerritoryPlanSummary }
  /** Deletes a DRAFT plan (the user confirms in the UI first; a backup is taken). */
  [IPC_CHANNELS.plansDeleteDraft]: { request: { id: number }; response: { backupFileName: string } }
  /** Makes a draft the active plan; the previous active plan is archived. A backup is taken first. */
  [IPC_CHANNELS.plansActivate]: { request: { id: number }; response: PlanActivationResult }
  [IPC_CHANNELS.plansAnalyze]: { request: { id: number }; response: PlanAnalysis }
  /** Active plan: applies the boundaries to the stored assignments (old rows are closed, never deleted). */
  [IPC_CHANNELS.plansUpdateAssignments]: { request: { id: number }; response: AssignmentUpdateResult }
  [IPC_CHANNELS.territoriesCreate]: { request: z.input<typeof territoryCreateSchema>; response: Territory }
  [IPC_CHANNELS.territoriesUpdate]: { request: z.input<typeof territoryUpdateSchema>; response: Territory }
  /** Deletes a territory from a DRAFT plan. */
  [IPC_CHANNELS.territoriesDelete]: { request: { id: number }; response: null }
  /** What Auto Allocation would split (read-only). */
  [IPC_CHANNELS.allocationInfo]: { request: undefined; response: AllocationInfo }
  /** Splits the outlets into balanced territories and saves them as a NEW draft plan. Never activates. */
  [IPC_CHANNELS.allocationGenerate]: { request: z.input<typeof autoAllocationSchema>; response: AutoAllocationResult }
  [IPC_CHANNELS.assignmentsPin]: { request: z.input<typeof assignmentPinSchema>; response: null }
  [IPC_CHANNELS.assignmentsHistory]: { request: { customerId: number }; response: AssignmentHistoryEntry[] }
  [IPC_CHANNELS.routesOverview]: { request: undefined; response: RouteOverview }
  [IPC_CHANNELS.routesGet]: { request: { id: number }; response: RoutePlanDetail }
  /** A new draft journey plan for a territory of the active territory plan, generated straight away. */
  [IPC_CHANNELS.routesCreate]: { request: z.input<typeof routeCreateSchema>; response: RoutePlanSummary }
  /** Draft: new settings regenerate the visits. Notes can be changed on draft and active plans. */
  [IPC_CHANNELS.routesUpdate]: { request: z.input<typeof routeUpdateSchema>; response: RoutePlanSummary }
  /** Draft: regenerates the visits from the territory's current customers. */
  [IPC_CHANNELS.routesGenerate]: { request: { id: number }; response: RoutePlanSummary }
  /** Draft: moves a customer's visits from one weekday to another (all weeks). */
  [IPC_CHANNELS.routesMoveCustomer]: { request: z.input<typeof routeMoveSchema>; response: RoutePlanSummary }
  [IPC_CHANNELS.routesCreateVersion]: { request: { fromId: number }; response: RoutePlanSummary }
  /** Makes a draft the active journey plan; the previous one is archived. A backup is taken first. */
  [IPC_CHANNELS.routesActivate]: { request: { id: number }; response: RouteActivationResult }
  /** Deletes a DRAFT journey plan (the user confirms in the UI first; a backup is taken). */
  [IPC_CHANNELS.routesDeleteDraft]: { request: { id: number }; response: { backupFileName: string } }
  /** Shows a Save dialog and writes the journey plan to an Excel file. */
  [IPC_CHANNELS.routesExport]: { request: { id: number }; response: SaveFileResult }
  /** Road map in use and the running update (the UI asks again every few seconds during an update). */
  [IPC_CHANNELS.roadsStatus]: { request: undefined; response: RoadStatus }
  /** Starts downloading and preparing the latest roads of Egypt in the background. */
  [IPC_CHANNELS.roadsUpdate]: { request: undefined; response: RoadStatus }
  /** Stops a running update; the roads in use stay as they are. */
  [IPC_CHANNELS.roadsCancelUpdate]: { request: undefined; response: RoadStatus }
  /** Read-only coverage report: where each outlet in scope stands, by territory, area, type and class. */
  [IPC_CHANNELS.coverageGet]: { request: z.input<typeof coverageQuerySchema>; response: CoverageReport }
  /** Shows a Save dialog and writes the coverage report (with every gap row) to an Excel file. rowCount = gap rows. */
  [IPC_CHANNELS.coverageExport]: { request: z.input<typeof coverageQuerySchema>; response: SaveFileResult }
  /** Territories of the active territory plan with their cluster counts. */
  [IPC_CHANNELS.clustersOverview]: { request: undefined; response: ClusterOverview }
  [IPC_CHANNELS.clustersGet]: { request: { territoryId: number }; response: ClusterDetail }
  /** Automatic split. 'redo' removes the clusters that are not locked (after a backup) and splits again. */
  [IPC_CHANNELS.clustersAutoSplit]: { request: z.input<typeof clusterAutoSchema>; response: ClusterAutoResult }
  /** A new (locked) cluster from selected outlets; they leave their current cluster. */
  [IPC_CHANNELS.clustersCreate]: { request: z.input<typeof clusterCreateSchema>; response: { id: number; code: string } }
  [IPC_CHANNELS.clustersMove]: { request: z.input<typeof clusterMoveSchema>; response: null }
  [IPC_CHANNELS.clustersRemoveMembers]: { request: z.input<typeof clusterRemoveMembersSchema>; response: { removed: number } }
  [IPC_CHANNELS.clustersUpdate]: { request: z.input<typeof clusterUpdateSchema>; response: null }
  /** Deletes a cluster after a backup; its outlets become "not in a cluster". */
  [IPC_CHANNELS.clustersDelete]: { request: { id: number }; response: { releasedCustomers: number; backupFileName: string } }
  /** Copies the clusters of the previous version of the territory (outlets still in the territory). */
  [IPC_CHANNELS.clustersCopyPrevious]: { request: { territoryId: number }; response: { created: number; clusteredCustomers: number; skippedClusters: number } }
  /** Shows a Save dialog and writes the territory's clusters to an Excel file. rowCount = outlet rows. */
  [IPC_CHANNELS.clustersExport]: { request: { territoryId: number }; response: SaveFileResult }
}

export type IpcRequest<C extends IpcChannel> = IpcContract[C]['request']
export type IpcResponse<C extends IpcChannel> = IpcContract[C]['response']
/** The request after zod validation and cleaning: what main-process handlers receive. */
export type IpcParsedRequest<C extends IpcChannel> = z.output<(typeof ipcRequestSchemas)[C]>

/** Every IPC call resolves to this envelope, so the UI never has to parse raw errors. */
export type IpcResult<T> = { ok: true; data: T } | { ok: false; error: { code: IpcErrorCode; message: string } }
export type IpcErrorCode = 'VALIDATION_ERROR' | 'NOT_FOUND' | 'CONFLICT' | 'FORBIDDEN' | 'INTERNAL_ERROR'
type DuplicateModeT = 'skip' | 'update'
type Req<C extends IpcChannel> = IpcRequest<C>
type Res<C extends IpcChannel> = Promise<IpcResult<IpcResponse<C>>>

/** The typed API that preload exposes to the UI as `window.rtm`. */
export interface RtmApi {
  app: { getInfo(): Promise<IpcResult<AppInfo>> }
  dashboard: { getSummary(): Promise<IpcResult<DashboardSummary>> }
  customerTypes: {
    list(): Promise<IpcResult<CustomerType[]>>
    create(req: Req<typeof IPC_CHANNELS.customerTypesCreate>): Res<typeof IPC_CHANNELS.customerTypesCreate>
    update(req: Req<typeof IPC_CHANNELS.customerTypesUpdate>): Res<typeof IPC_CHANNELS.customerTypesUpdate>
  }
  customers: {
    list(query: Req<typeof IPC_CHANNELS.customersList>): Res<typeof IPC_CHANNELS.customersList>
    get(id: number): Res<typeof IPC_CHANNELS.customersGet>
    create(values: Req<typeof IPC_CHANNELS.customersCreate>): Res<typeof IPC_CHANNELS.customersCreate>
    update(req: Req<typeof IPC_CHANNELS.customersUpdate>): Res<typeof IPC_CHANNELS.customersUpdate>
    facets(): Res<typeof IPC_CHANNELS.customersFacets>
    /** Shows a Save dialog and writes the customers matching the filter to an Excel file. */
    exportToExcel(filter: Req<typeof IPC_CHANNELS.customersExport>): Res<typeof IPC_CHANNELS.customersExport>
  }
  import: {
    saveTemplate(): Res<typeof IPC_CHANNELS.importSaveTemplate>
    /** Shows an Open dialog, reads and validates the file. Nothing is written to the database. */
    preview(): Res<typeof IPC_CHANNELS.importPreview>
    commit(req: Req<typeof IPC_CHANNELS.importCommit>): Res<typeof IPC_CHANNELS.importCommit>
    saveErrorReport(token: string): Res<typeof IPC_CHANNELS.importSaveErrorReport>
    discard(token: string): Res<typeof IPC_CHANNELS.importDiscard>
    listBatches(): Res<typeof IPC_CHANNELS.importListBatches>
  }
  settings: {
    get(): Promise<IpcResult<AppSettings>>
    update(patch: IpcRequest<typeof IPC_CHANNELS.settingsUpdate>): Promise<IpcResult<AppSettings>>
  }
  backup: {
    create(label?: string): Promise<IpcResult<BackupInfo>>
    list(): Promise<IpcResult<BackupInfo[]>>
    restore(fileName: string): Res<typeof IPC_CHANNELS.backupRestore>
    cancelRestore(): Res<typeof IPC_CHANNELS.backupCancelRestore>
  }
  system: {
    restart(): Res<typeof IPC_CHANNELS.appRestart>
    openFolder(folder: 'data' | 'backups'): Res<typeof IPC_CHANNELS.systemOpenFolder>
  }
  database: {
    info(): Res<typeof IPC_CHANNELS.databaseInfo>
    check(): Res<typeof IPC_CHANNELS.databaseCheck>
  }
  map: {
    points(filter: Req<typeof IPC_CHANNELS.mapPoints>): Res<typeof IPC_CHANNELS.mapPoints>
  }
  boundaries: {
    list(): Res<typeof IPC_CHANNELS.boundariesList>
    get(id: number): Res<typeof IPC_CHANNELS.boundariesGet>
    /** Shows an Open dialog, validates the GeoJSON file and stores it as a new layer. */
    importFile(req: Req<typeof IPC_CHANNELS.boundariesImport>): Res<typeof IPC_CHANNELS.boundariesImport>
    remove(id: number): Res<typeof IPC_CHANNELS.boundariesRemove>
  }
  plans: {
    list(): Res<typeof IPC_CHANNELS.plansList>
    get(id: number): Res<typeof IPC_CHANNELS.plansGet>
    create(req: Req<typeof IPC_CHANNELS.plansCreate>): Res<typeof IPC_CHANNELS.plansCreate>
    createVersion(fromPlanId: number): Res<typeof IPC_CHANNELS.plansCreateVersion>
    update(req: Req<typeof IPC_CHANNELS.plansUpdate>): Res<typeof IPC_CHANNELS.plansUpdate>
    deleteDraft(id: number): Res<typeof IPC_CHANNELS.plansDeleteDraft>
    activate(id: number): Res<typeof IPC_CHANNELS.plansActivate>
    analyze(id: number): Res<typeof IPC_CHANNELS.plansAnalyze>
    updateAssignments(id: number): Res<typeof IPC_CHANNELS.plansUpdateAssignments>
  }
  territories: {
    create(req: Req<typeof IPC_CHANNELS.territoriesCreate>): Res<typeof IPC_CHANNELS.territoriesCreate>
    update(req: Req<typeof IPC_CHANNELS.territoriesUpdate>): Res<typeof IPC_CHANNELS.territoriesUpdate>
    remove(id: number): Res<typeof IPC_CHANNELS.territoriesDelete>
  }
  allocation: {
    info(): Res<typeof IPC_CHANNELS.allocationInfo>
    generate(req: Req<typeof IPC_CHANNELS.allocationGenerate>): Res<typeof IPC_CHANNELS.allocationGenerate>
  }
  assignments: {
    pin(req: Req<typeof IPC_CHANNELS.assignmentsPin>): Res<typeof IPC_CHANNELS.assignmentsPin>
    history(customerId: number): Res<typeof IPC_CHANNELS.assignmentsHistory>
  }
  routes: {
    overview(): Res<typeof IPC_CHANNELS.routesOverview>
    get(id: number): Res<typeof IPC_CHANNELS.routesGet>
    create(req: Req<typeof IPC_CHANNELS.routesCreate>): Res<typeof IPC_CHANNELS.routesCreate>
    update(req: Req<typeof IPC_CHANNELS.routesUpdate>): Res<typeof IPC_CHANNELS.routesUpdate>
    generate(id: number): Res<typeof IPC_CHANNELS.routesGenerate>
    moveCustomer(req: Req<typeof IPC_CHANNELS.routesMoveCustomer>): Res<typeof IPC_CHANNELS.routesMoveCustomer>
    createVersion(fromId: number): Res<typeof IPC_CHANNELS.routesCreateVersion>
    activate(id: number): Res<typeof IPC_CHANNELS.routesActivate>
    deleteDraft(id: number): Res<typeof IPC_CHANNELS.routesDeleteDraft>
    exportToExcel(id: number): Res<typeof IPC_CHANNELS.routesExport>
  }
  roads: {
    status(): Res<typeof IPC_CHANNELS.roadsStatus>
    update(): Res<typeof IPC_CHANNELS.roadsUpdate>
    cancelUpdate(): Res<typeof IPC_CHANNELS.roadsCancelUpdate>
  }
  coverage: {
    get(req: Req<typeof IPC_CHANNELS.coverageGet>): Res<typeof IPC_CHANNELS.coverageGet>
    exportToExcel(req: Req<typeof IPC_CHANNELS.coverageExport>): Res<typeof IPC_CHANNELS.coverageExport>
  }
  clusters: {
    overview(): Res<typeof IPC_CHANNELS.clustersOverview>
    get(territoryId: number): Res<typeof IPC_CHANNELS.clustersGet>
    autoSplit(req: Req<typeof IPC_CHANNELS.clustersAutoSplit>): Res<typeof IPC_CHANNELS.clustersAutoSplit>
    create(req: Req<typeof IPC_CHANNELS.clustersCreate>): Res<typeof IPC_CHANNELS.clustersCreate>
    move(req: Req<typeof IPC_CHANNELS.clustersMove>): Res<typeof IPC_CHANNELS.clustersMove>
    removeMembers(req: Req<typeof IPC_CHANNELS.clustersRemoveMembers>): Res<typeof IPC_CHANNELS.clustersRemoveMembers>
    update(req: Req<typeof IPC_CHANNELS.clustersUpdate>): Res<typeof IPC_CHANNELS.clustersUpdate>
    remove(id: number): Res<typeof IPC_CHANNELS.clustersDelete>
    copyPrevious(territoryId: number): Res<typeof IPC_CHANNELS.clustersCopyPrevious>
    exportToExcel(territoryId: number): Res<typeof IPC_CHANNELS.clustersExport>
  }
}
