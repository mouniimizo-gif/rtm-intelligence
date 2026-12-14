import type { ReactNode } from 'react'
import { Search } from 'lucide-react'
import { CLASSIFICATIONS, CUSTOMER_STATUSES } from '@shared/constants'
import type { CustomerFacets, CustomerType } from '@shared/types'
import { EMPTY_FILTERS, filtersActive, useCustomerFilters, type CustomerFilterState } from '../lib/customerFilters'
import { STATUS_LABELS } from '../lib/labels'

interface Props {
  types: CustomerType[]
  facets: CustomerFacets | null
  /** The map always shows located customers, so it hides the coordinates filter. */
  showCoordinates?: boolean
  /** Extra controls placed at the right end of the bar. */
  children?: ReactNode
}

/** Search and filter controls shared by the Customers list and the Geographic Explorer. */
export function CustomerFilterBar({ types, facets, showCoordinates = true, children }: Props) {
  const [filters, setFilters] = useCustomerFilters()
  const set = <K extends keyof CustomerFilterState>(key: K, value: CustomerFilterState[K]) => setFilters({ [key]: value })
  const districts = (facets?.districts ?? [])
    .filter((d) => !filters.governorate || (d.governorate ?? '').toLowerCase() === filters.governorate.toLowerCase())
    .map((d) => d.district)
  const uniqueDistricts = [...new Set(districts)]

  function clear() {
    setFilters(showCoordinates ? EMPTY_FILTERS : { ...EMPTY_FILTERS, coordinates: filters.coordinates })
  }

  return (
    <div className="toolbar">
      <div className="search">
        <Search size={15} aria-hidden="true" />
        <input className="input" type="search" dir="auto" placeholder="Search code, name, address, area or phone (Arabic or English)"
          aria-label="Search customers" value={filters.search} onChange={(e) => set('search', e.target.value)} />
      </div>
      <select className="select" aria-label="Filter by type" value={filters.typeId} onChange={(e) => set('typeId', e.target.value)}>
        <option value="">All types</option>
        {types.map((t) => <option key={t.id} value={t.id}>{t.name}{t.isActive ? '' : ' (inactive)'}</option>)}
      </select>
      <select className="select" aria-label="Filter by classification" value={filters.classification} onChange={(e) => set('classification', e.target.value)}>
        <option value="">All classes</option>
        {CLASSIFICATIONS.map((c) => <option key={c} value={c}>Class {c}</option>)}
        <option value="none">Not classified</option>
      </select>
      <select className="select" aria-label="Filter by status" value={filters.status} onChange={(e) => set('status', e.target.value)}>
        <option value="">All statuses</option>
        {CUSTOMER_STATUSES.map((s) => <option key={s} value={s}>{STATUS_LABELS[s]}</option>)}
      </select>
      <select className="select" aria-label="Filter by governorate" value={filters.governorate}
        onChange={(e) => setFilters({ governorate: e.target.value, district: '' })}>
        <option value="">All governorates</option>
        {facets?.governorates.map((g) => <option key={g} value={g}>{g}</option>)}
      </select>
      <select className="select" aria-label="Filter by district" value={filters.district} onChange={(e) => set('district', e.target.value)}
        disabled={uniqueDistricts.length === 0 && !filters.district}>
        <option value="">All districts</option>
        {filters.district && !uniqueDistricts.includes(filters.district) && <option value={filters.district}>{filters.district}</option>}
        {uniqueDistricts.map((d) => <option key={d} value={d}>{d}</option>)}
      </select>
      {showCoordinates && (
        <select className="select" aria-label="Filter by coordinates" value={filters.coordinates} onChange={(e) => set('coordinates', e.target.value as CustomerFilterState['coordinates'])}>
          <option value="any">Any location</option>
          <option value="with">With coordinates</option>
          <option value="without">Missing coordinates</option>
        </select>
      )}
      {filtersActive(filters, !showCoordinates) && <button type="button" className="button-link" onClick={clear}>Clear filters</button>}
      {children && <span className="toolbar-spacer" />}
      {children}
    </div>
  )
}
