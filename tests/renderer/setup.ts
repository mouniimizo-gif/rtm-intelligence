import '@testing-library/jest-dom/vitest'
import { cleanup } from '@testing-library/react'
import { afterEach } from 'vitest'
import { resetCustomerFilters } from '../../src/renderer/src/lib/customerFilters'

afterEach(() => {
  cleanup()
  resetCustomerFilters()
})
