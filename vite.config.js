import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { BOOKS_LIBRARY } from './src/data/booksLibrary.js'

const SITE = 'https://www.crescamus.app'
const escapeHtml = (t) => t.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;')

// Chat apps read a link's preview from the page's own HTML without running
// the app, so each book gets a copy of index.html at /book/<id> carrying its
// title and description. vercel.json sends chapter links to the same page.
function bookPreviewPages() {
  let outDir
  return {
    name: 'book-preview-pages',
    apply: 'build',
    configResolved(config) { outDir = config.build.outDir },
    closeBundle() {
      const page = readFileSync(`${outDir}/index.html`, 'utf8')
      for (const book of BOOKS_LIBRARY) {
        const url = `${SITE}/book/${book.id}`
        const title = escapeHtml(`${book.title} by ${book.author} | Crescamus`)
        const description = escapeHtml(book.description)
        const swap = (html, pattern, value) => {
          if (!pattern.test(html)) throw new Error(`index.html no longer has ${pattern}`)
          return html.replace(pattern, (m, before, after) => before + value + after)
        }
        let html = swap(page, /(<title>)[^<]*(<\/title>)/, title)
        html = swap(html, /(<link rel="canonical" href=")[^"]*(")/, url)
        html = swap(html, /(property="og:url" content=")[^"]*(")/, url)
        for (const key of ['property="og:title"', 'name="twitter:title"']) html = swap(html, new RegExp(`(${key} content=")[^"]*(")`), title)
        for (const key of ['name="description"', 'property="og:description"', 'name="twitter:description"']) html = swap(html, new RegExp(`(${key} content=")[^"]*(")`), description)
        html = html.replace('</title>', `</title>\n    <meta property="og:image" content="${SITE}/icons/icon-512.png" />`)
        mkdirSync(`${outDir}/book/${book.id}`, { recursive: true })
        writeFileSync(`${outDir}/book/${book.id}/index.html`, html)
      }
    },
  }
}

// https://vite.dev/config/
export default defineConfig({
  plugins: [react(), bookPreviewPages()],
  // livekit-client is only imported by the lazily-loaded call screen, so
  // without this the dev server discovers it mid-session, re-bundles its
  // dependencies, and the page ends up with two copies of React.
  optimizeDeps: { include: ['livekit-client'] },
})
