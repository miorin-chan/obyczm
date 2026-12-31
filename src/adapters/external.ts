/** Compilers that are programs of their own. What they write about their steps is read into a trace. */

import { acceptSettings, type CompilerInfo, type Controls, type Settings } from '../kit/index.ts'
import type { ArtifactId, Evaluation, Trace } from '../trace/model.ts'

/** What a page asks the local server to compile. */
export interface Order {
  readonly compiler: string
  readonly source: string
  /** The file that the text belongs to, from the folder of the compiler. Without one, the text is a program of its own. */
  readonly path?: string
  readonly settings: Readonly<Record<string, unknown>>
}

/** What a process left behind. */
export interface Output {
  /** Whether it ended by itself, or what kept it from doing so. Then the output stops somewhere in the middle. */
  readonly end: { readonly kind: 'exit'; readonly code: number } | { readonly kind: 'stopped'; readonly reason: string }
  readonly stdout: string
  readonly stderr: string
}

/** What a page learns from the output of a compiler. */
export interface Reading {
  readonly trace: Trace
  /** What the versions of the program do, if the compiler runs them. */
  readonly evaluations?: ReadonlyMap<ArtifactId, Evaluation>
  /**
   * Why the trace ends too early, although the compiler had nothing against the program, or `null` if it does not.
   * Without this field, the page finds out from how the compiler ended, and quotes what it wrote about a failure.
   */
  readonly problem?: string | null
}

/** Source files that a page can open. */
export interface SourceFiles {
  /** Where they are, and where the compiler runs so that they can import each other. */
  readonly folder: string
  /** How their names end. */
  readonly endings: readonly [string, ...string[]]
}

/** How the source text arrives: as a file in a new folder, or on standard input. The text is called `name` until a page opens a file. */
export type Intake =
  | { readonly kind: 'file'; readonly name: string }
  /** Without files to open, the compiler runs in a new folder as well. */
  | { readonly kind: 'stdin'; readonly name: string; readonly files?: SourceFiles }

/**
 * A compiler that is a program. The paths of the program and of its source files start from the module that exports it.
 * That module also runs in the page, so nothing in it can depend on Node.
 */
export interface ExternalCompiler<C extends Controls = Controls> extends Omit<CompilerInfo<C>, 'input'> {
  /** The path of the program, or the name of a command. */
  readonly program: string
  readonly takes: Intake
  /** Changes the text that the compiler gets. Lines and columns have to stay the same. */
  readonly prepare?: (source: string) => string
  /** How to call the compiler on that file so that it writes about every step, and starts nothing that it made. */
  readonly command: (file: string, settings: Settings<C>) => readonly string[]
  readonly read: (source: string, output: Output) => Reading
}

export const defineExternal = <C extends Controls>(compiler: ExternalCompiler<C>): ExternalCompiler<C> => compiler

/** Forgets which controls a compiler has, so that different ones fit in a list. Settings are checked on the way in. */
export const anyExternal = <C extends Controls>(compiler: ExternalCompiler<C>): ExternalCompiler => ({
  ...compiler,
  command: (file, settings) => compiler.command(file, acceptSettings(compiler.controls, settings)),
})
