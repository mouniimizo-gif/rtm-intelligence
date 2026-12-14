import { describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { ImportExportPage } from '../../src/renderer/src/pages/ImportExportPage'
import type { ImportPreview } from '../../src/shared/types'
import { installMockApi } from './mockApi'

const PREVIEW: ImportPreview = {
  token: '11111111-1111-4111-8111-111111111111', fileName: 'outlets.xlsx', sheetName: 'Customers', totalRows: 5,
  newRows: 2, existingRows: 2, errorRows: 1, warningRows: 1, ignoredColumns: ['Salesman'], missingOptionalColumns: [],
  issues: [
    { row: 4, column: 'Customer Type', severity: 'error', message: 'Unknown customer type "Hyper"' },
    { row: 5, column: 'Latitude', severity: 'warning', message: 'Location is outside Egypt' }
  ],
  totalIssues: 2,
  sample: [{ row: 2, customerCode: 'C-1', name: 'كشك', customerType: 'Kiosk', classification: 'A', governorate: '', district: '', latitude: null, longitude: null, action: 'new', hasWarning: false }]
}

describe('ImportExportPage', () => {
  it('previews a file, lets the user choose skip/update, and imports', async () => {
    const api = installMockApi()
    api.import.preview = vi.fn(async () => ({ ok: true as const, data: PREVIEW }))
    api.import.commit = vi.fn(async () => ({ ok: true as const, data: { batchId: 1, inserted: 2, updated: 2, skippedExisting: 0, errorRows: 1, backupFileName: 'rtm-backup-x-pre-import.db' } }))
    render(<MemoryRouter><ImportExportPage /></MemoryRouter>)

    fireEvent.click(screen.getByRole('button', { name: /Choose Excel file/ }))
    expect(await screen.findByText(/outlets.xlsx/)).toBeInTheDocument()
    expect(screen.getByText(/Columns not recognised \(ignored\): Salesman/)).toBeInTheDocument()
    expect(screen.getByText('Unknown customer type "Hyper"')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Import 2 customers' })).toBeEnabled()

    fireEvent.click(screen.getByLabelText(/Update/))
    fireEvent.click(screen.getByRole('button', { name: 'Import 4 customers' }))
    await waitFor(() => expect(api.import.commit).toHaveBeenCalledWith({ token: PREVIEW.token, duplicateMode: 'update' }))
    expect(await screen.findByText('Import complete.')).toBeInTheDocument()
    expect(screen.getByText(/rtm-backup-x-pre-import.db/)).toBeInTheDocument()
  })

  it('shows file errors returned by the main process', async () => {
    const api = installMockApi()
    api.import.preview = vi.fn(async () => ({ ok: false as const, error: { code: 'VALIDATION_ERROR' as const, message: 'Required column is missing: Customer Type.' } }))
    render(<MemoryRouter><ImportExportPage /></MemoryRouter>)
    fireEvent.click(screen.getByRole('button', { name: /Choose Excel file/ }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Required column is missing')
  })

  it('does nothing visible when the file dialog is cancelled', async () => {
    const api = installMockApi()
    api.import.preview = vi.fn(async () => ({ ok: true as const, data: null }))
    render(<MemoryRouter><ImportExportPage /></MemoryRouter>)
    fireEvent.click(screen.getByRole('button', { name: /Choose Excel file/ }))
    await waitFor(() => expect(api.import.preview).toHaveBeenCalled())
    expect(screen.queryByLabelText('Import preview')).toBeNull()
  })
})
