#!/usr/bin/env node
/** The command `obyczm`. */

import { writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { isExternal } from '../adapters/index.ts'
import { load } from './load.ts'
import { buildPage } from './page.ts'
import { serve } from './serve.ts'

const USAGE = `Usage: obyczm COMPILER... [options]

COMPILER is a module that describes one compiler or several: a file, a folder, or a package.

  --port NUMBER       serve the page there on this machine, instead of 4783
  --out FILE          write the page into one file, with the compilers that need no server
  --program ID=PATH   use another program for the compiler with this id
  --folder ID=PATH    use another folder for its source files`

/** Reads options of the form ID=PATH. */
const placesOf = (option: string, values: readonly string[] = []): ReadonlyMap<string, string> => new Map(values.map((value) => {
  const [, id, path] = /^([^=]+)=(.+)$/.exec(value) ?? []
  if (!id || !path) throw new Error(`--${option} takes ID=PATH, not "${value}".`)
  return [id, path]
}))

async function run(): Promise<void> {
  const { positionals: names, values } = parseArgs({
    allowPositionals: true,
    options: {
      port: { type: 'string', default: '4783' }, out: { type: 'string' }, help: { type: 'boolean', short: 'h' },
      program: { type: 'string', multiple: true }, folder: { type: 'string', multiple: true },
    },
  })
  if (values.help) return console.log(USAGE)
  if (names.length === 0) throw new Error(USAGE)
  const port = Number(values.port)
  if (!Number.isInteger(port) || port < 1 || port > 65_535) throw new Error(`"${values.port}" is not a port.`)
  const elsewhere = { programs: placesOf('program', values.program), folders: placesOf('folder', values.folder) }
  const again = () => load(names, elsewhere, process.cwd())
  if (values.out === undefined) return serve(port, again)

  const { paths, compilers } = await again()
  if (compilers.every(isExternal)) throw new Error('These compilers are programs of their own, so they need the server.')
  const page = await buildPage(paths, { minify: true, hasServer: false })
  await writeFile(values.out, page)
  console.log(`${resolve(values.out)}  ${(page.length / 1024).toFixed(0)} KB`)
}

await run().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error))
  process.exitCode = 1
})
