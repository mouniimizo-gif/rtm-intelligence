/**
 * Road distance test with the REAL road engine: launches the built app with a throw-away data
 * folder (with Arabic letters in its path), downloads a small sample map from a local server,
 * prepares it and checks the road km of a journey plan.
 *
 *   npm run build && npm run roads:engine && node tests/e2e/roads.mjs
 *
 * RTM_ENGINE_DIR   another engine folder (e.g. Linux programs); default resources/road-engine
 * RTM_MAP_FILE     another .osm.pbf (with RTM_CENTRE="lat,lng"); default: a sample of Utrecht
 */
import { _electron as electron } from 'playwright'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'

const root = path.resolve(import.meta.dirname, '../..')
const SAMPLE = 'https://raw.githubusercontent.com/valhalla/valhalla/master/test/data/utrecht_netherlands.osm.pbf'
const [lat, lng] = (process.env.RTM_CENTRE ?? '52.0907,5.1214').split(',').map(Number)
const userData = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'rtm-roads-')), 'مستخدم تجربة')
fs.mkdirSync(userData)
const failures = []
const check = (cond, msg) => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${msg}`)
  if (!cond) failures.push(msg)
}

// The app may be installed under an Arabic user name too: run the engine from such a folder.
const engine = path.join(path.dirname(userData), 'محرك الطرق')
// Not cpSync: in Node.js 22 on Windows it mishandles folders with Arabic letters.
await fs.promises.cp(process.env.RTM_ENGINE_DIR ?? path.join(root, 'resources', 'road-engine'), engine, { recursive: true })
// On Windows the road files then go to ProgramData; use a throw-away one.
const programData = path.join(path.dirname(userData), 'ProgramData')
fs.mkdirSync(programData)
check(fs.existsSync(path.join(engine, 'profiles', 'car.lua')), 'road engine copied to a folder with Arabic letters')
const roadsDir = process.platform === 'win32' ? path.join(programData, 'RTM Intelligence', 'roads') : path.join(userData, 'roads')

let mapFile = process.env.RTM_MAP_FILE
if (!mapFile) {
  mapFile = path.join(path.dirname(userData), 'sample.osm.pbf')
  const res = await fetch(SAMPLE)
  if (!res.ok) throw new Error(`Sample map: HTTP ${res.status}`)
  fs.writeFileSync(mapFile, Buffer.from(await res.arrayBuffer()))
}
const server = http.createServer((_req, res) => {
  res.writeHead(200, { 'content-length': fs.statSync(mapFile).size })
  fs.createReadStream(mapFile).pipe(res)
})
await new Promise((r) => server.listen(0, '127.0.0.1', r))

const app = await electron.launch({
  args: [...(process.env.RTM_E2E_NO_SANDBOX ? ['--no-sandbox'] : []), `--user-data-dir=${userData}`, root],
  env: { ...Object.fromEntries(Object.entries(process.env).filter(([k]) => k.toLowerCase() !== 'programdata')), ProgramData: programData, ELECTRON_RENDERER_URL: '', NODE_ENV: 'production', RTM_TEST_ROADS: `${engine}|http://127.0.0.1:${server.address().port}/map.osm.pbf` }
})
app.on('console', (m) => { if (m.type() === 'error') console.log('[main error]', m.text()) })
app.process().stderr.on('data', (d) => { if (String(d).includes('[roads]')) console.log(String(d)) })

try {
  const page = await app.firstWindow()
  await page.waitForSelector('text=Total outlets', { timeout: 20000 })
  const call = async (group, name, arg) => {
    const res = await page.evaluate(([g, n, a]) => window.rtm[g][n](a), [group, name, arg])
    if (!res.ok) throw new Error(`${group}.${name}: ${res.error.message}`)
    return res.data
  }

  // 24 outlets in a small area, one territory, one salesman.
  const d = 0.02
  const types = await call('customerTypes', 'list')
  for (let i = 0; i < 24; i++) {
    const res = await page.evaluate((v) => window.rtm.customers.create(v), {
      customerCode: `RD${i}`, name: `Outlet ${i}`, customerTypeId: types[0].id, classification: 'A', potentialScore: null, status: 'active',
      latitude: lat + ((((i * 7) % 24) / 24) - 0.5) * d, longitude: lng + ((((i * 11) % 24) / 24) - 0.5) * d
    })
    if (!res.ok) throw new Error(res.error.message)
  }
  const plan = await call('plans', 'create', { name: 'Roads', notes: null })
  const ring = [[lng - d, lat - d], [lng + d, lat - d], [lng + d, lat + d], [lng - d, lat + d], [lng - d, lat - d]]
  const territory = await call('territories', 'create', { planId: plan.id, code: 'R1', name: 'Roads', ownerName: 'Ahmed', color: '#257de0', notes: null, geometry: { type: 'Polygon', coordinates: [ring] } })
  await call('plans', 'activate', plan.id)
  const first = await call('routes', 'create', { territoryId: territory.id })
  const before = await call('routes', 'get', first.id)
  check(before.roads === null && before.summary.totalRoadKm === null && before.summary.totalStraightKm > 0, 'without roads, km stay straight-line')

  await page.click('text=Settings & Backup')
  await page.click('button:has-text("Update roads")')
  await page.waitForSelector('text=/Roads updated\\.|could not be prepared|road update failed/', { timeout: Number(process.env.RTM_ROADS_TIMEOUT ?? 120000) })
  const status = await call('roads', 'status')
  check(status.map !== null && status.update === null && status.lastError === null, `roads downloaded and prepared (${JSON.stringify(status.map)})`)
  fs.mkdirSync(path.join(root, 'test-results'), { recursive: true })
  await page.locator('section[aria-label="Road distances"]').scrollIntoViewIfNeeded()
  await page.screenshot({ path: path.join(root, 'test-results', 'roads-settings.png') })

  const shown = await call('routes', 'get', first.id)
  check(shown.roads !== null && shown.summary.totalRoadKm > shown.summary.totalStraightKm, `road km ${shown.summary.totalRoadKm} is longer than straight-line ${shown.summary.totalStraightKm}`)
  const t = Date.now()
  await call('routes', 'generate', first.id)
  const again = await call('routes', 'get', first.id)
  check(again.summary.totalRoadKm <= shown.summary.totalRoadKm + 0.5, `ordering visits by road gives ${again.summary.totalRoadKm} km (was ${shown.summary.totalRoadKm}), in ${Date.now() - t} ms`)
  check(again.visits.every((v) => v.sequence === 1 || typeof v.km === 'number'), 'every visit has km from the previous stop')

  await page.click('text=Route Planning')
  await page.waitForSelector('text=Road km / 4 weeks', { timeout: 15000 })
  await page.screenshot({ path: path.join(root, 'test-results', 'roads-route-planning.png') })
  check(true, 'Route Planning shows road km')

  // A second update replaces the first one and removes its files.
  await call('roads', 'update')
  let s
  do {
    await new Promise((r) => setTimeout(r, 500))
    s = await call('roads', 'status')
  } while (s.update)
  check(s.lastError === null && s.map.updatedAt !== status.map.updatedAt, 'roads can be updated again while in use')
  check((await call('routes', 'get', first.id)).roads !== null, 'road km still work after the update')
  const maps = fs.readdirSync(roadsDir).filter((n) => n.startsWith('map-'))
  check(maps.length === 1, `only the newest roads are kept (${maps.length} folder)`)
} catch (err) {
  check(false, `unexpected error: ${err?.stack ?? err}`)
} finally {
  await app.close()
  server.close()
}
if (failures.length) {
  console.error(`\n${failures.length} check(s) failed`)
  process.exit(1)
}
console.log('\nRoad distance test passed')
process.exit(0)
