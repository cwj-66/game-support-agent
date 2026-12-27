import { defineConfig, loadEnv } from 'vite'
import react from '@vitejs/plugin-react'
import { readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { gzipSync } from 'node:zlib'
import { createHash } from 'node:crypto'

const bootSource = readFileSync(new URL('./src/bootstrap.js', import.meta.url))
const bootAsset = `assets/bootstrap-${createHash('sha256').update(bootSource).digest('hex').slice(0, 10)}.js`

function reviewerHeaders(mode) {
  const { REVIEWER_API_KEY } = loadEnv(mode, new URL('..', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'), 'REVIEWER_API_KEY')
  return REVIEWER_API_KEY ? { 'X-Reviewer-Token': REVIEWER_API_KEY } : {}
}

let partitions
const normalized = id => id.replaceAll('\\', '/').split('?')[0]
function findPartitions(id, context) {
  if (partitions) return partitions
  const parents = [id], seen = new Set()
  let entry
  while (parents.length) {
    const current = parents.pop()
    if (seen.has(current)) continue
    seen.add(current)
    if (normalized(current).endsWith('/src/main.jsx')) { entry = current; break }
    const info = context.getModuleInfo(current)
    if (info) parents.push(...info.importers, ...info.dynamicImporters)
  }
  if (!entry) return null
  const collect = (roots, includeDynamic = false) => {
    const result = new Set(), pending = [...roots]
    while (pending.length) {
      const current = pending.pop()
      if (result.has(current)) continue
      result.add(current)
      const info = context.getModuleInfo(current)
      if (info) pending.push(...info.importedIds, ...(includeDynamic ? info.dynamicallyImportedIds : []))
    }
    return result
  }
  const all = collect([entry], true)
  const conversationRoots = [...all].filter(module => ['/src/pages/ChatPage.jsx', '/src/UIProvider.jsx'].some(suffix => normalized(module).endsWith(suffix)))
  partitions = { shell: collect([entry]), conversation: collect(conversationRoots) }
  return partitions
}

export default defineConfig(({ command, mode }) => ({
  plugins: [react(), {
    name: 'early-read-only-bootstrap',
    apply: 'build',
    transformIndexHtml() {
      return [{ tag: 'script', attrs: { src: '/' + bootAsset, async: true }, injectTo: 'head-prepend' }]
    },
    generateBundle() {
      this.emitFile({ type: 'asset', fileName: bootAsset, source: bootSource })
    },
  }, {
    name: 'precompress-assets',
    apply: 'build',
    buildStart() { partitions = undefined },
    closeBundle() {
      const directory = new URL('./dist/assets/', import.meta.url)
      for (const name of readdirSync(directory)) {
        if (!/\.(js|css)$/.test(name)) continue
        const file = new URL(name, directory)
        writeFileSync(new URL(name + '.gz', directory), gzipSync(readFileSync(file), { level: 9 }))
      }
    },
  }],
  build: {
    rolldownOptions: {
      output: {
        codeSplitting: {
          includeDependenciesRecursively: false,
          groups: [{
            name(id, context) {
              const groups = findPartitions(id, context)
              if (groups?.shell.has(id)) return 'shell'
              if (groups?.conversation.has(id)) return 'conversation'
              return null
            },
          }],
        },
      },
    },
  },
  server: {
    port: 5173,
    proxy: {
      '/api': {
        target: 'http://localhost:8002',
        changeOrigin: true,
        // 本地没有访问密码，由开发代理带上审核 token，/admin 才能通过后端鉴权；不进构建产物。
        headers: command === 'serve' ? reviewerHeaders(mode) : {},
      },
    },
  },
}))
