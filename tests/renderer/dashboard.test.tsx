import { describe, expect, it } from 'vitest'
import { render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { DashboardPage } from '../../src/renderer/src/pages/DashboardPage'
import { DEMO_DASHBOARD_SUMMARY, percent, selectDashboardData } from '../../src/renderer/src/lib/demoData'
import { EMPTY_SUMMARY, installMockApi } from './mockApi'

function renderDashboard() {
  return render(<MemoryRouter><DashboardPage /></MemoryRouter>)
}

describe('selectDashboardData', () => {
  it('uses demo data only when the database is empty', () => {
    expect(selectDashboardData(EMPTY_SUMMARY)).toEqual({ data: DEMO_DASHBOARD_SUMMARY, isDemo: true })
    const real = { ...EMPTY_SUMMARY, totalCustomers: 5 }
    expect(selectDashboardData(real)).toEqual({ data: real, isDemo: false })
  })

  it('computes percentages safely', () => {
    expect(percent(1, 3)).toBe(33.3)
    expect(percent(5, 0)).toBeNull()
  })
})

describe('DashboardPage', () => {
  it('shows a clear demo-data banner when the database has no customers', async () => {
    installMockApi(EMPTY_SUMMARY)
    renderDashboard()
    expect(await screen.findByText(/Demo data — for illustration only/)).toBeInTheDocument()
    expect(screen.getAllByText('Demo').length).toBeGreaterThanOrEqual(4)
    expect(screen.getByText('10,480')).toBeInTheDocument()
  })

  it('shows real figures without any demo labels when data exists', async () => {
    installMockApi({
      ...EMPTY_SUMMARY,
      totalCustomers: 2,
      activeCustomers: 2,
      customersWithCoordinates: 1,
      customersByType: [{ label: 'Kiosk', count: 2 }],
      topGovernorates: [{ label: 'الجيزة', count: 2 }]
    })
    renderDashboard()
    expect(await screen.findByText('50.0%')).toBeInTheDocument()
    expect(screen.queryByText(/Demo data/)).not.toBeInTheDocument()
    expect(screen.queryByText('Demo')).not.toBeInTheDocument()
    expect(screen.getByText('الجيزة')).toBeInTheDocument()
    expect(screen.getByText('No active territory plan')).toBeInTheDocument()
  })

  it('shows an error with a retry button when loading fails', async () => {
    installMockApi(new Error('database locked'))
    renderDashboard()
    expect(await screen.findByRole('alert')).toHaveTextContent('database locked')
    expect(screen.getByRole('button', { name: 'Retry' })).toBeInTheDocument()
  })
})
