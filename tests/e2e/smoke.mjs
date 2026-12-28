/**
 * End-to-end smoke test: launches the BUILT app (run `npm run build` first) with a
 * throw-away data folder, checks the window, the IPC bridge, security settings and the
 * dashboard, then saves a screenshot to test-results/. Your real data is never touched.
 *
 *   npm run test:e2e
 */
import { _electron as electron } from 'playwright'
import ExcelJS from 'exceljs'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const root = path.resolve(import.meta.dirname, '../..')
const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'rtm-e2e-'))
const extraArgs = process.env.RTM_E2E_NO_SANDBOX ? ['--no-sandbox'] : [] // only for CI containers running as root

const failures = []
const check = (cond, msg) => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${msg}`)
  if (!cond) failures.push(msg)
}

const launch = () => electron.launch({
  args: [...extraArgs, `--user-data-dir=${userData}`, root],
  env: { ...process.env, ELECTRON_RENDERER_URL: '', NODE_ENV: 'production' }
})
let app = await launch()
app.on('console', (m) => { if (m.type() === 'error') console.log('[main error]', m.text()) })

try {
  const page = await app.firstWindow()
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()) })

  await page.waitForSelector('text=Total outlets', { timeout: 20000 })
  check(true, 'window opened and dashboard rendered')

  const prefs = await app.evaluate(({ BrowserWindow }) => {
    const p = BrowserWindow.getAllWindows()[0].webContents.getLastWebPreferences()
    return { contextIsolation: p.contextIsolation, nodeIntegration: p.nodeIntegration, sandbox: p.sandbox }
  })
  check(prefs.contextIsolation === true && prefs.nodeIntegration === false && prefs.sandbox === true,
    `secure webPreferences ${JSON.stringify(prefs)}`)

  check(await page.evaluate(() => typeof window.require === 'undefined' && typeof window.process === 'undefined'),
    'renderer has no access to Node.js (require/process undefined)')

  const info = await page.evaluate(() => window.rtm.app.getInfo())
  check(info.ok && info.data.schemaVersion >= 1, `IPC app.getInfo works (schema v${info.ok ? info.data.schemaVersion : '?'})`)
  check(info.ok && info.data.databasePath.startsWith(userData), 'database created inside the throw-away data folder')

  const bad = await page.evaluate(() => window.rtm.backup.create('../../etc'))
  check(!bad.ok && bad.error.code === 'VALIDATION_ERROR', 'IPC rejects an invalid backup label')

  const backup = await page.evaluate(() => window.rtm.backup.create('e2e'))
  check(backup.ok && fs.existsSync(backup.data.fullPath), 'IPC backup.create wrote a backup file')

  const fontsLoaded = await page.evaluate(async () => {
    const loaded = await Promise.all([
      document.fonts.load('400 14px Inter', 'Outlet'), document.fonts.load('700 24px "Space Grotesk"', 'Route'), document.fonts.load('400 14px "IBM Plex Sans Arabic"', 'كشك')
    ])
    return loaded.map((f) => f.length)
  })
  check(fontsLoaded.every((n) => n > 0), `the packed fonts load without internet (${fontsLoaded.join(', ')})`)

  check(await page.isVisible('text=Demo data — for illustration only'), 'empty database shows the demo-data banner')

  await page.click('nav >> text=Auto Allocation')
  await page.waitForSelector('[role=dialog] >> text=No outlets with coordinates yet')
  check(await page.isDisabled('[role=dialog] button:has-text("Create draft plan")'), 'sidebar navigation works; Auto Allocation explains an empty database')
  await page.click('[role=dialog] button:has-text("Cancel")')
  await page.click('nav >> text=Coverage Analytics')
  await page.waitForSelector('text=No outlets in scope')
  check(true, 'coverage analytics explains an empty database (no demo data)')
  await page.click('text=Dashboard')
  await page.waitForSelector('text=Total outlets')

  fs.mkdirSync(path.join(root, 'test-results'), { recursive: true })
  await page.screenshot({ path: path.join(root, 'test-results', 'dashboard.png') })

  // ---- Customer Management: add a customer through the form ----
  await page.click('nav >> text=Customers')
  await page.waitForSelector('text=No customers yet')
  await page.click('button:has-text("Add customer")')
  const dlg = page.locator('[role=dialog]')
  await dlg.locator('#cf-customerCode').fill('E2E-1')
  await dlg.locator('#cf-name').fill('سوبر ماركت التجربة')
  await dlg.locator('#cf-classification').selectOption('A')
  await dlg.locator('#cf-latitude').fill('30.0444, 31.2357')
  await dlg.locator('button[type=submit]').click()
  await page.waitForSelector('text=Added customer E2E-1')
  check(await page.isVisible('td:has-text("سوبر ماركت التجربة")'), 'customer added through the form appears in the list (Arabic name)')

  const dup = await page.evaluate(() => window.rtm.customers.create({ customerCode: 'e2e-1', name: 'x', customerTypeId: 1, classification: null, potentialScore: null, status: 'active', latitude: null, longitude: null }))
  check(!dup.ok && dup.error.code === 'CONFLICT', 'duplicate customer code is refused with a clear error')
  const badCoords = await page.evaluate(() => window.rtm.customers.create({ customerCode: 'E2E-X', name: 'x', customerTypeId: 1, classification: null, potentialScore: null, status: 'active', latitude: 30, longitude: null }))
  check(!badCoords.ok && badCoords.error.code === 'VALIDATION_ERROR', 'half-filled coordinates are refused')

  // ---- Excel import: stub the Open dialog with a generated workbook ----
  const xlsxPath = path.join(userData, 'e2e-import.xlsx')
  const wb = new ExcelJS.Workbook()
  const ws = wb.addWorksheet('Customers')
  ws.addRow(['Customer Code', 'Customer Name', 'Customer Type', 'Classification', 'Governorate', 'Latitude', 'Longitude'])
  for (let i = 0; i < 250; i++) ws.addRow([`IMP-${i}`, i % 2 ? `Outlet ${i}` : `كشك ${i}`, i % 3 ? 'Grocery' : 'Kiosk', 'B', 'Giza', 30 + i / 10000, 31.2])
  ws.addRow(['E2E-1', 'Already exists', 'Kiosk'])
  ws.addRow(['BAD-1', 'Unknown type', 'Spaceship'])
  await wb.xlsx.writeFile(xlsxPath)
  await app.evaluate(({ dialog }, p) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [p] })
  }, xlsxPath)

  await page.click('nav >> text=Excel Import / Export')
  await page.click('button:has-text("Choose Excel file")')
  await page.waitForSelector('[aria-label="Import preview"]')
  check(await page.isVisible('button:has-text("Import 250 customers")'), 'preview: 250 new, 1 existing skipped, 1 error')
  check(await page.isVisible('text=Unknown customer type "Spaceship"'), 'preview lists the row error')
  await page.screenshot({ path: path.join(root, 'test-results', 'import-preview.png') })
  const before = await page.evaluate(() => window.rtm.customers.list({}))
  check(before.ok && before.data.total === 1, 'preview did not write to the database')

  await page.click('button:has-text("Import 250 customers")')
  await page.waitForSelector('text=Import complete.')
  const after = await page.evaluate(() => window.rtm.customers.list({ search: 'كشك' }))
  check(after.ok && after.data.total === 125, 'import wrote the rows (Arabic search finds 125)')
  const backups = await page.evaluate(() => window.rtm.backup.list())
  check(backups.ok && backups.data.some((b) => b.fileName.includes('pre-import')), 'backup taken before the import')

  // ---- Export with a stubbed Save dialog ----
  const exportPath = path.join(userData, 'e2e-export.xlsx')
  await app.evaluate(({ dialog }, p) => {
    dialog.showSaveDialog = async () => ({ canceled: false, filePath: p })
  }, exportPath)
  const exp = await page.evaluate(() => window.rtm.customers.exportToExcel({ governorate: 'Giza' }))
  check(exp.ok && !exp.data.cancelled && exp.data.rowCount === 250 && fs.existsSync(exportPath), 'filtered export wrote 250 rows to Excel')

  await page.click('text=View customers')
  await page.waitForSelector('text=of 251 customers')
  check(true, 'customer list shows all 251 customers with pagination')
  await page.screenshot({ path: path.join(root, 'test-results', 'customers.png') })
  await page.click('td:has-text("E2E-1")')
  await page.waitForSelector('text=Edit customer E2E-1')
  await page.screenshot({ path: path.join(root, 'test-results', 'customer-form.png') })
  await page.keyboard.press('Escape')

  // ---- Geographic Explorer ----
  // Small window (like a 1366x768 laptop or a CI screen): the map must still be usable.
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1100, 690))
  // Unreachable tile server (.invalid never resolves): the map must degrade gracefully.
  const tilesOff = await page.evaluate(() => window.rtm.settings.update({
    tileProvider: { name: 'Unreachable test provider', url: 'https://tiles.invalid/{z}/{x}/{y}.png', attribution: 'Test tiles', maxZoom: 18 }
  }))
  check(tilesOff.ok, 'tile provider is configurable through settings')
  await page.click('nav >> text=Geographic Explorer')
  await page.waitForSelector('.leaflet-container')
  await page.waitForFunction(() => document.querySelector('[aria-label="Map summary"] .big-number')?.textContent === '251')
  check(true, 'map shows all 251 located customers')
  check(await page.locator('.map-cluster').count() > 0, 'nearby customers are drawn as clusters')
  await page.waitForSelector('text=Background map tiles are not loading', { timeout: 15000 })
  check(true, 'offline / unreachable tiles show a clear notice; points still shown')
  check((await page.textContent('.leaflet-control-attribution'))?.includes('Test tiles'), 'tile attribution from settings is shown')

  // Turn the background map off through the UI (fully offline mode).
  await page.click('button:has-text("Map background")')
  await page.locator('[role=dialog] input[type=checkbox]').uncheck()
  await page.click('[role=dialog] button:has-text("Save")')
  await page.waitForSelector('[role=dialog]', { state: 'detached' })
  check(await page.locator('.leaflet-tile').count() === 0 && !(await page.isVisible('text=Background map tiles are not loading')),
    'background map can be switched off; no tile requests, no warning')

  // Import a boundary layer from a GeoJSON file (stubbed Open dialog).
  const geojsonPath = path.join(userData, 'e2e-areas.geojson')
  fs.writeFileSync(geojsonPath, JSON.stringify({
    type: 'FeatureCollection',
    features: [{ type: 'Feature', properties: { name: 'Test area' },
      geometry: { type: 'Polygon', coordinates: [[[31.15, 29.99], [31.3, 29.99], [31.3, 30.06], [31.15, 30.06], [31.15, 29.99]]] } }]
  }))
  await app.evaluate(({ dialog }, p) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [p] })
  }, geojsonPath)
  await page.click('[aria-label="Boundary layers"] button:has-text("Import")')
  const bdlg = page.locator('[role=dialog]')
  await bdlg.locator('#bi-name').fill('E2E areas')
  await bdlg.locator('#bi-source').fill('Generated by the smoke test')
  await bdlg.locator('input[type=checkbox]').check()
  await bdlg.locator('button:has-text("Choose GeoJSON file")').click()
  await page.waitForSelector('text=Imported "E2E areas" (1 areas).')
  check(await page.isVisible('[aria-label="Boundary layers"] >> text=E2E areas'), 'boundary GeoJSON imported and listed')
  check((await page.textContent('.leaflet-control-attribution'))?.includes('Generated by the smoke test'), 'boundary source is shown in the attribution')

  // Shared filter + click on a point opens the customer details.
  await page.fill('input[aria-label="Search customers"]', 'E2E-1')
  await page.waitForFunction(() => document.querySelector('[aria-label="Map summary"] .big-number')?.textContent === '1')
  await page.waitForTimeout(400)
  // The map publishes where it drew a handful of points (container pixels) in data-points.
  await page.waitForFunction(() => document.querySelector('.map-canvas')?.dataset.points?.includes('E2E-1'))
  const layout = await page.evaluate(() => {
    const el = document.querySelector('.map-canvas')
    const r = el.getBoundingClientRect()
    return { rect: [r.x, r.y, r.width, r.height], client: [el.clientWidth, el.clientHeight], points: JSON.parse(el.dataset.points),
      pane: document.querySelector('.leaflet-map-pane')?.style.transform }
  })
  console.log('[diag] map layout', JSON.stringify(layout))
  const p0 = layout.points.find((p) => p.code === 'E2E-1')
  const target = { x: layout.rect[0] + p0.x, y: layout.rect[1] + p0.y }
  check(Math.abs(p0.x - layout.client[0] / 2) <= 2 && Math.abs(p0.y - layout.client[1] / 2) <= 2, 'zooming to a single customer centres it on the map')
  await page.mouse.click(target.x, target.y)
  const selectedOk = await page.waitForSelector('[aria-label="Selected customer"] >> text=سوبر ماركت التجربة', { timeout: 10000 }).then(() => true, () => false)
  if (!selectedOk) {
    // Diagnostics for CI: what is under the click point and how the window is laid out.
    console.log('[diag]', JSON.stringify(await page.evaluate(() => {
      const el = document.querySelector('.map-canvas')
      const r = el.getBoundingClientRect()
      const hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)
      const canvas = el.querySelector('canvas')
      return {
        viewport: [innerWidth, innerHeight, devicePixelRatio], mapRect: [r.x, r.y, r.width, r.height],
        hit: hit ? `${hit.tagName}.${hit.className}` : null, pane: document.querySelector('.leaflet-map-pane')?.style.transform, canvas: canvas ? [canvas.width, canvas.height, canvas.style.transform] : null,
        scale: document.querySelector('.leaflet-control-scale')?.textContent, side: document.querySelector('.geo-side')?.innerText.slice(0, 400)
      }
    })))
    await page.screenshot({ path: path.join(root, 'test-results', 'geo-explorer-click-failed.png') })
  }
  check(selectedOk, 'clicking a customer point (drawn above the boundary) shows its details')
  await page.screenshot({ path: path.join(root, 'test-results', 'geo-explorer-selected.png') })
  // A click inside the area but away from the point selects the area and counts customers in it.
  await page.mouse.click(target.x + 60, target.y + 40)
  await page.waitForSelector('[aria-label="Selected area"] >> text=Test area')
  check(await page.isVisible('[aria-label="Selected area"] >> text=of the customers shown on the map are inside this area'),
    'clicking inside a boundary shows the area and its customer count (Turf)')

  await page.click('button:has-text("Clear filters")')
  await page.waitForFunction(() => document.querySelector('[aria-label="Map summary"] .big-number')?.textContent === '251')
  await page.click('button:has-text("Zoom to customers")')
  await page.waitForTimeout(300)
  await page.screenshot({ path: path.join(root, 'test-results', 'geo-explorer.png') })

  // Shared filters: the customer list still uses the filter set on the map.
  await page.selectOption('select[aria-label="Filter by status"]', 'prospect')
  await page.click('nav >> text=Customers')
  await page.waitForSelector('text=No customers match these filters.')
  check(await page.inputValue('select[aria-label="Filter by status"]') === 'prospect', 'filters are shared between the map and the customer list')
  await page.click('button:has-text("Clear filters")')

  // ---- Territory Management ----
  await page.click('nav >> text=Territory Management')
  await page.click('button:has-text("Create the first plan")')
  await page.locator('#np-name').fill('E2E plan')
  await page.click('[role=dialog] button:has-text("Create draft")')
  await page.waitForSelector('text=Draft: changes are not live')
  await page.waitForSelector('.territory-map.leaflet-container')
  check(true, 'new territory plan created as a draft')

  // Territory from an imported boundary area: show the layer, pick the area, save.
  await page.selectOption('#ref-layer', { label: 'E2E areas' })
  await page.waitForSelector('.territory-map .leaflet-overlay-pane path')
  await page.click('button:has-text("From boundary areas")')
  await page.locator('.territory-map').scrollIntoViewIfNeeded()
  const areaBox = await page.locator('.territory-map .leaflet-overlay-pane path').first().boundingBox()
  // A spot inside the area, away from the line of imported customers (longitude 31.2).
  await page.mouse.click(areaBox.x + areaBox.width * 0.85, areaBox.y + areaBox.height * 0.5)
  await page.waitForSelector('text=(1 selected)')
  await page.click('button:has-text("Create territory")')
  await page.waitForSelector('text=The new shape contains 251 customers.')
  check(true, 'territory built from a boundary area counts the customers inside it (Turf)')
  await page.locator('#tf-name').fill('جنوب الجيزة')
  await page.locator('#tf-owner').fill('Ahmed Ali')
  await page.click('[role=dialog] button:has-text("Save territory")')
  await page.waitForSelector('text=Added territory T01')
  await page.waitForFunction(() => document.querySelector('[aria-label="Territories"] .legend-count')?.textContent === '251')
  check(true, 'territory saved; 251 customers fall inside it')

  // Draw a second territory with the mouse (Geoman), in the empty band above the first one.
  await page.click('button[aria-label="Zoom to all territories"]')
  await page.waitForTimeout(300)
  await page.click('button:has-text("Draw territory")')
  await page.locator('.territory-map').scrollIntoViewIfNeeded()
  await page.waitForTimeout(200)
  const mapBox = await page.locator('.territory-map').boundingBox()
  const corner = (fx, fy) => page.mouse.click(mapBox.x + mapBox.width * fx, mapBox.y + mapBox.height * fy)
  await corner(0.35, 0.04)
  await corner(0.65, 0.04)
  await corner(0.5, 0.12)
  await page.click('button:has-text("Finish")')
  const drawnOk = await page.waitForSelector('text=The new shape contains 0 customers.', { timeout: 10000 }).then(() => true, () => false)
  if (!drawnOk) await page.screenshot({ path: path.join(root, 'test-results', 'territory-draw-failed.png') })
  check(drawnOk, 'a territory drawn on the map with the mouse opens the territory form')
  if (drawnOk) {
    await page.locator('#tf-name').fill('North test')
    await page.click('[role=dialog] button:has-text("Save territory")')
    await page.waitForSelector('text=Added territory T02')
  }
  await page.screenshot({ path: path.join(root, 'test-results', 'territories-draft.png') })

  // Overlaps are detected (checked through the API: a third, overlapping territory).
  const planList = await page.evaluate(() => window.rtm.plans.list())
  const planId = planList.ok ? planList.data[0].id : 0
  const extra = await page.evaluate((id) => window.rtm.territories.create({ planId: id, code: 'TMP', name: 'Overlap', ownerName: null, color: '#ec4647', notes: null,
    geometry: { type: 'Polygon', coordinates: [[[31.19, 29.99], [31.21, 29.99], [31.21, 30.03], [31.19, 30.03], [31.19, 29.99]]] } }), planId)
  const overlapped = await page.evaluate((id) => window.rtm.plans.analyze(id), planId)
  check(extra.ok && overlapped.ok && overlapped.data.overlaps.length === 1 && overlapped.data.inOverlap === 250,
    'overlapping territories and the customers inside both are detected')
  const removed = await page.evaluate((tid) => window.rtm.territories.remove(tid), extra.ok ? extra.data.id : 0)
  check(removed.ok, 'a territory can be deleted from a draft')

  // Activate the plan (confirmation, backup first).
  await page.click('button:has-text("Activate plan")')
  await page.click('[role=dialog] button:has-text("Activate plan")')
  await page.waitForSelector('text=is now the active plan')
  const backups3 = await page.evaluate(() => window.rtm.backup.list())
  check(backups3.ok && backups3.data.some((b) => b.fileName.includes('pre-plan-activation')), 'backup taken before activating a plan')
  const giza = await page.evaluate(() => window.rtm.customers.list({ search: 'E2E-1' }))
  check(giza.ok && giza.data.rows[0]?.territoryName === 'جنوب الجيزة', 'customers show their territory from the active plan')

  // Click a customer on the territory map, pin it to the other territory, see the history.
  await page.waitForFunction(() => (JSON.parse(document.querySelector('.territory-map')?.dataset.points || '[]')).length > 0)
  const tp = await page.evaluate(() => {
    const el = document.querySelector('.territory-map')
    const r = el.getBoundingClientRect()
    const p = JSON.parse(el.dataset.points)[0]
    return { x: r.x + p.x, y: r.y + p.y }
  })
  await page.mouse.click(tp.x, tp.y)
  const custOk = await page.waitForSelector('[aria-label="Selected customer"] >> text=Assignment history', { timeout: 10000 }).then(() => true, () => false)
  check(custOk, 'clicking a customer on the territory map shows its assignment')
  if (custOk && drawnOk) {
    await page.selectOption('#pin-target', { label: 'T02 – North test' })
    await page.click('button:has-text("Pin to territory")')
    await page.waitForSelector('text=Customer pinned to the territory.')
    await page.waitForSelector('[aria-label="Selected customer"] >> text=Reassigned manually')
    check(true, 'manual pin closes the old assignment and keeps it in the history')
  }
  await page.screenshot({ path: path.join(root, 'test-results', 'territories-active.png') })

  // New version: a draft copy of the active plan.
  await page.click('button:has-text("New version")')
  await page.waitForSelector('text=Created draft version 2')
  check((await page.locator('#plan-select option').allTextContents()).some((t) => t.includes('v1 (Active)')) && await page.isVisible('[aria-label="Territories"] >> text=T01'),
    'new version is a draft copy; the active plan stays active')

  // Auto Allocation: a NEW draft with balanced territories; the active plan is not changed.
  await page.click('button:has-text("Auto allocate")')
  await page.waitForSelector('[role=dialog] >> text=outlets with coordinates')
  await page.locator('#aa-count').fill('2')
  await page.locator('#aa-name').fill('E2E auto')
  await page.click('[role=dialog] button:has-text("Create draft plan")')
  await page.waitForSelector('text=Draft plan created')
  check((await page.locator('[role=dialog] tbody tr').count()) === 2, 'auto allocation shows the balance of each new territory')
  await page.screenshot({ path: path.join(root, 'test-results', 'auto-allocation-result.png') })
  await page.click('[role=dialog] button:has-text("Review on the map")')
  await page.waitForSelector('text=Auto Allocation created the draft')
  const autoPlans = await page.evaluate(() => window.rtm.plans.list())
  const autoPlan = autoPlans.ok ? autoPlans.data.find((p) => p.name === 'E2E auto') : undefined
  const autoAnalysis = autoPlan ? await page.evaluate((id) => window.rtm.plans.analyze(id), autoPlan.id) : null
  check(autoPlan?.status === 'draft' && autoPlan.source === 'auto' && autoPlans.data.some((p) => p.status === 'active' && p.version === 1),
    'auto allocation creates a draft marked automatic and leaves the active plan active')
  check(autoAnalysis?.ok && autoAnalysis.data.unassigned === 0 && autoAnalysis.data.overlaps.length === 0 && autoAnalysis.data.territories.every((t) => t.customers > 0),
    'every outlet falls inside exactly one auto-allocated territory')
  await page.screenshot({ path: path.join(root, 'test-results', 'auto-allocation-draft.png') })
  const byKm = await page.evaluate(() => window.rtm.allocation.generate({ planName: 'E2E auto km', territoryCount: 2, balanceBy: 'distance', tolerancePct: 10, includeProspects: false,
    frequency: { A: 4, B: 2, C: 1, none: 1 }, visitMinutes: { A: 30, B: 20, C: 15, none: 15 }, keepFromActivePlan: false }))
  check(byKm.ok && byKm.data.territories.length === 2 && byKm.data.territories.every((t) => t.travelKm > 0 && t.load === t.travelKm),
    'auto allocation balances estimated straight-line travel km')

  await page.click('nav >> text=Dashboard')
  await page.waitForSelector(`text=${drawnOk ? 2 : 1} territories`)
  check(true, 'dashboard shows the active territory plan')

  // ---- Route Planning (journey plans for the territories of the active plan) ----
  await page.click('nav >> text=Route Planning')
  await page.waitForSelector('text=No journey plan for T01 yet')
  check(true, 'route planning lists the territories of the active territory plan')
  await page.click('button:has-text("Create journey plan")')
  await page.click('[role=dialog] button:has-text("Create draft")')
  await page.waitForSelector('text=Created a draft journey plan for T01')
  await page.waitForSelector('text=4-week calendar')
  const routeOverview = await page.evaluate(() => window.rtm.routes.overview())
  const routeDraft = routeOverview.ok ? routeOverview.data.territories.find((t) => t.code === 'T01')?.plans[0] : null
  const routeDetail = routeDraft ? await page.evaluate((id) => window.rtm.routes.get(id), routeDraft.id) : null
  check(Boolean(routeDetail?.ok && routeDetail.data.summary.visitsPerCycle > 0 && routeDetail.data.summary.daysOverLimit === 0),
    `journey plan generated (${routeDetail?.ok ? routeDetail.data.summary.visitsPerCycle : '?'} visits per 4 weeks, ${routeDetail?.ok ? routeDetail.data.summary.minDayVisits + '–' + routeDetail.data.summary.maxDayVisits : '?'} per day)`)
  const stopMarkers = await page.waitForSelector('.route-map .route-stop', { timeout: 10000 }).then(() => page.locator('.route-map .route-stop').count(), () => 0)
  check(stopMarkers > 0 && stopMarkers === await page.locator('.route-stop-list li').count(), `the selected day's route is drawn with ${stopMarkers} numbered stops`)
  await page.screenshot({ path: path.join(root, 'test-results', 'route-planning.png') })

  // Move the first outlet of the day to another day (draft only).
  await page.locator('.route-stop-list li button').first().click()
  const moveOptions = await page.locator('#move-day option').allTextContents()
  await page.selectOption('#move-day', { label: moveOptions[1] })
  await page.waitForSelector(`text=Moved to ${moveOptions[1]} (all weeks)`)
  check(true, 'an outlet can be moved to another day in a draft')

  // Activate (confirmation + backup) and export to Excel.
  await page.getByRole('button', { name: 'Activate', exact: true }).click()
  await page.click('[role=dialog] button:has-text("Activate journey plan")')
  await page.waitForSelector('text=is now the active journey plan')
  const backups4 = await page.evaluate(() => window.rtm.backup.list())
  check(backups4.ok && backups4.data.some((b) => b.fileName.includes('pre-route-activation')), 'backup taken before activating a journey plan')
  const routeExportPath = path.join(userData, 'e2e-journey.xlsx')
  await app.evaluate(({ dialog }, p) => {
    dialog.showSaveDialog = async () => ({ canceled: false, filePath: p })
  }, routeExportPath)
  await page.click('button:has-text("Export to Excel")')
  await page.waitForSelector('text=visits to')
  const journeyBook = new ExcelJS.Workbook()
  await journeyBook.xlsx.readFile(routeExportPath)
  check(journeyBook.getWorksheet('Journey plan')?.rowCount === 1 + (routeDetail?.ok ? routeDetail.data.summary.visitsPerCycle : -1), 'journey plan exported to Excel, one row per visit')
  const fixed = routeDraft ? await page.evaluate((id) => window.rtm.routes.generate(id), routeDraft.id) : null
  check(Boolean(fixed && !fixed.ok && fixed.error.code === 'CONFLICT'), 'the active journey plan cannot be regenerated')
  await page.locator('.route-grid-card').scrollIntoViewIfNeeded()
  await page.screenshot({ path: path.join(root, 'test-results', 'route-planning-calendar.png') })
  await page.locator('.route-day-layout').scrollIntoViewIfNeeded()
  await page.screenshot({ path: path.join(root, 'test-results', 'route-planning-active.png') })

  // ---- Outlet Clusters (small groups of nearby outlets inside a territory) ----
  await page.click('nav >> text=Outlet Clusters')
  await page.waitForSelector('text=Outlets in clusters')
  await page.click('button:has-text("Split automatically")')
  await page.fill('#cluster-size', '5')
  await page.click('[role=dialog] button:has-text("Split")')
  await page.waitForSelector('text=/Made \\d+ clusters/')
  const clusterOverview = await page.evaluate(() => window.rtm.clusters.overview())
  const clusterTerritory = clusterOverview.ok ? clusterOverview.data.territories.find((t) => t.code === 'T01') : null
  const clusterDetail = clusterTerritory ? await page.evaluate((id) => window.rtm.clusters.get(id), clusterTerritory.territoryId) : null
  const sizes = clusterDetail?.ok ? clusterDetail.data.clusters.map((k) => k.outletCount) : []
  check(sizes.length > 0 && Math.max(...sizes) <= 5 && Math.max(...sizes) - Math.min(...sizes) <= 1,
    `territory split automatically into ${sizes.length} clusters of ${Math.min(...sizes)}–${Math.max(...sizes)} outlets (size chosen: 5)`)
  const labels = await page.waitForSelector('.cluster-map .cluster-label', { timeout: 10000 }).then(() => page.locator('.cluster-map .cluster-label').count(), () => 0)
  check(labels === sizes.length, `every cluster is outlined and labelled on the map (${labels})`)
  await page.screenshot({ path: path.join(root, 'test-results', 'clusters.png') })

  // Box-select outlets on the map and group them into a new cluster by hand.
  await page.click('button:has-text("Box select")')
  await page.locator('.cluster-map').scrollIntoViewIfNeeded()
  const clusterBox = await page.locator('.cluster-map').boundingBox()
  // Start right of the zoom buttons.
  await page.mouse.move(clusterBox.x + clusterBox.width * 0.3, clusterBox.y + clusterBox.height * 0.15)
  await page.mouse.down()
  await page.mouse.move(clusterBox.x + clusterBox.width * 0.5, clusterBox.y + clusterBox.height * 0.6, { steps: 8 })
  await page.mouse.move(clusterBox.x + clusterBox.width * 0.9, clusterBox.y + clusterBox.height * 0.9, { steps: 8 })
  await page.mouse.up()
  await page.waitForSelector('text=/\\d+ outlets selected/')
  check(true, 'outlets can be selected on the map with a box')
  await page.click('.selection-card button:has-text("New cluster")')
  await page.fill('#new-cluster-name', 'E2E hand-made')
  await page.click('[role=dialog] button:has-text("Create cluster")')
  await page.waitForSelector('text=/Created cluster C\\d+ with/')
  const afterManual = clusterTerritory ? await page.evaluate((id) => window.rtm.clusters.get(id), clusterTerritory.territoryId) : null
  const manual = afterManual?.ok ? afterManual.data.clusters.find((k) => k.name === 'E2E hand-made') : null
  check(Boolean(manual && manual.locked && manual.source === 'manual'), `a cluster made by hand is saved and locked (${manual?.outletCount ?? '?'} outlets)`)
  await page.screenshot({ path: path.join(root, 'test-results', 'clusters-manual.png') })
  const clusterExportPath = path.join(userData, 'e2e-clusters.xlsx')
  await app.evaluate(({ dialog }, p) => {
    dialog.showSaveDialog = async () => ({ canceled: false, filePath: p })
  }, clusterExportPath)
  await page.click('button:has-text("Export to Excel")')
  await page.waitForSelector('text=/Exported \\d+ outlets to/')
  const clusterBook = new ExcelJS.Workbook()
  await clusterBook.xlsx.readFile(clusterExportPath)
  check(afterManual?.ok && clusterBook.getWorksheet('Clusters')?.rowCount === 1 + afterManual.data.customers.length, 'clusters exported to Excel, one row per outlet')

  // Journey plan that keeps each cluster on one day (new draft; the active one stays).
  const keepPlan = await page.evaluate(async ({ territoryId, planId }) => {
    const current = await window.rtm.routes.get(planId)
    if (!current.ok) return current
    const created = await window.rtm.routes.create({ territoryId, settings: { ...current.data.settings, keepClustersTogether: true } })
    return created.ok ? window.rtm.routes.get(created.data.id) : created
  }, { territoryId: clusterTerritory?.territoryId, planId: routeDraft?.id })
  // The e2e territory has one big hand-made cluster (all outlets), too big for one day: its parts must be on consecutive days.
  const consecutive = (k, wd) => k.weekdays.map((d) => wd.indexOf(d)).every((x, i, a) => i === 0 || x === a[i - 1] + 1)
  check(Boolean(keepPlan?.ok && keepPlan.data.settings.keepClustersTogether && keepPlan.data.clusterCount > 0 &&
      keepPlan.data.clustersOnSeveralDays.every((k) => consecutive(k, keepPlan.data.settings.workingDays))),
    `journey plan keeps clusters together; a cluster too big for one day is split over consecutive days (${keepPlan?.ok ? keepPlan.data.clustersOnSeveralDays.map((k) => k.code + ': ' + k.weekdays.length + ' days').join(', ') || 'none split' : '?'})`)

  // ---- Coverage Analytics (read-only) ----
  await page.click('nav >> text=Coverage Analytics')
  await page.waitForSelector('text=Covered by journey plans')
  const cov = await page.evaluate(() => window.rtm.coverage.get({ includeProspects: false }))
  const activeRoute = await page.evaluate(() => window.rtm.routes.overview())
  const routedCustomers = activeRoute.ok ? activeRoute.data.territories.flatMap((t) => t.plans).filter((p) => p.status === 'active').reduce((n, p) => n + p.customerCount, 0) : -1
  const stageSum = cov.ok ? Object.values(cov.data.stages).reduce((a, b) => a + b, 0) : -1
  check(cov.ok && cov.data.totals.covered === routedCustomers && cov.data.totals.covered > 0 && stageSum === cov.data.totals.outlets,
    `coverage report: ${cov.ok ? cov.data.totals.covered : '?'} of ${cov.ok ? cov.data.totals.outlets : '?'} outlets covered, matching the active journey plan`)
  check(cov.ok && cov.data.gaps.length === cov.data.totals.outlets - cov.data.totals.covered && cov.data.gaps.every((g) => g.stage !== 'covered'),
    'every uncovered outlet is listed with a reason')
  await page.getByRole('button', { name: 'District', exact: true }).click()
  await page.waitForSelector('th:has-text("Governorate")')
  check(true, 'coverage breakdown switches to districts')
  const coverageExportPath = path.join(userData, 'e2e-coverage.xlsx')
  await app.evaluate(({ dialog }, p) => {
    dialog.showSaveDialog = async () => ({ canceled: false, filePath: p })
  }, coverageExportPath)
  await page.click('button:has-text("Export to Excel")')
  await page.waitForSelector('text=Saved the coverage report')
  const coverageBook = new ExcelJS.Workbook()
  await coverageBook.xlsx.readFile(coverageExportPath)
  check(cov.ok && coverageBook.getWorksheet('Gaps')?.rowCount === 1 + cov.data.gaps.length && Boolean(coverageBook.getWorksheet('By territory')),
    'coverage report exported to Excel with every gap row')
  await page.getByRole('button', { name: 'Territory', exact: true }).click()
  await page.screenshot({ path: path.join(root, 'test-results', 'coverage.png') })
  await page.locator('#coverage-gaps').scrollIntoViewIfNeeded()
  await page.screenshot({ path: path.join(root, 'test-results', 'coverage-gaps.png') })

  // Remove the boundary layer (confirmation + backup first).
  await page.click('nav >> text=Geographic Explorer')
  await page.click('button[aria-label="Remove boundary layer E2E areas"]')
  await page.click('[role=dialog] button:has-text("Remove layer")')
  await page.waitForSelector('text=Removed boundary layer "E2E areas"')
  const backups2 = await page.evaluate(() => window.rtm.backup.list())
  check(backups2.ok && backups2.data.some((b) => b.fileName.includes('pre-boundary-remove')), 'backup taken before removing a boundary layer')

  // ---- Settings & Backup: backup list, manual backup, database info, restore across a restart ----
  await page.click('nav >> text=Settings & Backup')
  await page.waitForSelector('[aria-label="Backups"] >> text=Before removing a boundary layer')
  check(await page.isVisible('text=Schema v'), 'settings shows the backups and the database information')
  await page.fill('#backup-label', 'e2e settings')
  await page.click('button:has-text("Back up now")')
  await page.waitForSelector('text=Backup saved: ')
  const listed = await page.evaluate(() => window.rtm.backup.list())
  const restorePoint = listed.ok ? listed.data.find((b) => b.fileName.endsWith('-e2e-settings.db')) : null
  check(Boolean(restorePoint), 'a labelled backup is made from the settings page')
  await page.click('button:has-text("Check database")')
  await page.waitForSelector('text=passed the integrity and link checks')
  check(true, 'database check passes')

  // Change data after the backup, then restore it (the restart is stubbed; the app is relaunched below).
  const extraType = await page.evaluate(() => window.rtm.customerTypes.create({ name: 'E2E after backup' }))
  check(extraType.ok, 'data changed after the backup')
  await app.evaluate(({ app: electronApp }) => {
    globalThis.__e2eQuit = electronApp.quit
    electronApp.relaunch = () => {}
    electronApp.quit = () => {}
  })
  await page.click(`button[aria-label="Restore ${restorePoint?.fileName}"]`)
  await page.click('[role=dialog] input[type=checkbox]')
  await page.click('[role=dialog] button:has-text("Restore and restart")')
  await page.waitForSelector('text=Restarting the app…')
  const listedAfter = await page.evaluate(() => window.rtm.backup.list())
  check(listedAfter.ok && listedAfter.data.some((b) => b.fileName.includes('pre-restore')), 'a pre-restore backup is taken before restoring')
  await page.screenshot({ path: path.join(root, 'test-results', 'settings.png') })

  // Failed tile downloads are logged by Chromium as console errors; they are expected above.
  const realErrors = errors.filter((e) => !/Failed to load resource/.test(e))
  check(realErrors.length === 0, `no renderer errors${realErrors.length ? ': ' + realErrors.join(' | ') : ''}`)

  // Restart: the restore is applied before the database opens.
  await app.evaluate(({ app: electronApp }) => {
    electronApp.quit = globalThis.__e2eQuit
  })
  await app.close()
  app = await launch()
  const page2 = await app.firstWindow()
  await page2.waitForSelector('text=Total outlets', { timeout: 20000 })
  const types2 = await page2.evaluate(() => window.rtm.customerTypes.list())
  const info2 = await page2.evaluate(() => window.rtm.app.getInfo())
  check(types2.ok && !types2.data.some((t) => t.name === 'E2E after backup') && info2.ok && info2.data.lastRestore?.ok === true,
    'after the restart the backup is restored (later changes are gone)')
  await page2.click('nav >> text=Settings & Backup')
  await page2.waitForSelector('text=Restored the backup')
  check(true, 'settings reports the completed restore and where the replaced data is kept')
  await page2.screenshot({ path: path.join(root, 'test-results', 'settings-restored.png') })
} finally {
  await app.close()
  fs.rmSync(userData, { recursive: true, force: true })
}

if (failures.length) {
  console.error(`\n${failures.length} smoke check(s) failed`)
  process.exit(1)
}
console.log('\nAll smoke checks passed')
