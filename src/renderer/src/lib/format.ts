const numberFormat = new Intl.NumberFormat('en-US')

export function formatNumber(n: number): string {
  return numberFormat.format(n)
}

export function formatPercent(p: number | null): string {
  return p === null ? '—' : `${p.toFixed(1)}%`
}
