/** Loads the modules of compilers, and finds out where on this machine the compilers are that they describe. */

import { build, type BuildFailure, type Message } from 'esbuild'
import { existsSync } from 'node:fs'
import { createRequire } from 'node:module'
import { homedir } from 'node:os'
import { dirname, resolve } from 'node:path'
import { compileFunction } from 'node:vm'
import { compilersOf, isExternal, type AnyCompiler, type ExternalCompiler } from '../adapters/index.ts'
import type { Installation } from '../bridge/bridge.ts'
import { MODULES } from './page.ts'

export interface Loaded {
  /** The files of the modules, for a page that shows their compilers. */
  readonly paths: readonly string[]
  readonly compilers: readonly AnyCompiler[]
  /** The compilers that are programs of their own, by their ids. */
  readonly installations: ReadonlyMap<string, Installation>
}

/** Places that differ from what a module says, by the ids of the compilers. Relative ones start from the current folder. */
export interface Elsewhere {
  readonly programs: ReadonlyMap<string, string>
  readonly folders: ReadonlyMap<string, string>
}

const pathFrom = (base: string, path: string): string => resolve(base, path.replace(/^~(?=\/|$)/, homedir()))
/** Without a slash, it is the name of a command. */
const programFrom = (base: string, program: string): string => (program.includes('/') ? pathFrom(base, program) : program)

/** The script that imports a module. Nobody has written it, so no message should send people there. */
const ENTRY = 'entry'

const describe = ({ text, location }: Message): string =>
  (location && location.file !== ENTRY ? `${location.file}:${location.line}:${location.column + 1}: ${text}` : text)

/** Bundles a module into one script and runs it, because Node cannot run TypeScript from everywhere. */
async function read(name: string, cwd: string): Promise<{ readonly path: string; readonly exported: unknown }> {
  const path = pathFrom(cwd, name)
  const { outputFiles, metafile, warnings } = await build({
    ...MODULES, write: false, metafile: true, platform: 'node', format: 'cjs', absWorkingDir: cwd,
    stdin: { contents: `export { default } from ${JSON.stringify(existsSync(path) ? path : name)}`, resolveDir: cwd, sourcefile: ENTRY },
  }).catch((error: Error & Partial<BuildFailure>) => { throw new Error(error.errors?.map(describe).join('\n') ?? error.message) })
  const module: { exports: { readonly default?: unknown } } = { exports: {} }
  try {
    compileFunction(outputFiles[0]!.text, ['module', 'exports', 'require'])(module, module.exports, createRequire(import.meta.url))
  } catch (error) {
    // What esbuild wondered about is often the reason.
    throw new Error([error instanceof Error ? error.message : String(error), ...warnings.map(describe)].join('\n'))
  }
  return { path: resolve(cwd, metafile.inputs[ENTRY]!.imports[0]!.path), exported: module.exports.default }
}

function install(compiler: ExternalCompiler, base: string, { programs, folders }: Elsewhere, cwd: string): Installation {
  const { id, takes } = compiler
  const [program, folder] = [programs.get(id), folders.get(id)]
  const files = takes.kind === 'stdin' ? takes.files ?? null : null
  if (folder !== undefined && !files) throw new Error(`The compiler "${id}" opens no source files, so it has no use for a folder.`)
  return {
    compiler,
    program: program === undefined ? programFrom(base, compiler.program) : programFrom(cwd, program),
    files: files && { ...files, folder: folder === undefined ? pathFrom(base, files.folder) : pathFrom(cwd, folder) },
  }
}

/** Loads modules by their names: files, folders, or packages. */
export async function load(names: readonly string[], elsewhere: Elsewhere, cwd: string): Promise<Loaded> {
  const modules = await Promise.all(names.map(async (name) => {
    try {
      const { path, exported } = await read(name, cwd)
      return { path, compilers: compilersOf(exported) }
    } catch (error) {
      throw new Error(`${name}: ${(error as Error).message}`)
    }
  }))
  const compilers = modules.flatMap((module) => module.compilers)
  const ids = compilers.map(({ id }) => id)
  const twice = ids.find((id, index) => ids.indexOf(id) !== index)
  if (twice !== undefined) throw new Error(`Two compilers have the id "${twice}".`)
  const installations = new Map(modules.flatMap(({ path, compilers: own }) => own.flatMap((compiler) =>
    (isExternal(compiler) ? [[compiler.id, install(compiler, dirname(path), elsewhere, cwd)] as const] : []))))
  for (const id of [...elsewhere.programs.keys(), ...elsewhere.folders.keys()]) {
    if (!installations.has(id)) throw new Error(`No compiler with the id "${id}" is a program of its own.`)
  }
  return { paths: modules.map(({ path }) => path), compilers, installations }
}
