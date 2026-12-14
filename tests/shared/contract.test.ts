import { describe, expect, it } from 'vitest'
import { IPC_CHANNELS, ipcRequestSchemas } from '../../src/shared/ipc-contract'

describe('IPC contract', () => {
  it('has a request schema for every channel', () => {
    for (const channel of Object.values(IPC_CHANNELS)) {
      expect(ipcRequestSchemas[channel], channel).toBeDefined()
    }
  })

  it('channel names are unique', () => {
    const values = Object.values(IPC_CHANNELS)
    expect(new Set(values).size).toBe(values.length)
  })
})
