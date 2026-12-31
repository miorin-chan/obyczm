/** Finds the compilers in the modules that people write for them. */

import { anyCompiler, type Compiler } from '../kit/index.ts'
import { anyExternal, type ExternalCompiler } from './external.ts'

export type AnyCompiler = Compiler | ExternalCompiler

export const isExternal = (compiler: AnyCompiler): compiler is ExternalCompiler => 'read' in compiler

/** Whether this comes from `defineCompiler` or `defineExternal`. TypeScript checks the rest where it is written. */
const isCompiler = (value: unknown): value is AnyCompiler =>
  typeof value === 'object' && value !== null && 'id' in value && ('compile' in value || 'read' in value)

/** Takes what a module has as its default export: a compiler, or a list of compilers. */
export function compilersOf(exported: unknown): readonly AnyCompiler[] {
  const found: readonly unknown[] = Array.isArray(exported) ? exported : [exported]
  if (found.length === 0 || !found.every(isCompiler)) {
    throw new Error('Its default export has to be what defineCompiler or defineExternal returns, or a list of that.')
  }
  const bare = found.find(({ examples }) => !Array.isArray(examples) || examples.length === 0)
  if (bare) throw new Error(`The compiler "${bare.id}" needs an example to start with.`)
  return found.map((compiler) => (isExternal(compiler) ? anyExternal(compiler) : anyCompiler(compiler)))
}
