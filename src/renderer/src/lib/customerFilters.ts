import { useSyncExternalStore } from 'react'
import type { Classification, CustomerStatus } from '@shared/constants'
import type { CustomerFilter } from '@shared/types'

/**
 * Customer filters shared by the Customers list and the Geographic Explorer: a filter set on
 * one screen is still applied when you switch to the other. Kept in memory for the session.
 */
export interface CustomerFilterState {
  search: string
  typeId: string
  classification: string
  status: string
  governorate: string
  district: string
  coordinates: 'any' | 'with' | 'without'
}

export const EMPTY_FILTERS: CustomerFilterState = {
  search: '',
  typeId: '',
  classification: '',
  status: '',
  governorate: '',
  district: '',
  coordinates: 'any'
}

let state: CustomerFilterState = EMPTY_FILTERS
const listeners = new Set<() => void>()

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function getCustomerFilters(): CustomerFilterState {
  return state
}

export function setCustomerFilters(update: Partial<CustomerFilterState> | ((s: CustomerFilterState) => CustomerFilterState)): void {
  const next = typeof update === 'function' ? update(state) : { ...state, ...update }
  if (JSON.stringify(next) === JSON.stringify(state)) return
  state = next
  for (const l of listeners) l()
}

/** For tests. */
export function resetCustomerFilters(): void {
  state = EMPTY_FILTERS
  for (const l of listeners) l()
}

export function useCustomerFilters(): [CustomerFilterState, typeof setCustomerFilters] {
  return [useSyncExternalStore(subscribe, getCustomerFilters), setCustomerFilters]
}

export function filtersActive(f: CustomerFilterState, ignoreCoordinates = false): boolean {
  const a = ignoreCoordinates ? { ...f, coordinates: 'any' } : f
  return JSON.stringify(a) !== JSON.stringify(EMPTY_FILTERS)
}

/** Converts the UI filter state to the IPC filter. `search` is passed separately because the UI debounces it. */
export function toCustomerFilter(f: CustomerFilterState, search: string): CustomerFilter {
  return {
    search: search.trim() || undefined,
    customerTypeIds: f.typeId ? [Number(f.typeId)] : undefined,
    classifications: f.classification ? [f.classification as Classification | 'none'] : undefined,
    statuses: f.status ? [f.status as CustomerStatus] : undefined,
    governorate: f.governorate || undefined,
    district: f.district || undefined,
    coordinates: f.coordinates
  }
}
