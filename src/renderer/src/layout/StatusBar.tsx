import { useIpc } from '../lib/api'

export function StatusBar() {
  const info = useIpc(() => window.rtm.app.getInfo())
  return (
    <footer className="statusbar">
      {info.status === 'ready' && (
        <>
          <span>v{info.data.version}</span>
          <span>Schema v{info.data.schemaVersion}</span>
          <span title={info.data.databasePath}>Local database: {info.data.databasePath}</span>
        </>
      )}
      {info.status === 'error' && <span className="statusbar-error">Database status unavailable: {info.message}</span>}
      {info.status === 'loading' && <span>Connecting to local database…</span>}
    </footer>
  )
}
