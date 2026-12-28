import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen } from '@testing-library/react'
import type { RoadStatus } from '../../src/shared/types'
import { RoadsCard } from '../../src/renderer/src/components/RoadsCard'
import { installMockApi } from './mockApi'

const status = (over: Partial<RoadStatus> = {}): RoadStatus => ({
  engineInstalled: true, map: null, update: null, lastError: null, freeMemoryBytes: 10e9, totalMemoryBytes: 16e9, neededMemoryBytes: 7e9, ...over
})
const ok = <T,>(data: T) => ({ ok: true as const, data })
const MAP = { dataDate: '2026-12-23T04:00:58Z', source: 'Geofabrik', updatedAt: '2026-12-27T10:00:00Z', sizeBytes: 2.8e9 }

afterEach(() => vi.useRealTimers())

describe('Road distances card', () => {
  it('starts an update, shows progress and reports the end', async () => {
    vi.useFakeTimers()
    const api = installMockApi()
    api.roads.status = vi.fn(async () => ok(status()))
    api.roads.update = vi.fn(async () => ok(status({ update: { phase: 'download', percent: 12 } })))
    render(<RoadsCard />)
    await act(async () => {})
    expect(screen.getByText(/journey plans use straight-line km/)).toBeInTheDocument()
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Update roads' })) })
    expect(screen.getByText(/downloading the latest roads of Egypt \(12%\)/)).toBeInTheDocument()
    api.roads.status = vi.fn(async () => ok(status({ map: MAP })))
    await act(async () => { await vi.advanceTimersByTimeAsync(1600) })
    expect(screen.getByText(/Roads updated/)).toBeInTheDocument()
    expect(screen.getByText('All Egypt')).toBeInTheDocument()
  })

  it('warns about low memory and a missing engine', async () => {
    const api = installMockApi()
    api.roads.status = vi.fn(async () => ok(status({ freeMemoryBytes: 2e9 })))
    const { unmount } = render(<RoadsCard />)
    expect(await screen.findByText(/close other programs first/)).toBeInTheDocument()
    unmount()
    api.roads.status = vi.fn(async () => ok(status({ engineInstalled: false })))
    render(<RoadsCard />)
    expect(await screen.findByText(/road engine is missing/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Update roads' })).toBeDisabled()
  })
})
