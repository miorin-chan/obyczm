/** The side of the page's own compilers that runs in a worker, where a slow program cannot stop anyone from typing. */

import { record, type Compiler, type Recording } from '../../kit/index.ts'
import type { ArtifactId, Evaluation, Trace } from '../../trace/index.ts'
import type { SettingValues } from './subject.ts'

export type Request =
  | { readonly kind: 'compile'; readonly ticket: number; readonly compiler: string; readonly source: string; readonly settings: SettingValues }
  /** Runs what was compiled last, if that is still the compilation called `of`. */
  | { readonly kind: 'evaluate'; readonly ticket: number; readonly of: number; readonly input: string }

export type Response =
  | { readonly kind: 'compiled'; readonly ticket: number; readonly trace: Trace }
  | { readonly kind: 'evaluated'; readonly ticket: number; readonly evaluations: readonly (readonly [ArtifactId, Evaluation])[] }
  | { readonly kind: 'crashed'; readonly ticket: number; readonly message: string }

export function createResponder(compilers: readonly Compiler[]): (request: Request) => Response {
  let latest: { readonly ticket: number; readonly recording: Recording } | null = null

  const respond = (request: Request): Response => {
    const { ticket } = request
    switch (request.kind) {
      case 'compile': {
        const compiler = compilers.find(({ id }) => id === request.compiler)
        if (!compiler) throw new Error(`There is no compiler called "${request.compiler}".`)
        const recording = record(compiler, request.source, request.settings)
        latest = { ticket, recording }
        return { kind: 'compiled', ticket, trace: recording.trace }
      }
      case 'evaluate':
        if (latest?.ticket !== request.of) throw new Error('This program is no longer the latest one.')
        return { kind: 'evaluated', ticket, evaluations: [...latest.recording.evaluate(request.input)] }
    }
  }

  return (request) => {
    try {
      return respond(request)
    } catch (error) {
      return { kind: 'crashed', ticket: request.ticket, message: error instanceof Error ? error.message : String(error) }
    }
  }
}
