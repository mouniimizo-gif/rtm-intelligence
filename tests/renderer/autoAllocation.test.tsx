import { describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { AllocationInfo, AutoAllocationResult, TerritoryPlanSummary } from '../../src/shared/types'
import { AutoAllocationDialog } from '../../src/renderer/src/components/territories/AutoAllocationDialog'
import { defaultAllocationName, formatDeviation, formatLoad } from '../../src/renderer/src/lib/allocationLogic'
import { installMockApi } from './mockApi'

const INFO: AllocationInfo = {
  outlets: 1200, active: 1000, prospects: 150, inactive: 50, locations: 1180, withoutCoordinates: 7, withPotential: 900,
  activePlan: { id: 3, name: 'Cairo 2027', version: 2, territoryCount: 8, pins: 4, owners: 8 },
  suggestedFrequency: { A: 4, B: 2, C: 1, none: 1 },
  suggestedVisitMinutes: { A: 30, B: 20, C: 15, none: 15 }
}
const PLAN: TerritoryPlanSummary = {
  id: 9, name: 'Auto test', version: 1, status: 'draft', source: 'auto', basedOnPlanId: null, notes: null,
  createdAt: '', activatedAt: null, archivedAt: null, territoryCount: 2
}
const RESULT: AutoAllocationResult = {
  plan: PLAN, balanceBy: 'workload', totalLoad: 60000, targetLoad: 30000, maxDeviationPct: 2.5, outlets: 1200, pinsKept: 3, pinsDropped: 1, durationMs: 420,
  territories: [
    { territoryId: 21, code: 'T01', name: 'Territory 01', ownerName: 'Ahmed', outlets: 610, load: 30750, deviationPct: 2.5, travelKm: 412.4, meanKm: 3.2, maxKm: 8.9, takenOverFrom: 'W – West' },
    { territoryId: 22, code: 'T02', name: 'Territory 02', ownerName: null, outlets: 590, load: 29250, deviationPct: -2.5, travelKm: 388, meanKm: 2.8, maxKm: 7.1, takenOverFrom: null }
  ]
}

describe('Auto Allocation dialog', () => {
  it('suggests settings from the active plan, sends them and shows the balance per territory', async () => {
    const api = installMockApi()
    api.allocation.info = vi.fn(async () => ({ ok: true as const, data: INFO }))
    api.allocation.generate = vi.fn(async () => ({ ok: true as const, data: RESULT }))
    const onCreated = vi.fn()
    render(<AutoAllocationDialog onClose={() => {}} onCreated={onCreated} />)

    const count = await screen.findByLabelText(/Number of territories/)
    await waitFor(() => expect((count as HTMLInputElement).value).toBe('8'))
    expect(screen.getByText(/1,200 outlets with coordinates/)).toBeTruthy()
    expect(screen.getByText(/7 outlets have no coordinates/)).toBeTruthy()
    expect(screen.getByLabelText(/Keep salesmen and key-account pins/)).toHaveProperty('checked', true)

    fireEvent.change(count, { target: { value: '6' } })
    expect(screen.getByText(/some current territories get no successor/)).toBeTruthy()
    fireEvent.change(screen.getByLabelText(/New draft plan name/), { target: { value: 'Auto test' } })
    fireEvent.click(screen.getByRole('button', { name: 'Create draft plan' }))

    await screen.findByText('Draft plan created')
    expect(api.allocation.generate).toHaveBeenCalledWith(expect.objectContaining({ planName: 'Auto test', territoryCount: 6, balanceBy: 'workload', keepFromActivePlan: true, tolerancePct: 5 }))
    expect(onCreated).toHaveBeenCalledWith(RESULT)
    expect(screen.getByText('W – West')).toBeTruthy()
    expect(screen.getByText('+2.5%')).toBeTruthy()
    expect(screen.getByText('−2.5%')).toBeTruthy()
    expect(screen.getByText(/3 key-account pins kept, 1 not carried over/)).toBeTruthy()
    expect(screen.getByText(/not road distances/)).toBeTruthy()
    expect(screen.getByText('412 km')).toBeTruthy()
  })

  it('balances by travel distance: frequency by class only (no minutes)', async () => {
    const api = installMockApi()
    api.allocation.info = vi.fn(async () => ({ ok: true as const, data: INFO }))
    render(<AutoAllocationDialog onClose={() => {}} onCreated={() => {}} />)
    await screen.findByLabelText('Minutes per visit Class A')
    fireEvent.change(screen.getByLabelText('Balance by'), { target: { value: 'distance' } })
    expect(screen.getByText(/same straight-line km between outlets/)).toBeTruthy()
    expect(screen.getByLabelText('Visit frequency Class A')).toBeTruthy()
    expect(screen.queryByLabelText('Minutes per visit Class A')).toBeNull()
  })

  it('checks the settings before sending and shows errors from the app', async () => {
    const api = installMockApi()
    api.allocation.info = vi.fn(async () => ({ ok: true as const, data: { ...INFO, activePlan: null, locations: 4 } }))
    api.allocation.generate = vi.fn(async () => ({ ok: false as const, error: { code: 'CONFLICT' as const, message: 'A plan named "X" already exists.' } }))
    render(<AutoAllocationDialog onClose={() => {}} onCreated={() => {}} />)
    const count = await screen.findByLabelText(/Number of territories/)
    await waitFor(() => expect(screen.getByLabelText(/Keep salesmen/)).toHaveProperty('disabled', true))

    fireEvent.change(count, { target: { value: '1' } })
    fireEvent.click(screen.getByRole('button', { name: 'Create draft plan' }))
    expect(await screen.findByText(/At least 2 territories/)).toBeTruthy()

    fireEvent.change(count, { target: { value: '5' } })
    fireEvent.click(screen.getByRole('button', { name: 'Create draft plan' }))
    expect(await screen.findByText(/only 4 distinct outlet locations/)).toBeTruthy()
    expect(api.allocation.generate).not.toHaveBeenCalled()

    fireEvent.change(count, { target: { value: '3' } })
    fireEvent.click(screen.getByRole('button', { name: 'Create draft plan' }))
    expect(await screen.findByText(/already exists/)).toBeTruthy()
    expect(api.allocation.generate).toHaveBeenCalledWith(expect.objectContaining({ keepFromActivePlan: false }))
  })

  it('formats loads, deviations and default names', () => {
    expect(formatLoad('workload', 750)).toBe('12.5 h')
    expect(formatLoad('outlets', 1234)).toBe('1,234')
    expect(formatLoad('distance', 1234.6)).toBe('1,235 km')
    expect(formatDeviation(0.01)).toBe('±0.0%')
    expect(formatDeviation(-3.26)).toBe('−3.3%')
    expect(defaultAllocationName(new Date(2026, 11, 15, 9, 5))).toBe('Auto allocation 2026-12-15 09.05')
  })
})
