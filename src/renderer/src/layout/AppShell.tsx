import { Outlet, useLocation } from 'react-router-dom'
import { Sidebar } from './Sidebar'
import { StatusBar } from './StatusBar'
import { MODULES } from '../lib/modules'

export function AppShell() {
  const { pathname } = useLocation()
  const current = MODULES.find((m) => pathname.startsWith(m.path))

  return (
    <div className="shell">
      <Sidebar />
      <div className="shell-main">
        <header className="topbar">
          <div>
            <h1 className="topbar-title">{current?.label ?? 'RTM Intelligence'}</h1>
            {current && <p className="topbar-subtitle">{current.summary}</p>}
          </div>
        </header>
        <main className="content" id="main-content">
          <Outlet />
        </main>
        <StatusBar />
      </div>
    </div>
  )
}
