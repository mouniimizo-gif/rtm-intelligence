// Friendly environment check, run before dev/build/test commands.
// (npm install scripts are disabled in .npmrc, so this runs from the npm scripts instead.)
import fs from 'node:fs'
import path from 'node:path'

const root = path.resolve(import.meta.dirname, '..')
const [major, minor] = process.versions.node.split('.').map(Number)
const problems = []

if (major < 22 || (major === 22 && minor < 12)) {
  problems.push(
    `Node.js ${process.versions.node} is too old. Install Node.js 22.12 or newer (an LTS version is recommended) from https://nodejs.org`
  )
}

const sqlitePrebuild = path.join(root, 'node_modules', 'better-sqlite3', 'prebuilds', `${process.platform}-${process.arch}.node`)
if (!fs.existsSync(path.join(root, 'node_modules'))) {
  problems.push('Dependencies are not installed. Run:  npm install')
} else if (!fs.existsSync(sqlitePrebuild)) {
  problems.push(
    `The SQLite module has no ready-made binary for ${process.platform}-${process.arch}. ` +
      'Delete the node_modules folder and run npm install again.'
  )
}

if (problems.length) {
  console.error('\n[RTM Intelligence] Environment check failed:\n')
  for (const p of problems) console.error(`  - ${p}`)
  console.error('')
  process.exit(1)
}

if (major % 2 === 1) {
  console.warn(`[RTM Intelligence] Note: Node.js ${process.versions.node} is not an LTS release. LTS versions (22, 24, 26) are recommended.`)
}
