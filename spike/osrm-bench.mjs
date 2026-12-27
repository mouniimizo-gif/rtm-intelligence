// node bench.mjs <bindir> <profile.lua> <pbf> <workdir> <minLon,minLat,maxLon,maxLat> <threads>
import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'; import path from 'node:path'
const [bin, prof, pbf, dir, bbox, thr] = process.argv.slice(2)
const X = process.platform === 'win32' ? '.exe' : ''
fs.mkdirSync(dir, { recursive: true })
const map = path.join(dir, 'map.osm.pbf'), base = path.join(dir, 'map.osrm')
fs.copyFileSync(pbf, map)
const exe = (n) => path.join(bin, n + X)
const step = (n, a) => { const t = Date.now(); const r = spawnSync(exe(n), a, { encoding: 'utf8', maxBuffer: 1e9 })
  const out = (r.stdout || '') + (r.stderr || ''); if (n==='osrm-extract') console.log(out.split('\n').filter(l=>/peak|RAM/i.test(l)).join('\n')); const ram = out.match(/peak bytes used: (\d+)/)
  console.log(n, 'exit', r.status, ((Date.now() - t) / 1000).toFixed(1) + 's', 'peak MB', ram ? Math.round(ram[1] / 1e6) : '?')
  if (r.status !== 0) { console.log(out.slice(-1500), r.error); process.exit(1) } }
if (!fs.existsSync(base + '.cell_metrics')) {
  step('osrm-extract', ['-t', thr, '-p', prof, map]); step('osrm-partition', ['-t', thr, base]); step('osrm-customize', ['-t', thr, base]) }
console.log('data MB', Math.round(fs.readdirSync(dir).filter(f => f.startsWith('map.osrm')).reduce((s, f) => s + fs.statSync(path.join(dir, f)).size, 0) / 1e6))
const port = 5055, t0 = Date.now()
const srv = spawn(exe('osrm-routed'), ['--algorithm', 'mld', '-i', '127.0.0.1', '-p', String(port), '--max-table-size', '1000', base])
let slog = ''; srv.stdout.on('data', d => slog += d); srv.stderr.on('data', d => slog += d)
const get = async (p) => { const r = await fetch(`http://127.0.0.1:${port}${p}`); return r.json() }
const [a, b, c, d] = bbox.split(',').map(Number)
for (let i = 0; i < 300; i++) { try { await get(`/nearest/v1/car/${(a + c) / 2},${(b + d) / 2}`); break } catch { await new Promise(r => setTimeout(r, 100)) } }
console.log('server ready ms', Date.now() - t0)
let s = 42; const rnd = () => (s = (s * 16807) % 2147483647) / 2147483647
const pts = (n) => Array.from({ length: n }, () => [a + rnd() * (c - a), b + rnd() * (d - b)])
const hav = (p, q) => { const R = Math.PI / 180, h = Math.sin((q[1] - p[1]) * R / 2) ** 2 + Math.cos(p[1] * R) * Math.cos(q[1] * R) * Math.sin((q[0] - p[0]) * R / 2) ** 2; return 12742 * Math.asin(Math.sqrt(h)) }
for (const n of [40, 200, 500]) {
  const P = pts(n); const t = Date.now()
  const r = await get(`/table/v1/car/${P.map(p => p.map(x => x.toFixed(5)).join(',')).join(';')}?annotations=distance,duration`)
  const ms = Date.now() - t; if (r.code !== 'Ok') { console.log(n, r.code, r.message); continue }
  const ratio = [], asym = []; let nul = 0
  for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) { if (i === j) continue; const x = r.distances[i][j]; if (x === null) { nul++; continue }
    const h = hav(P[i], P[j]); if (h > 1 && x > 0) { ratio.push(x / 1000 / h); asym.push(Math.abs(x - r.distances[j][i]) / x) } }
  ratio.sort((x, y) => x - y); asym.sort((x, y) => x - y); const q = (v, f) => v[Math.floor(v.length * f)]?.toFixed(2)
  const snap = r.sources.map(x => x.distance).sort((x, y) => x - y)
  console.log(`table ${n}x${n}: ${ms} ms, null ${nul}, road/straight median ${q(ratio, .5)} p10 ${q(ratio, .1)} p90 ${q(ratio, .9)}, one-way asymmetry median ${q(asym, .5)}, snap m median ${Math.round(snap[n >> 1])} max ${Math.round(snap[n - 1])}`) }
if (process.platform === 'linux') console.log('server RSS MB', Math.round(+fs.readFileSync(`/proc/${srv.pid}/status`, 'utf8').match(/VmRSS:\s+(\d+)/)[1] / 1024))
else console.log(spawnSync('tasklist', ['/FI', `PID eq ${srv.pid}`], { encoding: 'utf8' }).stdout)
srv.kill()
