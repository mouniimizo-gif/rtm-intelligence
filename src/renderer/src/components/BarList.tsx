import { formatNumber } from '../lib/format'

export interface BarListItem {
  label: string
  value: number
  color?: string
}

interface BarListProps {
  items: BarListItem[]
  total?: number
  emptyText?: string
}

/** Horizontal single-series bars with direct value labels. Hover shows the share of total. */
export function BarList({ items, total, emptyText = 'No data yet' }: BarListProps) {
  const max = Math.max(0, ...items.map((i) => i.value))
  const sum = total ?? items.reduce((s, i) => s + i.value, 0)
  if (items.length === 0 || max === 0) return <p className="empty">{emptyText}</p>

  return (
    <ul className="barlist">
      {items.map((item) => {
        const share = sum > 0 ? ((item.value / sum) * 100).toFixed(1) : '0'
        return (
          <li key={item.label} className="barlist-row" title={`${item.label}: ${formatNumber(item.value)} (${share}%)`}>
            <span className="barlist-label" dir="auto">{item.label}</span>
            <span className="barlist-track">
              <span
                className="barlist-bar"
                style={{ width: `${(item.value / max) * 100}%`, background: item.color }}
              />
            </span>
            <span className="barlist-value">{formatNumber(item.value)}</span>
          </li>
        )
      })}
    </ul>
  )
}
