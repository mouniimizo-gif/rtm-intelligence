import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const styles = path.resolve(import.meta.dirname, '../../src/renderer/src/styles')

describe('Bundled fonts', () => {
  const css = fs.readFileSync(path.join(styles, 'fonts.css'), 'utf8')
  const urls = [...css.matchAll(/url\('([^']+)'\)/g)].map((m) => m[1])

  it('loads every font from the app itself, never from the internet', () => {
    expect(urls.length).toBeGreaterThan(0)
    for (const url of urls) {
      expect(url).toMatch(/^\.\.\/assets\/fonts\//)
      expect(fs.readFileSync(path.join(styles, url)).subarray(0, 4).toString('latin1')).toBe('wOF2')
    }
  })

  it('covers Arabic letters and ships the font licences', () => {
    expect(css).toMatch(/IBM Plex Sans Arabic/)
    expect(css).toMatch(/U\+600-604/)
    const files = fs.readdirSync(path.join(styles, '../assets/fonts'))
    expect(files.filter((f) => f.startsWith('LICENSE-'))).toHaveLength(3)
  })
})
