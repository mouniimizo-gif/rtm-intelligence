/**
 * Excel columns for customer import, the template and export. Export uses the same
 * headers, so an exported file can be edited and imported again.
 */

export type ImportColumnKey =
  | 'customerCode'
  | 'name'
  | 'customerType'
  | 'classification'
  | 'potentialScore'
  | 'status'
  | 'address'
  | 'governorate'
  | 'district'
  | 'latitude'
  | 'longitude'
  | 'coordinates'
  | 'phone'
  | 'notes'

export interface ImportColumn {
  key: ImportColumnKey
  header: string
  required: boolean
  /** Other header spellings accepted on import (compared case-insensitively). */
  aliases: string[]
  description: string
  example: string | number
  width: number
  /** Not included in the template / export; accepted on import only. */
  importOnly?: boolean
}

export const IMPORT_COLUMNS: ImportColumn[] = [
  { key: 'customerCode', header: 'Customer Code', required: true, aliases: ['code', 'outlet code', 'customer id', 'كود العميل', 'الكود'], description: 'Unique code of the outlet. Used to detect duplicates.', example: 'CAI-000123', width: 16 },
  { key: 'name', header: 'Customer Name', required: true, aliases: ['name', 'outlet name', 'store name', 'اسم العميل', 'الاسم'], description: 'Outlet name. Arabic or English.', example: 'سوبر ماركت الأمل', width: 30 },
  { key: 'customerType', header: 'Customer Type', required: true, aliases: ['type', 'outlet type', 'channel', 'نوع العميل'], description: 'One of the customer types configured in the app (name or code).', example: 'Supermarket', width: 18 },
  { key: 'classification', header: 'Classification', required: false, aliases: ['class', 'abc', 'التصنيف'], description: 'A, B or C. Leave empty if not classified.', example: 'A', width: 14 },
  { key: 'potentialScore', header: 'Potential Score', required: false, aliases: ['potential', 'score'], description: 'Number from 0 to 100.', example: 85, width: 15 },
  { key: 'status', header: 'Status', required: false, aliases: ['الحالة'], description: 'active, inactive, prospect or closed. Empty = active for new customers.', example: 'active', width: 12 },
  { key: 'address', header: 'Address', required: false, aliases: ['العنوان', 'street address'], description: 'Street address. Arabic or English.', example: '١٢ شارع التحرير، الدقي', width: 36 },
  { key: 'governorate', header: 'Governorate', required: false, aliases: ['gov', 'city', 'المحافظة'], description: 'Governorate, e.g. Cairo, Giza.', example: 'Giza', width: 16 },
  { key: 'district', header: 'District', required: false, aliases: ['area', 'zone', 'region', 'الحي', 'المنطقة'], description: 'District or area.', example: 'Dokki', width: 16 },
  { key: 'latitude', header: 'Latitude', required: false, aliases: ['lat', 'خط العرض'], description: 'Decimal degrees, e.g. 30.0384. Fill both latitude and longitude, or neither.', example: 30.0384, width: 13 },
  { key: 'longitude', header: 'Longitude', required: false, aliases: ['lng', 'long', 'lon', 'خط الطول'], description: 'Decimal degrees, e.g. 31.2101.', example: 31.2101, width: 13 },
  { key: 'coordinates', header: 'Coordinates', required: false, aliases: ['location', 'gps', 'lat, lng', 'lat,lng', 'الإحداثيات'], description: 'Optional alternative to Latitude/Longitude: "30.0384, 31.2101" as copied from Google Maps.', example: '30.0384, 31.2101', width: 22, importOnly: true },
  { key: 'phone', header: 'Phone', required: false, aliases: ['mobile', 'phone number', 'telephone', 'الهاتف', 'الموبايل'], description: 'Contact phone number.', example: '01001234567', width: 16 },
  { key: 'notes', header: 'Notes', required: false, aliases: ['comments', 'remarks', 'ملاحظات'], description: 'Free text.', example: '', width: 30 }
]

/** Extra columns written by Export. They are recognised and ignored on import. */
export const EXPORT_ONLY_HEADERS = ['Territory (active plan)', 'Internal ID', 'Created At', 'Updated At'] as const

export const TEMPLATE_COLUMNS = IMPORT_COLUMNS.filter((c) => !c.importOnly)

export const IMPORT_LIMITS = {
  maxFileBytes: 30 * 1024 * 1024,
  maxRows: 50_000,
  /** How many issues are sent to the screen; the error report file always has all of them. */
  maxIssuesShown: 500,
  sampleRows: 50
} as const

/** "Customer Code *" / " customer  code (required)" → "customer code" */
export function normalizeHeader(h: string): string {
  return h
    .normalize('NFC')
    .replace(/\(.*?\)/g, '')
    .replace(/\*/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase()
}

const headerLookup = new Map<string, ImportColumnKey>()
for (const c of IMPORT_COLUMNS) {
  headerLookup.set(normalizeHeader(c.header), c.key)
  for (const a of c.aliases) headerLookup.set(normalizeHeader(a), c.key)
}
/** Extra columns in the error report. Also ignored on import, so a fixed report can be imported directly. */
export const ERROR_REPORT_HEADERS = ['Import Errors', 'Excel Row'] as const
const exportOnly = new Set([...EXPORT_ONLY_HEADERS, ...ERROR_REPORT_HEADERS].map(normalizeHeader))

export function matchHeader(h: string): ImportColumnKey | 'export-only' | null {
  const n = normalizeHeader(h)
  if (exportOnly.has(n)) return 'export-only'
  return headerLookup.get(n) ?? null
}
