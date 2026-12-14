import { shell, type BrowserWindow, type IpcMainInvokeEvent, type Session } from 'electron'
import { pathToFileURL } from 'node:url'

/** Strict Content-Security-Policy for the packaged app. Map tiles may be loaded over https. */
export const PRODUCTION_CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'", // Leaflet sets inline styles on map elements
  "img-src 'self' data: blob: https:",
  "font-src 'self' data:",
  "connect-src 'self'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'"
].join('; ')

/**
 * Decides whether an IPC request comes from our own UI.
 * Dev: the electron-vite dev server URL. Production: our bundled index.html file.
 */
export function createSenderCheck(devServerUrl: string | undefined, rendererIndexPath: string) {
  const prodUrl = pathToFileURL(rendererIndexPath).href
  return (event: IpcMainInvokeEvent): boolean => {
    const url = event.senderFrame?.url
    if (!url) return false
    return isTrustedUrl(url, devServerUrl, prodUrl)
  }
}

export function isTrustedUrl(url: string, devServerUrl: string | undefined, prodUrl: string): boolean {
  if (devServerUrl) {
    try {
      return new URL(url).origin === new URL(devServerUrl).origin
    } catch {
      return false
    }
  }
  // Ignore the #/route hash used by the UI router.
  return url.split('#')[0] === prodUrl
}

/** Opens only http(s) links, and only in the user's default browser, never inside the app. */
export function hardenWindow(win: BrowserWindow, isTrustedNavigation: (url: string) => boolean): void {
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) void shell.openExternal(url)
    return { action: 'deny' }
  })
  win.webContents.on('will-navigate', (event, url) => {
    if (!isTrustedNavigation(url)) event.preventDefault()
  })
  win.webContents.on('will-attach-webview', (event) => event.preventDefault())
}

export function applySessionSecurity(session: Session, isDev: boolean): void {
  // Deny all permission requests (camera, geolocation, notifications...). None are needed.
  session.setPermissionRequestHandler((_wc, _permission, callback) => callback(false))
  if (!isDev) {
    session.webRequest.onHeadersReceived((details, callback) => {
      callback({ responseHeaders: { ...details.responseHeaders, 'Content-Security-Policy': [PRODUCTION_CSP] } })
    })
  }
}
