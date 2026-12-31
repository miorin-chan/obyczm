/** A compiler that can be watched, wherever it runs. */

import type { Order } from '../../adapters/index.ts'
import type { CompilerInfo } from '../../kit/index.ts'
import type { ArtifactId, Evaluation, Trace } from '../../trace/index.ts'

export type SettingValues = Order['settings']
/** A program, and how to compile it. */
export type Task = Omit<Order, 'compiler'>
export type Evaluations = ReadonlyMap<ArtifactId, Evaluation>

export interface Observation {
  readonly source: string
  readonly trace: Trace
  /** Why the compiler broke down after what the trace shows, or `null` if it did not. */
  readonly problem: string | null
  /** Runs every version of the program. Compilers that only print their work cannot do that. */
  readonly evaluate: ((input: string, signal: AbortSignal) => Promise<Evaluations>) | null
}

/** Source files on this machine. */
export interface Files {
  readonly list: (signal: AbortSignal) => Promise<readonly string[]>
  readonly read: (path: string, signal: AbortSignal) => Promise<string>
}

export interface Subject {
  readonly info: CompilerInfo
  /** `page` compilers run right here, and `machine` ones are programs that the local server starts. */
  readonly place: 'page' | 'machine'
  /** How long typing has to pause before it is worth compiling, in milliseconds. */
  readonly patience: number
  /** `null` if this compiler only takes the text on the page. */
  readonly files: Files | null
  readonly observe: (task: Task, signal: AbortSignal) => Promise<Observation>
}
