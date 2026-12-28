# RTM Intelligence – notes for AI assistants

- Read `docs/ARCHITECTURE.md` before changing main/preload/IPC/database code.
- Every IPC call goes through `src/shared/ipc-channels.ts` + `src/shared/ipc-contract.ts`
  (channel, types, zod schema) and `src/main/ipc/handlers.ts`. Never expose ipcRenderer or Node to the UI.
- The preload must import only `electron` at runtime (it is sandboxed).
- Database access only in the main process. Never edit a shipped migration; add a new one.
- Never delete or overwrite user data without explicit approval. Demo data stays out of the database.
- No public bulk geocoding; no travel times. Road km only from the local OSRM engine (`services/roads`), always labelled; run OSRM as a separate process, never as a Node add-on.
- Checks: `npm run typecheck`, `npm test` (runs Vitest under Electron's Node), `npm run build`, `npm run test:e2e`.
  In a Linux container as root: `RTM_E2E_NO_SANDBOX=1 xvfb-run -a npm run test:e2e`.
- `.npmrc` sets ignore-scripts=true on purpose (npm 11 otherwise node-gyp-builds better-sqlite3). Do not add install-time scripts; put checks in scripts/check-env.mjs.
- Windows installers cannot be built on Linux without wine; CI builds them on windows-latest.
