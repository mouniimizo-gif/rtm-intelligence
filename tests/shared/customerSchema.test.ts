import { describe, expect, it } from 'vitest'
import { coordinateWarnings, customerInputSchema, parseCoordinatePair, parseLooseNumber } from '../../src/shared/customerSchema'
import { codeKey, normalizeForSearch, toLatinDigits } from '../../src/shared/text'

const base = {
  customerCode: ' CAI-001 ',
  name: '  سوبر   ماركت النور ',
  customerTypeId: 1,
  classification: 'A' as const,
  potentialScore: 80,
  status: 'active' as const,
  address: '',
  governorate: 'Cairo',
  district: null,
  latitude: 30.05,
  longitude: 31.24,
  phone: '01001234567',
  notes: undefined
}

describe('customer validation', () => {
  it('cleans text: trims, collapses spaces, empty → null', () => {
    const v = customerInputSchema.parse(base)
    expect(v.customerCode).toBe('CAI-001')
    expect(v.name).toBe('سوبر ماركت النور')
    expect(v.address).toBeNull()
    expect(v.notes).toBeNull()
  })

  it('converts Arabic digits in customer codes', () => {
    expect(customerInputSchema.parse({ ...base, customerCode: 'ك-١٢٣' }).customerCode).toBe('ك-123')
  })

  it('requires code, name and type', () => {
    const r = customerInputSchema.safeParse({ ...base, customerCode: '  ', name: '', customerTypeId: 0 })
    expect(r.success).toBe(false)
    const paths = r.error!.issues.map((i) => i.path[0])
    expect(paths).toEqual(expect.arrayContaining(['customerCode', 'name', 'customerTypeId']))
  })

  it('validates ranges and the latitude/longitude pair', () => {
    expect(customerInputSchema.safeParse({ ...base, potentialScore: 101 }).success).toBe(false)
    expect(customerInputSchema.safeParse({ ...base, latitude: 91 }).success).toBe(false)
    expect(customerInputSchema.safeParse({ ...base, longitude: null }).success).toBe(false)
    expect(customerInputSchema.safeParse({ ...base, latitude: 0, longitude: 0 }).success).toBe(false)
    expect(customerInputSchema.safeParse({ ...base, latitude: null, longitude: null }).success).toBe(true)
  })

  it('rejects unknown fields (strict)', () => {
    expect(customerInputSchema.safeParse({ ...base, id: 5 }).success).toBe(false)
  })

  it('warns about locations outside Egypt and swapped coordinates', () => {
    expect(coordinateWarnings(30.05, 31.24)).toEqual([])
    expect(coordinateWarnings(31.24, 30.05)).toEqual([])
    expect(coordinateWarnings(31.24, 29.9)[0]).toBeUndefined()
    expect(coordinateWarnings(31.5, 30.0)).toEqual([])
    expect(coordinateWarnings(32.5, 29.0)[0]).toMatch(/swapped|outside/)
    expect(coordinateWarnings(29.95, 31.2)).toEqual([])
    expect(coordinateWarnings(31.2, 29.95)).toEqual([]) // Alexandria-ish, valid as-is
    expect(coordinateWarnings(48.85, 2.35)).toEqual(['Location is outside Egypt'])
  })
})

describe('number parsing', () => {
  it('accepts Arabic digits, comma decimals and percent', () => {
    expect(parseLooseNumber('٣٠٫٠٥')).toBe(30.05)
    expect(parseLooseNumber('30,0512')).toBe(30.0512)
    expect(parseLooseNumber('85%', true)).toBe(85)
    expect(parseLooseNumber(' ')).toBeUndefined()
    expect(parseLooseNumber(null)).toBeUndefined()
    expect(parseLooseNumber('abc')).toBeNaN()
    expect(parseLooseNumber('1,234,5')).toBeNaN()
  })

  it('splits "lat, lng" pairs', () => {
    expect(parseCoordinatePair('30.0444, 31.2357')).toEqual({ lat: 30.0444, lng: 31.2357 })
    expect(parseCoordinatePair('(30.0444,31.2357)')).toEqual({ lat: 30.0444, lng: 31.2357 })
    expect(parseCoordinatePair('somewhere')).toBeNull()
    expect(parseCoordinatePair('')).toBeUndefined()
  })
})

describe('text normalisation', () => {
  it('folds Arabic spelling variants for search', () => {
    expect(normalizeForSearch('مكتبة الأمل')).toBe(normalizeForSearch('مكتبه الامل'))
    expect(normalizeForSearch('إسلام')).toBe(normalizeForSearch('اسلام'))
    expect(normalizeForSearch('مستشفى')).toBe(normalizeForSearch('مستشفي'))
    expect(normalizeForSearch('Kiosk ١٢')).toBe('kiosk 12')
  })
  it('compares codes ignoring case and digit script', () => {
    expect(codeKey('cai-٠٠١')).toBe(codeKey('CAI-001'))
    expect(toLatinDigits('٠١٢٣٤٥٦٧٨٩')).toBe('0123456789')
  })
})
