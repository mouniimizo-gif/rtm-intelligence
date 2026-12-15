import { describe, expect, it } from 'vitest'
import { render, screen, within } from '@testing-library/react'
import { App } from '../../src/renderer/src/App'
import { MODULES } from '../../src/renderer/src/lib/modules'
import { installMockApi } from './mockApi'

describe('App shell', () => {
  it('lists all 9 modules in the sidebar', async () => {
    installMockApi()
    render(<App />)
    const nav = screen.getByRole('navigation')
    expect(MODULES).toHaveLength(9)
    for (const m of MODULES) {
      expect(within(nav).getByText(m.label)).toBeInTheDocument()
    }
    expect(await screen.findByText(/Local database:/)).toBeInTheDocument()
  })

  it('opens the dashboard by default and marks unbuilt modules as coming soon', async () => {
    installMockApi()
    window.location.hash = ''
    render(<App />)
    expect(await screen.findByRole('heading', { level: 1, name: 'Dashboard' })).toBeInTheDocument()
    expect(screen.getAllByText('Soon')).toHaveLength(MODULES.filter((m) => m.status === 'planned').length)
  })

  it('shows the planned-features page for an unbuilt module', async () => {
    installMockApi()
    window.location.hash = '#/auto-allocation'
    render(<App />)
    expect(await screen.findByText(/This module is planned/)).toBeInTheDocument()
    expect(screen.getByText(/Balance by outlet count, potential or workload/)).toBeInTheDocument()
  })
})
