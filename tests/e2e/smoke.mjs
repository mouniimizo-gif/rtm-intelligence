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

const app = await electron.launch({
  args: [...extraArgs, `--user-data-dir=${userData}`, root],
  env: { ...process.env, ELECTRON_RENDERER_URL: '', NODE_ENV: 'production' }
})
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

  check(await page.isVisible('text=Demo data — for illustration only'), 'empty database shows the demo-data banner')

  await page.click('text=Territory Management')
  await page.waitForSelector('text=This module is planned')
  check(true, 'sidebar navigation works')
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
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1100, 720))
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
  // Find the drawn point on the map canvas by its colour (Kiosk = palette slot 1, #257de0)
  // and click exactly there, so the test does not depend on window size or layout timing.
  const target = await page.evaluate(() => {
    const canvas = document.querySelector('.map-canvas canvas')
    const r = canvas.getBoundingClientRect()
    const data = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data
    let sx = 0, sy = 0, n = 0
    for (let y = 0; y < canvas.height; y++) {
      for (let x = 0; x < canvas.width; x++) {
        const k = (y * canvas.width + x) * 4
        if (Math.abs(data[k] - 0x25) < 12 && Math.abs(data[k + 1] - 0x7d) < 12 && Math.abs(data[k + 2] - 0xe0) < 12 && data[k + 3] > 200) { sx += x; sy += y; n++ }
      }
    }
    if (n === 0) return null
    return { x: r.left + (sx / n) * (r.width / canvas.width), y: r.top + (sy / n) * (r.height / canvas.height), pixels: n }
  })
  console.log('[diag] point found on canvas:', JSON.stringify(target))
  if (target) await page.mouse.click(target.x, target.y)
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
        hit: hit ? `${hit.tagName}.${hit.className}` : null, canvas: canvas ? [canvas.width, canvas.height, canvas.style.transform] : null,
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

  // Remove the boundary layer (confirmation + backup first).
  await page.click('nav >> text=Geographic Explorer')
  await page.click('button[aria-label="Remove boundary layer E2E areas"]')
  await page.click('[role=dialog] button:has-text("Remove layer")')
  await page.waitForSelector('text=Removed boundary layer "E2E areas"')
  const backups2 = await page.evaluate(() => window.rtm.backup.list())
  check(backups2.ok && backups2.data.some((b) => b.fileName.includes('pre-boundary-remove')), 'backup taken before removing a boundary layer')

  // Failed tile downloads are logged by Chromium as console errors; they are expected above.
  const realErrors = errors.filter((e) => !/Failed to load resource/.test(e))
  check(realErrors.length === 0, `no renderer errors${realErrors.length ? ': ' + realErrors.join(' | ') : ''}`)
} finally {
  await app.close()
  fs.rmSync(userData, { recursive: true, force: true })
}

if (failures.length) {
  console.error(`\n${failures.length} smoke check(s) failed`)
  process.exit(1)
}
console.log('\nAll smoke checks passed')
