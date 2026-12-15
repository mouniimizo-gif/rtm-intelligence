import { HashRouter, Navigate, Route, Routes } from 'react-router-dom'
import { AppShell } from './layout/AppShell'
import { DashboardPage } from './pages/DashboardPage'
import { PlannedModulePage } from './pages/PlannedModulePage'
import { CustomersPage } from './pages/CustomersPage'
import { ImportExportPage } from './pages/ImportExportPage'
import { GeoExplorerPage } from './pages/GeoExplorerPage'
import { TerritoriesPage } from './pages/TerritoriesPage'
import { RoutePlanningPage } from './pages/RoutePlanningPage'
import { CoveragePage } from './pages/CoveragePage'
import { ClustersPage } from './pages/ClustersPage'
import { SettingsPage } from './pages/SettingsPage'
import { MODULES } from './lib/modules'

/** HashRouter is used because the packaged app loads from a local file, not a web server. */
export function App() {
  return (
    <HashRouter>
      <Routes>
        <Route element={<AppShell />}>
          <Route index element={<Navigate to="/dashboard" replace />} />
          <Route path="/dashboard" element={<DashboardPage />} />
          <Route path="/customers" element={<CustomersPage />} />
          <Route path="/import-export" element={<ImportExportPage />} />
          <Route path="/geo-explorer" element={<GeoExplorerPage />} />
          <Route path="/territories" element={<TerritoriesPage />} />
          <Route path="/auto-allocation" element={<TerritoriesPage openAutoAllocation />} />
          <Route path="/clusters" element={<ClustersPage />} />
          <Route path="/route-planning" element={<RoutePlanningPage />} />
          <Route path="/coverage" element={<CoveragePage />} />
          <Route path="/settings" element={<SettingsPage />} />
          {MODULES.filter((m) => m.status === 'planned').map((m) => (
            <Route key={m.id} path={m.path} element={<PlannedModulePage module={m} />} />
          ))}
          <Route path="*" element={<Navigate to="/dashboard" replace />} />
        </Route>
      </Routes>
    </HashRouter>
  )
}
