import { app, BrowserWindow, dialog, session } from 'electron'
import path from 'node:path'
import type Database from 'better-sqlite3'
import { APP_NAME } from '@shared/constants'
import { bootstrapDatabase } from './db/bootstrap'
import { registerIpcHandlers } from './ipc/handlers'
import { applySessionSecurity, createSenderCheck, hardenWindow, isTrustedUrl } from './security'
import { pathToFileURL } from 'node:url'

const devServerUrl = process.env['ELECTRON_RENDERER_URL']
const isDev = !app.isPackaged && Boolean(devServerUrl)
const rendererIndex = path.join(__dirname, '../renderer/index.html')
let db: Database.Database | null = null
let mainWindow: BrowserWindow | null = null

function createWindow(): BrowserWindow {
  const win = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1100,
    minHeight: 700,
    show: false,
    title: APP_NAME,
    backgroundColor: '#f5f7fa',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      allowRunningInsecureContent: false,
      spellcheck: false
    }
  })

  const prodUrl = pathToFileURL(rendererIndex).href
  hardenWindow(win, (url) => isTrustedUrl(url, isDev ? devServerUrl : undefined, prodUrl))
  win.once('ready-to-show', () => win.show())

  if (isDev && devServerUrl) void win.loadURL(devServerUrl)
  else void win.loadFile(rendererIndex)
  return win
}

// Only one running copy: two copies writing to the same database is unsafe.
if (!app.requestSingleInstanceLock()) {
  app.quit()
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore()
      mainWindow.focus()
    }
  })

  app.whenReady().then(() => {
    app.setAppUserModelId('com.internal.rtm-intelligence')
    const userData = app.getPath('userData')
    const dbPath = path.join(userData, 'data', 'rtm.db')
    const backupDir = path.join(userData, 'backups')

    try {
      const boot = bootstrapDatabase(dbPath, backupDir)
      db = boot.db
      registerIpcHandlers({
        db,
        dbPath,
        backupDir,
        schemaVersion: boot.schemaVersion,
        preMigrationBackup: boot.preMigrationBackup,
        isTrustedSender: createSenderCheck(isDev ? devServerUrl : undefined, rendererIndex)
      })
    } catch (err) {
      dialog.showErrorBox(`${APP_NAME} could not open its database`, `${(err as Error).message}\n\nDatabase: ${dbPath}`)
      app.quit()
      return
    }

    applySessionSecurity(session.defaultSession, isDev)
    mainWindow = createWindow()

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) mainWindow = createWindow()
    })
  })

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit()
  })

  app.on('will-quit', () => {
    db?.close()
    db = null
  })
}
