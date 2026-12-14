/**
 * End-to-end smoke test: launches the BUILT app (run `npm run build` first) with a
 * throw-away data folder, checks the window, the IPC bridge, security settings and the
 * dashboard, then saves a screenshot to test-results/. Your real data is never touched.
 *
 *   npm run test:e2e
 */
import { _electron as electron } from 'playwright'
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
