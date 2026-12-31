/** Builds the page out of its own sources and the modules of the compilers that it shows. */

import { build, type BuildOptions } from 'esbuild'
import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

/** The package itself, which this file is two folders below, also after a build. */
const ROOT = new URL('../../', import.meta.url)
const inPackage = (path: string): string => fileURLToPath(new URL(path, ROOT))
const modules = createRequire(import.meta.url)

/** How modules are read, in the page as well as by the server. */
export const MODULES = {
  bundle: true, logLevel: 'silent',
  // Modules get this very Obyczm, no matter which one they have installed for their types and tests.
  alias: { '@miorin/obyczm': inPackage('src/index.ts') },
  // esbuild does not look at the `tsconfig.json` of an installed package. So it never does, or only that would break.
  tsconfigRaw: '{}', jsx: 'automatic',
} as const satisfies BuildOptions

const COMMON = {
  ...MODULES, format: 'iife', platform: 'browser', target: ['chrome123', 'safari17.5', 'firefox125'],
  // The canvas package can be linked and bring a React of its own for its tests. A page can only have one.
  alias: { ...MODULES.alias, react: dirname(modules.resolve('react/package.json')), 'react-dom': dirname(modules.resolve('react-dom/package.json')) },
} as const satisfies BuildOptions

interface PageOptions {
  readonly minify: boolean
  /** Whether a server comes with the page and runs the compilers that are programs of their own. */
  readonly hasServer: boolean
}

/** Bundles a script that calls `start` of one of our files with the default exports of these modules. */
async function bundle(file: string, paths: readonly string[], minify: boolean, define: Readonly<Record<string, string>> = {}): Promise<string> {
  const contents = [
    `import { start } from ${JSON.stringify(inPackage(file))}`,
    ...paths.map((path, index) => `import module${index} from ${JSON.stringify(path)}`),
    `start([${paths.map((_, index) => `module${index}`).join(', ')}])`,
  ].join('\n')
  const { outputFiles } = await build({
    ...COMMON, minify, write: false, stdin: { contents, resolveDir: inPackage('.') }, define: { 'process.env.NODE_ENV': '"production"', ...define },
  })
  return outputFiles[0]!.text
}

/** The whole application as one page. It carries its worker along, so it can also be opened as a file. */
export async function buildPage(paths: readonly string[], { minify, hasServer }: PageOptions): Promise<string> {
  const [worker, styles] = await Promise.all([bundle('src/app/engine/worker.ts', paths, minify), readFile(inPackage('src/app/styles.css'), 'utf8')])
  const script = await bundle('src/app/main.tsx', paths, minify, { WORKER_SOURCE: JSON.stringify(worker), HAS_SERVER: String(hasServer) })
  // Texts with the end of a script in them were escaped by esbuild. Without a largest scale, Safari zooms the page into
  // the small text of the editor. The canvas has its own zoom. A module can work in Node and still break here, for
  // example if it looks at `process`; then the page says so instead of staying blank.
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1">
<title>Obyczm</title>
<style>
${styles}</style>
</head>
<body>
<div id="root"></div>
<script>addEventListener('error', ({ message }) => { const root = document.getElementById('root'); if (!root.hasChildNodes()) root.textContent = message })</script>
<script>${script}</script>
</body>
</html>
`
}
