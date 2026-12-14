interface StatTileProps {
  label: string
  value: string
  detail?: string
  isDemo?: boolean
}

export function StatTile({ label, value, detail, isDemo }: StatTileProps) {
  return (
    <section className="card stat-tile" aria-label={label}>
      <div className="stat-label">
        {label}
        {isDemo && <span className="demo-chip">Demo</span>}
      </div>
      <div className="stat-value">{value}</div>
      {detail && <div className="stat-detail">{detail}</div>}
    </section>
  )
}
