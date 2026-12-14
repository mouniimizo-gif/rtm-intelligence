import type ExcelJS from 'exceljs'

/** A cell value reduced to what the importer needs. */
export type RawCell = string | number | null | { excelError: string }

/** Converts any ExcelJS cell value (rich text, formula, hyperlink, date…) to text or a number. */
export function cellToRaw(value: ExcelJS.CellValue): RawCell {
  if (value === null || value === undefined) return null
  if (typeof value === 'number') return Number.isFinite(value) ? value : null
  if (typeof value === 'string') return value
  if (typeof value === 'boolean') return value ? 'TRUE' : 'FALSE'
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value.toISOString().slice(0, 10)
  if (typeof value === 'object') {
    if ('error' in value) return { excelError: String(value.error) }
    if ('richText' in value && Array.isArray(value.richText)) return value.richText.map((r) => r.text).join('')
    if ('formula' in value || 'sharedFormula' in value) {
      const result = (value as { result?: unknown }).result
      return result === undefined ? null : cellToRaw(result as ExcelJS.CellValue)
    }
    if ('text' in value) return cellToRaw((value as { text: ExcelJS.CellValue }).text)
  }
  return null
}

export function isBlank(c: RawCell): boolean {
  return c === null || (typeof c === 'string' && c.trim() === '')
}

/** Text form of a cell. Whole numbers keep no decimals ("123", not "123.0"). */
export function rawToText(c: RawCell): string | null {
  if (c === null) return null
  if (typeof c === 'number') return Number.isInteger(c) ? BigInt(c).toString() : String(c)
  if (typeof c === 'string') return c
  return null
}
