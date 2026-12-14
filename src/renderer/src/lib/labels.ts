import type { CustomerStatus } from '@shared/constants'

export const STATUS_LABELS: Record<CustomerStatus, string> = {
  active: 'Active',
  inactive: 'Inactive',
  prospect: 'Prospect',
  closed: 'Closed'
}

export function formatCoord(n: number | null): string {
  return n === null ? '' : n.toFixed(6)
}
