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
  check(errors.length === 0, `no renderer errors${errors.length ? ': ' + errors.join(' | ') : ''}`)
} finally {
  await app.close()
  fs.rmSync(userData, { recursive: true, force: true })
}

if (failures.length) {
  console.error(`\n${failures.length} smoke check(s) failed`)
  process.exit(1)
}
console.log('\nAll smoke checks passed')
