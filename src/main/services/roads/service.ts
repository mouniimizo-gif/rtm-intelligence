/**
 * Road distances: keeps the prepared road map of Egypt up to date and answers distance questions.
 *
 * Folder (see roadsFolder), only ever holding files this service made:
 *   current.json     which prepared map is in use
 *   map-<stamp>/     prepared road files (about 3 GB)
 * An update is built in a new folder next to the old one and only replaces it when it is
 * complete and answers a test question. A failed or cancelled update changes nothing.
 */
import { spawn, type ChildProcess } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Readable, Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import type { RoadMapInfo, RoadStatus, RoadUpdatePhase } from '@shared/types'
import { UserFacingError } from '../../errors'
import type { LatLng } from '../routes/engine'
import { exeName, RoadServer } from './server'

/** What route planning needs from the road engine (tests use a simple stand-in). */
export interface RoadDistances {
  isReady(): boolean
  dataDate(): string | null
  legs(points: LatLng[]): Promise<(number | null)[]>
  matrix(points: LatLng[]): Promise<(number | null)[][]>
}

/** Free OpenStreetMap extracts of Egypt; the second is used when the first cannot be reached. */
export const EGYPT_SOURCES = [
  { name: 'Geofabrik', url: 'https://download.geofabrik.de/africa/egypt-latest.osm.pbf' },
  { name: 'OpenStreetMap France', url: 'https://download.openstreetmap.fr/extracts/africa/egypt-latest.osm.pbf' }
]

/**
 * Where the road files live: next to the database, except when the Windows user folder has letters
 * outside plain ASCII (e.g. an Arabic user name). The engine cannot open such paths, not even as its
 * working folder, so the shared C:\\ProgramData folder is used then.
 */
export function roadsFolder(userData: string, platform: string = process.platform, programData: string = process.env['ProgramData'] ?? 'C:\\ProgramData'): string {
  const plain = /^[\x20-\x7e]*$/
  if (platform === 'win32' && !plain.test(userData)) return path.win32.join(programData, 'RTM Intelligence', 'roads')
  return path.join(userData, 'roads')
}

const GB = 1024 ** 3
const MIN_FREE_DISK = 5 * GB
/** Preparing all Egypt peaked at 6.2 GB in tests. */
const PREPARE_MEMORY = 6.5 * GB
const STALL_MS = 60_000
const MAX_CACHED_LEGS = 200_000
const MAP_DIR = /^map-\d+$/

const ENGINE_FILES = ['osrm-extract', 'osrm-partition', 'osrm-customize', 'osrm-routed']

interface CurrentMap extends RoadMapInfo {
  dir: string
}

export interface RoadServiceOptions {
  roadsDir: string
  engineDir: string
  sources?: { name: string; url: string }[]
  /** Electron's net.fetch in the app (uses the Windows proxy settings). */
  fetch?: typeof fetch
}

class Cancelled extends Error {}

export class RoadService implements RoadDistances {
  private current: CurrentMap | null = null
  private server: RoadServer | null = null
  private readonly cache = new Map<string, number | null>()
  private job: { phase: RoadUpdatePhase; percent: number | null; abort: AbortController; child: ChildProcess | null } | null = null
  private lastError: string | null = null

  constructor(private readonly opts: RoadServiceOptions) {
    this.readCurrent()
    this.removeUnused()
  }

  // ---------------------------------------------------------------- state

  private get currentFile(): string {
    return path.join(this.opts.roadsDir, 'current.json')
  }

  private readCurrent(): void {
    try {
      const c = JSON.parse(fs.readFileSync(this.currentFile, 'utf8')) as CurrentMap
      if (MAP_DIR.test(c.dir) && fs.existsSync(path.join(this.opts.roadsDir, c.dir, 'map.osrm.cell_metrics'))) this.current = c
    } catch {
      // no road map prepared yet
    }
  }

  /** Removes map folders left by an interrupted or replaced update (never the one in use). */
  private removeUnused(): void {
    let names: string[] = []
    try {
      names = fs.readdirSync(this.opts.roadsDir)
    } catch {
      return
    }
    for (const n of names) {
      if (!MAP_DIR.test(n) || n === this.current?.dir) continue
      try {
        fs.rmSync(path.join(this.opts.roadsDir, n), { recursive: true, force: true })
      } catch (err) {
        console.error('[roads] could not remove an old road map', err)
      }
    }
  }

  private engineInstalled(): boolean {
    return ENGINE_FILES.every((f) => fs.existsSync(path.join(this.opts.engineDir, exeName(f)))) && fs.existsSync(path.join(this.opts.engineDir, 'profiles', 'car.lua'))
  }

  isReady(): boolean {
    return this.current !== null && this.engineInstalled()
  }

  dataDate(): string | null {
    return this.current?.dataDate ?? null
  }

  status(): RoadStatus {
    const c = this.current
    return {
      engineInstalled: this.engineInstalled(),
      map: c ? { dataDate: c.dataDate, source: c.source, updatedAt: c.updatedAt, sizeBytes: c.sizeBytes } : null,
      update: this.job ? { phase: this.job.phase, percent: this.job.percent } : null,
      lastError: this.lastError,
      freeMemoryBytes: os.freemem(),
      totalMemoryBytes: os.totalmem(),
      neededMemoryBytes: PREPARE_MEMORY
    }
  }

  // ---------------------------------------------------------------- distances

  private getServer(): RoadServer {
    if (!this.current) throw new Error('No road map prepared')
    this.server ??= new RoadServer(this.opts.engineDir, path.join(this.opts.roadsDir, this.current.dir))
    return this.server
  }

  /** One more try, because an update may have replaced the engine in the middle of a question. */
  private async ask<T>(question: (s: RoadServer) => Promise<T>): Promise<T> {
    try {
      return await question(this.getServer())
    } catch {
      return question(this.getServer())
    }
  }

  async legs(points: LatLng[]): Promise<(number | null)[]> {
    const key = (i: number) => `${points[i].lat},${points[i].lng}>${points[i + 1].lat},${points[i + 1].lng}`
    const keys = points.slice(1).map((_, i) => key(i))
    if (keys.every((k) => this.cache.has(k))) return keys.map((k) => this.cache.get(k) as number | null)
    const map = this.current
    const km = await this.ask((s) => s.legs(points))
    if (this.current === map) {
      if (this.cache.size > MAX_CACHED_LEGS) this.cache.clear()
      keys.forEach((k, i) => this.cache.set(k, km[i]))
    }
    return km
  }

  matrix(points: LatLng[]): Promise<(number | null)[][]> {
    return this.ask((s) => s.matrix(points))
  }

  // ---------------------------------------------------------------- updating the road map

  /** Starts an update in the background; follow it with status(). */
  startUpdate(): RoadStatus {
    if (this.job) return this.status()
    if (!this.engineInstalled()) {
      throw new UserFacingError('CONFLICT', 'The road engine is not installed with this copy of the app. Run “npm run roads:engine” in the project folder, then restart the app.')
    }
    fs.mkdirSync(this.opts.roadsDir, { recursive: true })
    const disk = fs.statfsSync(this.opts.roadsDir)
    if (disk.bavail * disk.bsize < MIN_FREE_DISK) {
      throw new UserFacingError('CONFLICT', 'Updating roads needs at least 5 GB of free disk space. Free some space and try again.')
    }
    this.lastError = null
    this.job = { phase: 'download', percent: 0, abort: new AbortController(), child: null }
    this.finished = this.update()
      .catch((err: unknown) => {
        if (err instanceof Cancelled || this.job?.abort.signal.aborted) return
        console.error('[roads] update failed', err)
        this.lastError = err instanceof UserFacingError ? err.message : 'The road update failed. Your previous roads (if any) are still in use. Try again later.'
      })
      .finally(() => {
        this.job = null
        this.removeUnused()
      })
    return this.status()
  }

  /** Resolves when the running update has ended (used by tests and on quit). */
  finished: Promise<void> = Promise.resolve()

  cancelUpdate(): RoadStatus {
    this.job?.abort.abort()
    this.job?.child?.kill()
    return this.status()
  }

  /** Called when the app quits. */
  dispose(): void {
    this.cancelUpdate()
    void this.server?.stop()
    this.server = null
  }

  private async update(): Promise<void> {
    const dir = `map-${Date.now()}`
    const full = path.join(this.opts.roadsDir, dir)
    fs.mkdirSync(full)
    const pbf = path.join(full, 'map.osm.pbf')
    const source = await this.download(pbf)

    // Everything the engine reads is given relative to its working folder (the app itself may be
    // installed in a folder with Arabic letters).
    await fs.promises.cp(path.join(this.opts.engineDir, 'profiles'), path.join(full, 'profiles'), { recursive: true })
    const threads = String(Math.max(1, os.availableParallelism() - 1))
    await this.runEngine('extract', full, 'osrm-extract', ['--threads', threads, '--data_version', 'osmosis', '--profile', 'profiles/car.lua', 'map.osm.pbf'])
    fs.rmSync(pbf)
    await this.runEngine('partition', full, 'osrm-partition', ['--threads', threads, 'map.osrm'])
    await this.runEngine('customize', full, 'osrm-customize', ['--threads', threads, 'map.osrm'])

    // The new map must answer before it replaces the old one.
    this.setPhase('check')
    const server = new RoadServer(this.opts.engineDir, full)
    let version: string | null
    try {
      version = await server.dataVersion()
    } catch (err) {
      await server.stop()
      throw err
    }
    if (this.job?.abort.signal.aborted) {
      await server.stop()
      throw new Cancelled()
    }
    const sizeBytes = fs.readdirSync(full).reduce((s, f) => s + fs.statSync(path.join(full, f)).size, 0)
    const next: CurrentMap = {
      dir,
      source,
      sizeBytes,
      updatedAt: new Date().toISOString(),
      dataDate: version && !Number.isNaN(Date.parse(version)) ? new Date(version).toISOString() : null
    }
    fs.writeFileSync(`${this.currentFile}.tmp`, JSON.stringify(next, null, 2))
    fs.renameSync(`${this.currentFile}.tmp`, this.currentFile)
    const old = this.server
    this.current = next
    this.server = server
    this.cache.clear()
    await old?.stop() // its files are deleted by removeUnused()
  }

  private setPhase(phase: RoadUpdatePhase): void {
    if (!this.job || this.job.abort.signal.aborted) throw new Cancelled()
    this.job.phase = phase
    this.job.percent = null
  }

  private async download(file: string): Promise<string> {
    const job = this.job!
    for (const source of this.opts.sources ?? EGYPT_SOURCES) {
      const stall = new AbortController()
      let timer = setTimeout(() => stall.abort(), STALL_MS)
      try {
        job.percent = 0
        const res = await (this.opts.fetch ?? fetch)(source.url, { signal: AbortSignal.any([job.abort.signal, stall.signal]) })
        if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`)
        const total = Number(res.headers.get('content-length')) || 0
        let done = 0
        const count = new Transform({
          transform(chunk: Buffer, _enc, cb) {
            done += chunk.length
            if (total) job.percent = Math.min(100, Math.floor((done / total) * 100))
            clearTimeout(timer)
            timer = setTimeout(() => stall.abort(), STALL_MS)
            cb(null, chunk)
          }
        })
        await pipeline(Readable.fromWeb(res.body as Parameters<typeof Readable.fromWeb>[0]), count, fs.createWriteStream(file), {
          signal: AbortSignal.any([job.abort.signal, stall.signal])
        })
        if (total && done !== total) throw new Error(`Incomplete download (${done} of ${total} bytes)`)
        return source.name
      } catch (err) {
        if (job.abort.signal.aborted) throw new Cancelled()
        console.error(`[roads] download from ${source.name} failed`, err)
      } finally {
        clearTimeout(timer)
      }
    }
    throw new UserFacingError('CONFLICT', 'The road map could not be downloaded. Check the internet connection and try again.')
  }

  private runEngine(phase: RoadUpdatePhase, cwd: string, program: string, args: string[]): Promise<void> {
    this.setPhase(phase)
    const job = this.job!
    return new Promise((resolve, reject) => {
      let log = ''
      const child = spawn(path.join(this.opts.engineDir, exeName(program)), args, { cwd, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, TEMP: cwd, TMP: cwd } })
      job.child = child
      const keep = (d: Buffer) => (log = (log + d.toString()).slice(-4000))
      child.stdout.on('data', keep)
      child.stderr.on('data', keep)
      // Keep the PC usable while the roads are prepared.
      try {
        if (child.pid) os.setPriority(child.pid, os.constants.priority.PRIORITY_BELOW_NORMAL)
      } catch {
        // not important
      }
      child.once('error', reject)
      child.once('close', (code) => {
        job.child = null
        if (job.abort.signal.aborted) return reject(new Cancelled())
        if (code === 0) return resolve()
        console.error(`[roads] ${program} ended with code ${code}\n${log}`)
        reject(
          new UserFacingError(
            'CONFLICT',
            `The roads could not be prepared (${program}, code ${code}). This happens when memory runs out (about 6.5 GB must be free): close other programs and try again. Your previous roads (if any) are still in use.`
          )
        )
      })
    })
  }
}
