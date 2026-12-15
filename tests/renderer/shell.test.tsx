import { describe, expect, it, vi } from 'vitest'
import { render, screen, within } from '@testing-library/react'
import { App } from '../../src/renderer/src/App'
import { MODULES } from '../../src/renderer/src/lib/modules'
import { installMockApi } from './mockApi'

// Leaflet needs a real browser (covered by the end-to-end test).
vi.mock('../../src/renderer/src/components/territories/TerritoryMap', () => ({ TerritoryMap: () => <div data-testid="map" /> }))

describe('App shell', () => {
  it('lists all 10 modules in the sidebar', async () => {
    installMockApi()
    render(<App />)
    const nav = screen.getByRole('navigation')
    expect(MODULES).toHaveLength(10)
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
    expect(screen.queryAllByText('Soon')).toHaveLength(MODULES.filter((m) => m.status === 'planned').length)
  })

  it('opens Territory Management with the Auto Allocation dialog from the Auto Allocation menu item', async () => {
    const api = installMockApi()
    const failed = async () => ({ ok: false as const, error: { code: 'INTERNAL_ERROR' as const, message: 'offline' } })
    api.allocation.info = failed
    api.settings.get = failed
    window.location.hash = '#/auto-allocation'
    render(<App />)
    expect(await screen.findByRole('heading', { level: 1, name: 'Auto Allocation' })).toBeInTheDocument()
    expect(await screen.findByRole('dialog', { name: 'Auto allocate territories' })).toBeInTheDocument()
  })
})
