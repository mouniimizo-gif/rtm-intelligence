/**
 * Loads Leaflet together with Leaflet-Geoman (polygon drawing / editing with snapping).
 * Geoman is a classic browser script that extends the global `L`, so Leaflet must be on
 * `window.L` before Geoman runs: this module is evaluated first (see leafletGeoman.ts).
 */
import L from 'leaflet'

;(window as unknown as { L: typeof L }).L = L

export default L
