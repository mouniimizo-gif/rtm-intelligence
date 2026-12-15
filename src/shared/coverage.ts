/** Small coverage helpers shared by the main process (Excel export) and the UI. */

/** Share in percent (one decimal), or null when there is nothing to divide by. */
export function share(part: number, whole: number): number | null {
  return whole > 0 ? Math.round((part / whole) * 1000) / 10 : null
}
