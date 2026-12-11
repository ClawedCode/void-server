#!/usr/bin/env node
/**
 * Renders the PWA icon PNGs in client/public/icons from the two SVG sources there, using the
 * project's Playwright with the local Chrome (or Playwright's Chromium as a fallback).
 *
 *   icon.svg           -> icon-192.png, icon-512.png    (rounded tile, transparent corners)
 *   icon-maskable.svg  -> icon-maskable-512.png, apple-touch-icon.png (180, full bleed)
 *
 * Usage: node scripts/render-pwa-icons.js   (re-run after editing either SVG, commit the PNGs)
 */
const fs = require('fs')
const path = require('path')
const { chromium } = require('playwright')

const DIR = path.join(__dirname, '..', 'client', 'public', 'icons')
const OUTPUTS = [
  { svg: 'icon.svg', png: 'icon-192.png', size: 192 },
  { svg: 'icon.svg', png: 'icon-512.png', size: 512 },
  { svg: 'icon-maskable.svg', png: 'icon-maskable-512.png', size: 512 },
  { svg: 'icon-maskable.svg', png: 'apple-touch-icon.png', size: 180 }
]

const launch = () => chromium.launch({ channel: 'chrome' }).catch(() => chromium.launch())

const main = async () => {
  const browser = await launch()
  for (const { svg, png, size } of OUTPUTS) {
    const markup = fs.readFileSync(path.join(DIR, svg), 'utf8')
      .replace('<svg ', `<svg width="${size}" height="${size}" style="display:block" `)
    const page = await browser.newPage({ viewport: { width: size, height: size } })
    await page.setContent(`<html><body style="margin:0;background:transparent">${markup}</body></html>`)
    await page.screenshot({ path: path.join(DIR, png), omitBackground: true })
    await page.close()
    console.log(`✅ ${png} (${size}x${size})`)
  }
  await browser.close()
}

main().catch(err => {
  console.error(`❌ ${err.message}`)
  process.exit(1)
})
