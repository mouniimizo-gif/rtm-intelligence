/**
 * Runs the OSRM road engine as a separate local program and asks it for road distances.
 * The engine only listens on 127.0.0.1: outlet locations never leave this computer.
 * (OSRM's Node add-on crashes inside Electron on Windows, so it must stay a separate process.)
 */
import { spawn, type ChildProcess } from 'node:child_process'
import net from 'node:net'
import path from 'node:path'
import type { LatLng } from '../routes/engine'

/** A point farther than this from any road has no meaningful road distance. */
export const MAX_SNAP_METERS = 1000
export const MAX_ROUTE_POINTS = 250
const START_TIMEOUT_MS = 60_000
const REQUEST_TIMEOUT_MS = 30_000

interface Waypoint {
  distance: number
}
interface OsrmReply {
  code: string
  message?: string
  data_version?: string
  waypoints?: Waypoint[]
  routes?: { legs: { distance: number }[] }[]
  sources?: Waypoint[]
  distances?: (number | null)[][]
}

export const exeName = (name: string): string => (process.platform === 'win32' ? `${name}.exe` : name)

const coord = (p: LatLng): string => `${p.lng.toFixed(6)},${p.lat.toFixed(6)}`

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const s = net.createServer()
    s.once('error', reject)
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address() as net.AddressInfo
      s.close(() => resolve(port))
    })
  })
}

export class RoadServer {
  private child: ChildProcess | null = null
  private starting: Promise<number> | null = null

  /** `mapDir` holds the prepared road files (map.osrm.*). */
  constructor(private readonly engineDir: string, private readonly mapDir: string) {}

  private start(): Promise<number> {
    this.starting ??= this.launch().catch((err) => {
      this.stop()
      throw err
    })
    return this.starting
  }

  private async launch(): Promise<number> {
    const port = await freePort()
    // Relative paths with `cwd`: the engine cannot open paths with Arabic letters on Windows.
    // --mmap reads the road files from disk when needed instead of filling the memory.
    const child = spawn(
      path.join(this.engineDir, exeName('osrm-routed')),
      ['--algorithm', 'mld', '--mmap', '--ip', '127.0.0.1', '--port', String(port), '--max-table-size', '1000', '--max-viaroute-size', '1000', '--verbosity', 'ERROR', 'map.osrm'],
      { cwd: this.mapDir, stdio: 'ignore', windowsHide: true }
    )
    this.child = child
    let failure: string | null = null
    child.once('error', (err) => (failure = err.message))
    child.once('exit', (code) => {
      failure ??= `stopped with code ${code}`
      if (this.child === child) {
        this.child = null
        this.starting = null
      }
    })
    const deadline = Date.now() + START_TIMEOUT_MS
    while (Date.now() < deadline) {
      if (failure) throw new Error(`Road engine: ${failure}`)
      try {
        await fetch(`http://127.0.0.1:${port}/nearest/v1/car/31.2357,30.0444`, { signal: AbortSignal.timeout(2000) })
        return port
      } catch {
        await new Promise((r) => setTimeout(r, 60))
      }
    }
    throw new Error('Road engine did not start in time')
  }

  private async get(service: string, points: LatLng[], query: string): Promise<OsrmReply> {
    const port = await this.start()
    const res = await fetch(`http://127.0.0.1:${port}/${service}/v1/car/${points.map(coord).join(';')}?${query}`, {
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
    })
    return (await res.json()) as OsrmReply
  }

  /** Date of the road data (as written in the OpenStreetMap file), or null. */
  async dataVersion(): Promise<string | null> {
    const r = await this.get('nearest', [{ lat: 30.0444, lng: 31.2357 }], 'number=1')
    return r.data_version || null
  }

  /** Road km of each leg points[i] → points[i + 1]; null where there is no road route. */
  async legs(points: LatLng[]): Promise<(number | null)[]> {
    if (points.length < 2) return []
    if (points.length > MAX_ROUTE_POINTS) {
      const head = await this.legs(points.slice(0, MAX_ROUTE_POINTS))
      return [...head, ...(await this.legs(points.slice(MAX_ROUTE_POINTS - 1)))]
    }
    // continue_straight=false: a salesman who parked at an outlet may leave in either direction.
    const r = await this.get('route', points, 'overview=false&steps=false&continue_straight=false')
    if (r.code === 'Ok' && r.routes?.[0] && r.waypoints) {
      const far = r.waypoints.map((w) => w.distance > MAX_SNAP_METERS)
      return r.routes[0].legs.map((l, i) => (far[i] || far[i + 1] ? null : l.distance / 1000))
    }
    if (r.code !== 'NoRoute' && r.code !== 'NoSegment') throw new Error(`Road engine: ${r.code} ${r.message ?? ''}`)
    if (points.length === 2) return [null]
    // One unreachable outlet fails the whole request: split to find it, keep the other legs.
    const mid = points.length >> 1
    return [...(await this.legs(points.slice(0, mid + 1))), ...(await this.legs(points.slice(mid)))]
  }

  /** Road km between every pair of points (one-way streets make A→B differ from B→A). */
  async matrix(points: LatLng[]): Promise<(number | null)[][]> {
    const r = await this.get('table', points, 'annotations=distance')
    if (r.code !== 'Ok' || !r.distances || !r.sources) throw new Error(`Road engine: ${r.code} ${r.message ?? ''}`)
    const far = r.sources.map((s) => s.distance > MAX_SNAP_METERS)
    return r.distances.map((row, i) => row.map((m, j) => (i === j ? 0 : m === null || far[i] || far[j] ? null : m / 1000)))
  }

  /** Stops the program; resolves when it has ended (its files can be deleted then). */
  stop(): Promise<void> {
    const child = this.child
    this.child = null
    this.starting = null
    if (!child || child.exitCode !== null || child.signalCode !== null || child.pid === undefined) return Promise.resolve()
    return new Promise((resolve) => {
      const timer = setTimeout(resolve, 5000)
      child.once('exit', () => {
        clearTimeout(timer)
        resolve()
      })
      child.kill()
    })
  }
}
