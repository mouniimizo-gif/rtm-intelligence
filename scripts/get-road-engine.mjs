// Fetches the OSRM road engine (Windows programs) into resources/road-engine/.
//   npm run roads:engine
// Fixed version, checked against known SHA-256 fingerprints before anything is unpacked.
//
// If this PC cannot reach github.com, download the programs file on another device
// (or get it from a colleague) and point to it; it is checked the same way:
//   $env:RTM_ROAD_ENGINE_FILE = "D:\path\to\node_osrm-v26.10.0-8-win32-x64-Release.tar.gz"
//   npm run roads:engine
// Runs only when you ask for it (or when building the installer), never during npm install.
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const VERSION = '26.10.0'
const PROGRAMS = {
  url: `https://github.com/Project-OSRM/osrm-backend/releases/download/v${VERSION}/node_osrm-v${VERSION}-8-win32-x64-Release.tar.gz`,
  sha256: '0ea2fd28fe848a9c9fbd7f99e63caca774c4aa1f08770a13e45ba3b0128598f3'
}
const PACKAGE = {
  url: `https://registry.npmjs.org/@project-osrm/osrm/-/osrm-${VERSION}.tgz`,
  sha256: '7fdf897cbc934a3dcba8af91a26ea823c95ec9ed3a481b002ceac9afefe1f668'
}
const EXES = ['osrm-extract.exe', 'osrm-partition.exe', 'osrm-customize.exe', 'osrm-routed.exe']
const RUNTIME = ['msvcp140.dll', 'vcruntime140.dll', 'vcruntime140_1.dll']

const target = path.resolve(import.meta.dirname, '..', 'resources', 'road-engine')
const versionFile = path.join(target, 'VERSION')

if (process.platform !== 'win32') {
  console.error('[road engine] Only the Windows programs are packaged. Run this on Windows.')
  process.exit(1)
}
if (fs.existsSync(versionFile) && fs.readFileSync(versionFile, 'utf8').trim() === VERSION) {
  console.log(`[road engine] Version ${VERSION} is already installed.`)
  process.exit(0)
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rtm-road-engine-'))
async function fetchAndUnpack({ url, sha256, localFile }, name) {
  let data
  if (localFile) {
    console.log(`[road engine] Using local file ${localFile}`)
    data = fs.readFileSync(localFile)
  } else {
    console.log(`[road engine] Downloading ${url}`)
    const res = await fetch(url)
    if (!res.ok) throw new Error(`Download failed: HTTP ${res.status}`)
    data = Buffer.from(await res.arrayBuffer())
  }
  const actual = createHash('sha256').update(data).digest('hex')
  if (actual !== sha256) throw new Error(`The downloaded file is not the expected one (${actual}). Nothing was installed.`)
  const dir = path.join(tmp, name)
  fs.mkdirSync(dir)
  fs.writeFileSync(path.join(dir, 'a.tgz'), data)
  // Windows' own tar.exe (Windows 10 and newer); a Git Bash tar would misread "C:".
  execFileSync(path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe'), ['-xzf', 'a.tgz'], { cwd: dir, stdio: 'inherit' })
  return dir
}

try {
  const localPrograms = process.env.RTM_ROAD_ENGINE_FILE?.trim() || undefined
  const programs = path.join(await fetchAndUnpack({ ...PROGRAMS, localFile: localPrograms }, 'programs'), 'binding_napi_v8')
  const pkg = path.join(await fetchAndUnpack(PACKAGE, 'package'), 'package')
  fs.rmSync(target, { recursive: true, force: true })
  fs.mkdirSync(target, { recursive: true })
  for (const f of EXES) fs.copyFileSync(path.join(programs, f), path.join(target, f))
  // Not cpSync: in Node.js 22 on Windows it mishandles folders with Arabic letters.
  await fs.promises.cp(path.join(pkg, 'profiles'), path.join(target, 'profiles'), { recursive: true })
  fs.copyFileSync(path.join(pkg, 'LICENSE.TXT'), path.join(target, 'LICENSE.TXT'))
  // Microsoft's C++ runtime, placed next to the programs so a PC without it can run them too.
  const missing = RUNTIME.filter((dll) => {
    const source = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', dll)
    if (!fs.existsSync(source)) return true
    fs.copyFileSync(source, path.join(target, dll))
    return false
  })
  if (missing.length) {
    throw new Error(`Microsoft Visual C++ runtime files are missing on this PC (${missing.join(', ')}). Install it from https://aka.ms/vs/17/release/vc_redist.x64.exe and run this again.`)
  }
  fs.writeFileSync(versionFile, `${VERSION}\n`)
  console.log(`[road engine] Version ${VERSION} installed in ${target}`)
} catch (err) {
  console.error(`[road engine] ${err instanceof Error ? err.message : err}`)
  process.exitCode = 1
} finally {
  fs.rmSync(tmp, { recursive: true, force: true })
}
