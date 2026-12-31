/** Short ways to compile in tests and to look at the result. */

import assert from 'node:assert/strict'
import { acceptSettings, record, type Compiler, type Controls, type Recording } from '../../src/kit/index.ts'
import {
  agrees, stagesOf, type ArtifactId, type Diagnostic, type Evaluation, type Remark, type View,
} from '../../src/trace/index.ts'

export const textOf = (view: View): string =>
  (view.kind === 'text' ? view.lines.map((tokens) => tokens.map((token) => token.text).join('')).join('\n') : JSON.stringify(view))

export interface Compiled extends Recording {
  /** The text of the last version in a stage. */
  readonly text: (stage: string) => string
  /** What the last version in a stage does. */
  readonly run: (stage: string, input?: string) => Evaluation
  readonly diagnostics: readonly Diagnostic[]
  readonly remarks: (pass: string) => readonly Remark[]
}

export function compile<C extends Controls>(
  compiler: Compiler<C>, source: string, settings: Readonly<Record<string, unknown>> = {},
): Compiled {
  const recording = record(compiler, source, acceptSettings(compiler.controls, settings))
  const { trace } = recording
  const last = (stage: string) => stagesOf(trace).find(({ id }) => id === stage)!.versions.at(-1)!.artifact
  return {
    ...recording,
    text: (stage) => textOf(last(stage).view),
    run: (stage, input = '') => recording.evaluate(input).get(last(stage).id)!,
    diagnostics: trace.runs.flatMap(({ result }) => (result.kind === 'failed' ? result.diagnostics : [])),
    remarks: (pass) => trace.runs.filter((run) => run.pass.id === pass).flatMap((run) => run.remarks),
  }
}

/** The same compiler, with a look at everything its passes produce. */
export const watched = <C extends Controls>(compiler: Compiler<C>, look: (pass: string, output: object) => void): Compiler<C> => ({
  ...compiler,
  compile: (recorder, source, settings) => compiler.compile({
    run: (pass, ...inputs) => {
      const output = recorder.run(pass, ...inputs)
      look(pass.id, output)
      return output
    },
  }, source, settings),
})

/** No stage needs this many times the steps of the first one. */
const SLOWDOWN = 50

/** Runs every version of a program, and expects all of them to do what the first one does. */
export function agreement({ evaluate, diagnostics }: Compiled, input: string, fuel = 200_000): Evaluation {
  assert.deepEqual(diagnostics, [])
  const [[, first], ...rest] = [...evaluate(input, fuel)] as [[ArtifactId, Evaluation], ...[ArtifactId, Evaluation][]]
  const ends = first.result.kind !== 'exhausted' && first.steps * SLOWDOWN < fuel
  for (const [id, evaluation] of [[null, first] as const, ...rest]) {
    const { result } = evaluation
    assert.ok(!(result.kind === 'error' && result.text.startsWith('Stuck')), `${id}: ${JSON.stringify(result)}`)
    assert.ok(!(ends && result.kind === 'exhausted'), `${id} does not end`)
    assert.ok(agrees(first, evaluation), `${id}: ${JSON.stringify(first)} became ${JSON.stringify(evaluation)}`)
  }
  return first
}
