import { describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { CustomersPage } from '../../src/renderer/src/pages/CustomersPage'
import type { Customer, CustomerType } from '../../src/shared/types'
import { installMockApi } from './mockApi'

const TYPES: CustomerType[] = [
  { id: 1, code: 'KIOSK', name: 'Kiosk', sortOrder: 10, isActive: true },
  { id: 2, code: 'CAFE', name: 'Cafe', sortOrder: 20, isActive: false }
]

const CUSTOMER: Customer = {
  id: 7, uid: '00000000-0000-4000-8000-000000000007', customerCode: 'CAI-7', name: 'سوبر ماركت النور', customerTypeId: 1,
  customerTypeName: 'Kiosk', classification: 'A', potentialScore: 80, status: 'active', address: null, governorate: 'Cairo',
  district: 'Maadi', latitude: null, longitude: null, phone: null, notes: null, territoryName: null,
  createdAt: '2026-12-14T10:00:00.000Z', updatedAt: '2026-12-14T10:00:00.000Z'
}

function setup(rows: Customer[] = [CUSTOMER]) {
  const api = installMockApi()
  api.customerTypes.list = vi.fn(async () => ({ ok: true as const, data: TYPES }))
  api.customers.list = vi.fn(async () => ({ ok: true as const, data: { rows, total: rows.length, offset: 0, limit: 100 } }))
  render(<MemoryRouter><CustomersPage /></MemoryRouter>)
  return api
}

describe('CustomersPage', () => {
  it('shows an empty state with Add and Import actions when there are no customers', async () => {
    setup([])
    expect(await screen.findByText('No customers yet')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Import from Excel' })).toHaveAttribute('href', '/import-export')
  })

  it('lists customers with Arabic names and flags missing coordinates', async () => {
    setup()
    const row = await screen.findByRole('row', { name: /CAI-7/ })
    expect(within(row).getByText('سوبر ماركت النور')).toHaveAttribute('dir', 'auto')
    expect(within(row).getByText('Missing')).toBeInTheDocument()
    expect(screen.getByText('1–1 of 1 customers')).toBeInTheDocument()
  })

  it('sends search and filters to the main process (search is debounced)', async () => {
    const api = setup()
    await screen.findByRole('row', { name: /CAI-7/ })
    fireEvent.change(screen.getByLabelText('Filter by classification'), { target: { value: 'none' } })
    fireEvent.change(screen.getByLabelText('Search customers'), { target: { value: 'النور' } })
    await waitFor(() =>
      expect(api.customers.list).toHaveBeenLastCalledWith(expect.objectContaining({ search: 'النور', classifications: ['none'], offset: 0 }))
    )
  })

  it('validates the add form before sending and does not offer deactivated types', async () => {
    const api = setup()
    fireEvent.click(await screen.findByRole('button', { name: /Add customer/ }))
    const dialog = await screen.findByRole('dialog', { name: 'Add customer' })
    expect(within(dialog).queryByRole('option', { name: /Cafe/ })).toBeNull()
    fireEvent.change(within(dialog).getByLabelText(/Latitude/), { target: { value: '30.1' } })
    fireEvent.click(within(dialog).getAllByRole('button', { name: 'Add customer' }).at(-1)!)
    expect(await within(dialog).findByText('Customer code is required')).toBeInTheDocument()
    expect(within(dialog).getByText('Enter both latitude and longitude, or leave both empty')).toBeInTheDocument()
    expect(api.customers.create).not.toHaveBeenCalled()
  })

  it('splits a pasted "lat, lng" pair and saves a new customer', async () => {
    const api = setup()
    api.customers.create = vi.fn(async () => ({ ok: true as const, data: { ...CUSTOMER, id: 8, customerCode: 'NEW-1', name: 'كشك' } }))
    fireEvent.click(await screen.findByRole('button', { name: /Add customer/ }))
    const dialog = await screen.findByRole('dialog')
    fireEvent.change(within(dialog).getByLabelText(/Customer code/), { target: { value: 'NEW-1' } })
    fireEvent.change(within(dialog).getByLabelText(/Customer name/), { target: { value: 'كشك' } })
    fireEvent.change(within(dialog).getByLabelText(/Latitude/), { target: { value: '30.0444, 31.2357' } })
    expect(within(dialog).getByLabelText(/Longitude/)).toHaveValue('31.2357')
    fireEvent.click(within(dialog).getAllByRole('button', { name: 'Add customer' }).at(-1)!)
    await waitFor(() => expect(api.customers.create).toHaveBeenCalledWith(expect.objectContaining({ customerCode: 'NEW-1', name: 'كشك', customerTypeId: 1, latitude: 30.0444, longitude: 31.2357 })))
    expect(await screen.findByText(/Added customer NEW-1/)).toBeInTheDocument()
  })

  it('shows a duplicate-code error from the main process inside the edit form', async () => {
    const api = setup()
    api.customers.update = vi.fn(async () => ({ ok: false as const, error: { code: 'CONFLICT' as const, message: 'Customer code "CAI-8" is already used by another customer.' } }))
    fireEvent.click(await screen.findByRole('row', { name: /CAI-7/ }))
    const dialog = await screen.findByRole('dialog', { name: 'Edit customer CAI-7' })
    expect(within(dialog).getByLabelText(/Customer name/)).toHaveValue('سوبر ماركت النور')
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save changes' }))
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('already used')
    expect(api.customers.update).toHaveBeenCalledWith(expect.objectContaining({ id: 7 }))
  })
})
