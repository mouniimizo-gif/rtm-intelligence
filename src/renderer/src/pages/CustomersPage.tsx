import { useCallback, useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { AlertTriangle, ArrowDown, ArrowUp, Download, Plus, Search, Settings2, CheckCircle2 } from 'lucide-react'
import { CLASSIFICATIONS, CUSTOMER_STATUSES, type Classification, type CustomerStatus } from '@shared/constants'
import type { Customer, CustomerFacets, CustomerFilter, CustomerListResult, CustomerSortField, CustomerType } from '@shared/types'
import { CustomerFormDialog } from '../components/CustomerFormDialog'
import { CustomerTypesDialog } from '../components/CustomerTypesDialog'
import { useDebounced } from '../lib/useDebounced'
import { formatNumber } from '../lib/format'
import { STATUS_LABELS } from '../lib/labels'

const PAGE_SIZES = [50, 100, 250] as const

interface Filters {
  search: string
  typeId: string
  classification: string
  status: string
  governorate: string
  coordinates: 'any' | 'with' | 'without'
}

const EMPTY_FILTERS: Filters = { search: '', typeId: '', classification: '', status: '', governorate: '', coordinates: 'any' }

function toFilter(f: Filters, search: string): CustomerFilter {
  return {
    search: search.trim() || undefined,
    customerTypeIds: f.typeId ? [Number(f.typeId)] : undefined,
    classifications: f.classification ? [f.classification as Classification | 'none'] : undefined,
    statuses: f.status ? [f.status as CustomerStatus] : undefined,
    governorate: f.governorate || undefined,
    coordinates: f.coordinates
  }
}

const COLUMNS: { key: CustomerSortField | null; label: string; className?: string }[] = [
  { key: 'customerCode', label: 'Code' },
  { key: 'name', label: 'Name' },
  { key: 'customerType', label: 'Type' },
  { key: 'classification', label: 'Class' },
  { key: 'potentialScore', label: 'Potential', className: 'num' },
  { key: 'status', label: 'Status' },
  { key: 'governorate', label: 'Governorate' },
  { key: 'district', label: 'District' },
  { key: null, label: 'Coordinates' },
  { key: null, label: 'Territory' }
]

export function CustomersPage() {
  const [filters, setFilters] = useState<Filters>(EMPTY_FILTERS)
  const search = useDebounced(filters.search, 250)
  const [sort, setSort] = useState<{ by: CustomerSortField; dir: 'asc' | 'desc' }>({ by: 'customerCode', dir: 'asc' })
  const [page, setPage] = useState(0)
  const [pageSize, setPageSize] = useState<number>(100)
  const [result, setResult] = useState<CustomerListResult | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [types, setTypes] = useState<CustomerType[]>([])
  const [facets, setFacets] = useState<CustomerFacets | null>(null)
  const [editing, setEditing] = useState<Customer | 'new' | null>(null)
  const [showTypes, setShowTypes] = useState(false)
  const [message, setMessage] = useState<{ kind: 'success' | 'error'; text: string } | null>(null)
  const [reloadTick, setReloadTick] = useState(0)

  const loadMeta = useCallback(async () => {
    const [t, f] = await Promise.all([window.rtm.customerTypes.list(), window.rtm.customers.facets()])
    if (t.ok) setTypes(t.data)
    if (f.ok) setFacets(f.data)
  }, [])

  useEffect(() => {
    void loadMeta()
  }, [loadMeta])

  // Any filter change goes back to the first page.
  useEffect(() => setPage(0), [search, filters.typeId, filters.classification, filters.status, filters.governorate, filters.coordinates, pageSize])

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    window.rtm.customers
      .list({ ...toFilter(filters, search), sortBy: sort.by, sortDir: sort.dir, offset: page * pageSize, limit: pageSize })
      .then((res) => {
        if (cancelled) return
        if (res.ok) {
          setResult(res.data)
          setError(null)
        } else setError(res.error.message)
      })
      .catch((err: unknown) => !cancelled && setError(err instanceof Error ? err.message : String(err)))
      .finally(() => !cancelled && setLoading(false))
    return () => {
      cancelled = true
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [search, filters.typeId, filters.classification, filters.status, filters.governorate, filters.coordinates, sort, page, pageSize, reloadTick])

  const setFilter = <K extends keyof Filters>(key: K, value: Filters[K]) => setFilters((f) => ({ ...f, [key]: value }))
  const filtersActive = JSON.stringify(filters) !== JSON.stringify(EMPTY_FILTERS)
  const total = result?.total ?? 0
  const pageCount = Math.max(1, Math.ceil(total / pageSize))

  function toggleSort(key: CustomerSortField) {
    setSort((s) => (s.by === key ? { by: key, dir: s.dir === 'asc' ? 'desc' : 'asc' } : { by: key, dir: 'asc' }))
  }

  async function exportFiltered() {
    setMessage(null)
    const res = await window.rtm.customers.exportToExcel(toFilter(filters, filters.search))
    if (!res.ok) setMessage({ kind: 'error', text: res.error.message })
    else if (!res.data.cancelled) setMessage({ kind: 'success', text: `Exported ${formatNumber(res.data.rowCount)} customers to ${res.data.filePath}` })
  }

  function onSaved(c: Customer, isNew: boolean) {
    setEditing(null)
    setMessage({ kind: 'success', text: `${isNew ? 'Added' : 'Saved'} customer ${c.customerCode} – ${c.name}` })
    setReloadTick((t) => t + 1)
    void loadMeta()
  }

  const noCustomersAtAll = result !== null && result.total === 0 && !filtersActive

  return (
    <div className="page customers-page">
      <div className="toolbar">
        <div className="search">
          <Search size={15} aria-hidden="true" />
          <input className="input" type="search" dir="auto" placeholder="Search code, name, address, area or phone (Arabic or English)"
            aria-label="Search customers" value={filters.search} onChange={(e) => setFilter('search', e.target.value)} />
        </div>
        <select className="select" aria-label="Filter by type" value={filters.typeId} onChange={(e) => setFilter('typeId', e.target.value)}>
          <option value="">All types</option>
          {types.map((t) => <option key={t.id} value={t.id}>{t.name}{t.isActive ? '' : ' (inactive)'}</option>)}
        </select>
        <select className="select" aria-label="Filter by classification" value={filters.classification} onChange={(e) => setFilter('classification', e.target.value)}>
          <option value="">All classes</option>
          {CLASSIFICATIONS.map((c) => <option key={c} value={c}>Class {c}</option>)}
          <option value="none">Not classified</option>
        </select>
        <select className="select" aria-label="Filter by status" value={filters.status} onChange={(e) => setFilter('status', e.target.value)}>
          <option value="">All statuses</option>
          {CUSTOMER_STATUSES.map((s) => <option key={s} value={s}>{STATUS_LABELS[s]}</option>)}
        </select>
        <select className="select" aria-label="Filter by governorate" value={filters.governorate} onChange={(e) => setFilter('governorate', e.target.value)}>
          <option value="">All governorates</option>
          {facets?.governorates.map((g) => <option key={g} value={g}>{g}</option>)}
        </select>
        <select className="select" aria-label="Filter by coordinates" value={filters.coordinates} onChange={(e) => setFilter('coordinates', e.target.value as Filters['coordinates'])}>
          <option value="any">Any location</option>
          <option value="with">With coordinates</option>
          <option value="without">Missing coordinates</option>
        </select>
        {filtersActive && <button type="button" className="button-link" onClick={() => setFilters(EMPTY_FILTERS)}>Clear filters</button>}
        <span className="toolbar-spacer" />
        <button type="button" className="button" onClick={() => setShowTypes(true)}><Settings2 size={15} aria-hidden="true" /> Customer types</button>
        <button type="button" className="button" onClick={() => void exportFiltered()} disabled={total === 0}><Download size={15} aria-hidden="true" /> Export to Excel</button>
        <button type="button" className="button button-primary" onClick={() => setEditing('new')} disabled={types.length === 0}><Plus size={15} aria-hidden="true" /> Add customer</button>
      </div>

      {message && (
        <div className={`notice ${message.kind === 'success' ? 'notice-success' : 'notice-error'}`} role="status">
          {message.kind === 'success' ? <CheckCircle2 size={16} aria-hidden="true" /> : <AlertTriangle size={16} aria-hidden="true" />}
          <span style={{ flex: 1 }}>{message.text}</span>
          <button type="button" className="button-link" onClick={() => setMessage(null)}>Dismiss</button>
        </div>
      )}
      {error && <div className="alert alert-error" role="alert"><AlertTriangle size={18} aria-hidden="true" /><span>Could not load customers: {error}</span></div>}

      <section className="card table-card" aria-busy={loading}>
        {noCustomersAtAll ? (
          <div className="empty-state">
            <h3>No customers yet</h3>
            <p>Add outlets one by one, or load your full outlet list from Excel.</p>
            <div className="actions">
              <button type="button" className="button button-primary" onClick={() => setEditing('new')}><Plus size={15} aria-hidden="true" /> Add customer</button>
              <Link className="button" to="/import-export">Import from Excel</Link>
            </div>
          </div>
        ) : (
          <>
            <div className="table-scroll">
              <table className="data-table">
                <thead>
                  <tr>
                    {COLUMNS.map((c) => (
                      <th key={c.label} className={c.className} aria-sort={c.key && sort.by === c.key ? (sort.dir === 'asc' ? 'ascending' : 'descending') : undefined}>
                        {c.key ? (
                          <button type="button" onClick={() => toggleSort(c.key as CustomerSortField)}>
                            {c.label}
                            {sort.by === c.key && (sort.dir === 'asc' ? <ArrowUp size={12} aria-hidden="true" /> : <ArrowDown size={12} aria-hidden="true" />)}
                          </button>
                        ) : c.label}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {result?.rows.map((c) => (
                    <tr key={c.id} className="clickable" tabIndex={0} onClick={() => setEditing(c)}
                      onKeyDown={(e) => e.key === 'Enter' && setEditing(c)} aria-label={`Edit ${c.customerCode} ${c.name}`}>
                      <td>{c.customerCode}</td>
                      <td dir="auto" title={c.name}>{c.name}</td>
                      <td>{c.customerTypeName}</td>
                      <td>{c.classification ? <span className={`chip chip-${c.classification}`}>{c.classification}</span> : <span className="muted">—</span>}</td>
                      <td className="num">{c.potentialScore ?? '—'}</td>
                      <td><span className={`chip chip-${c.status}`}>{STATUS_LABELS[c.status]}</span></td>
                      <td dir="auto">{c.governorate ?? ''}</td>
                      <td dir="auto">{c.district ?? ''}</td>
                      <td>{c.latitude !== null ? `${c.latitude.toFixed(5)}, ${c.longitude?.toFixed(5)}` : <span className="chip chip-warning">Missing</span>}</td>
                      <td>{c.territoryName ?? <span className="muted">—</span>}</td>
                    </tr>
                  ))}
                  {result && result.rows.length === 0 && (
                    <tr><td colSpan={COLUMNS.length} className="empty-state">No customers match these filters.</td></tr>
                  )}
                </tbody>
              </table>
            </div>
            <footer className="table-footer">
              <span>
                {total === 0 ? '0 customers' : `${formatNumber(page * pageSize + 1)}–${formatNumber(Math.min(total, (page + 1) * pageSize))} of ${formatNumber(total)} customers`}
                {loading && ' · Loading…'}
              </span>
              <span className="toolbar-spacer" />
              <label>
                Rows per page{' '}
                <select className="select" value={pageSize} onChange={(e) => setPageSize(Number(e.target.value))}>
                  {PAGE_SIZES.map((s) => <option key={s} value={s}>{s}</option>)}
                </select>
              </label>
              <button type="button" className="button button-small" disabled={page === 0} onClick={() => setPage((p) => p - 1)}>Previous</button>
              <span>Page {page + 1} of {pageCount}</span>
              <button type="button" className="button button-small" disabled={page + 1 >= pageCount} onClick={() => setPage((p) => p + 1)}>Next</button>
            </footer>
          </>
        )}
      </section>

      {editing && (
        <CustomerFormDialog
          customer={editing === 'new' ? null : editing}
          types={types}
          facets={facets}
          onClose={() => setEditing(null)}
          onSaved={(c) => onSaved(c, editing === 'new')}
        />
      )}
      {showTypes && (
        <CustomerTypesDialog types={types} onClose={() => setShowTypes(false)} onChanged={() => { void loadMeta(); setReloadTick((t) => t + 1) }} />
      )}
    </div>
  )
}
