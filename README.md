# RTM Intelligence

Internal **Route to Market** desktop application for Windows 10/11: customer outlets,
territories, beat planning, route planning and coverage analytics.

- No login, no accounts, no cloud: everything is stored in a **local SQLite database**.
- Electron + React + Vite + TypeScript, secure IPC (see [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)).

## Status

| Module | Status |
|---|---|
| App shell, sidebar navigation | ✅ Built |
| Local database, migrations, backups (engine) | ✅ Built |
| Dashboard (shows labelled **demo data** until customers exist) | ✅ Built |
| Customers, Excel Import/Export, Geographic Explorer, Territory Management, Auto Allocation, Beat Planning, Route Planning, Coverage Analytics, Settings & Backup UI | ⏳ Planned |

---

## 1. One-time setup on Windows

You need two free programs.

1. **Node.js LTS** (22.12 or newer; 22, 24 and 26 are tested) – download the *Windows Installer (.msi)*
   from <https://nodejs.org> and install with the default options.
2. **Git** – download from <https://git-scm.com/download/win> and install with the defaults.
3. **VS Code** (recommended) – <https://code.visualstudio.com>.

Check they work. Open **PowerShell** (Start menu → type `PowerShell` → Enter) and run:

```powershell
node -v    # should print v22.12 or newer
npm -v
git --version
```

> If PowerShell says *"running scripts is disabled on this system"* when you run `npm`,
> run this once, then close and reopen PowerShell:
> `Set-ExecutionPolicy -Scope CurrentUser RemoteSigned`

## 2. Get the code and install dependencies

In PowerShell:

```powershell
cd D:\MTM
git clone https://github.com/mouniimizo-gif/rtm-intelligence.git RTM-Intelligence
cd RTM-Intelligence
npm install
```

(If you already have the folder `D:\MTM\RTM-Intelligence`, just `cd` into it and run `npm install`.)

`npm install` downloads the libraries. Electron itself (about 100 MB) is downloaded
automatically, once, the first time you run `npm run dev`, `npm test` or `npm run build`
(the environment check does this). To download it right away instead, run `npm run check-env`.

No Visual Studio / C++ build tools are needed: the SQLite module ships ready-made Windows
binaries. The project's `.npmrc` turns off package install scripts so npm never tries to
compile it (newer npm versions otherwise attempt this and fail without Visual Studio).

### Troubleshooting `npm install`

| Problem | Fix |
|---|---|
| `gyp ERR! find VS` / `Could not find any Visual Studio installation` | Your copy is missing the `.npmrc` file. Get the latest code (see below), delete `node_modules`, run `npm install` again |
| `EPERM: operation not permitted, rmdir ...node_modules...` | A program is holding files open. Close VS Code terminals, the app and any running `npm run dev`, then delete `node_modules` and retry |
| `Error: Electron uninstall` | The Electron runtime was not downloaded yet. Run `npm run check-env` (or `npx install-electron`), then `npm run dev` |
| `[RTM Intelligence] Environment check failed` | Follow the message it prints (Node version too old, dependencies missing, or Electron download failed) |

To start clean in PowerShell:

```powershell
cd D:\MTM\RTM-Intelligence
Remove-Item -Recurse -Force node_modules
npm install
```

## 3. Run the app in development mode

```powershell
npm run dev
```

The app window opens. Code changes in `src/renderer` refresh the window automatically;
changes in `src/main` restart the app. Stop with `Ctrl + C` in PowerShell.

Tip: in VS Code use **File → Open Folder → D:\MTM\RTM-Intelligence**, then
**Terminal → New Terminal** and run the same commands there.

## 4. Run the tests

| Command | What it checks |
|---|---|
| `npm run typecheck` | TypeScript types in main, preload and UI |
| `npm test` | Unit tests: database schema, migrations, backups, settings, IPC security, UI components |
| `npm run build` | Production build into `out/` |
| `npm run test:e2e` | Starts the built app with a temporary empty database and checks the window, security settings, IPC and dashboard. Saves `test-results/dashboard.png` |
| `npm run test:all` | All of the above in order |

The tests never touch your real database.

## 5. Build the Windows installer

```powershell
npm run dist:win
```

The installer is created at `release\0.1.0\RTM-Intelligence-Setup-0.1.0.exe`.
Double-click it to install. Windows SmartScreen may warn because the installer is not
code-signed (normal for internal tools): click **More info → Run anyway**.

**Alternative without building locally:** every push to `main` runs the GitHub Actions
workflow (`.github/workflows/ci.yml`) on a Windows machine. Open the repository on GitHub →
**Actions** → latest run → **Artifacts** → download `RTM-Intelligence-installer`.

## Where is my data?

| What | Location |
|---|---|
| Database | `%APPDATA%\RTM Intelligence\data\rtm.db` |
| Backups | `%APPDATA%\RTM Intelligence\backups\` |

Paste `%APPDATA%\RTM Intelligence` into the File Explorer address bar to open it.

- Uninstalling the app **does not** delete the database or backups.
- Before any database upgrade, the app automatically saves a `pre-migration` backup.
- Only one copy of the app can run at a time (protects the database).

## Important limitations (by design)

- **Map tiles:** the default public OpenStreetMap tile server is for light use only
  ([tile usage policy](https://operations.osmfoundation.org/policies/tiles/)). For regular
  team use, configure your own or a commercial tile provider in Settings (coming in a later step).
- **Geocoding:** no bulk address lookup against public servers. Coordinates come from your data.
- **Routing:** distances are straight-line until a routing service is configured.
  The app will not show road travel times without one.

## Project structure

```
src/main/        Electron main process: window, security, IPC handlers, database, backup
src/preload/     Secure bridge that exposes window.rtm to the UI
src/shared/      IPC contract, types and constants used by every layer
src/renderer/    React UI (layout, pages, components, styles)
tests/           Unit tests (main, shared, renderer) and the e2e smoke test
resources/       App icon
docs/            Architecture notes
```
