/** The compilation as a sequence of steps that one can walk through. */

import type { ArtifactId, PassRun, Stage, Trace } from '../../trace/index.ts'

/** Names a pass run so that it is found again after the program was compiled anew. */
export type StepKey = string

export interface Step {
  readonly key: StepKey
  readonly run: PassRun
  /** Where the outcome is shown, if there is one. */
  readonly at: { readonly stage: Stage; readonly version: number } | null
  /** Program size before the pass, in the same stage; `null` when the pass started the stage. */
  readonly before: number | null
  readonly after: number | null
}

export function stepsOf(trace: Trace, stages: readonly Stage[]): readonly Step[] {
  const places = new Map(stages.flatMap((stage) =>
    stage.versions.map(({ artifact }, version): [ArtifactId, { stage: Stage; version: number }] => [artifact.id, { stage, version }])))
  return trace.runs.map((run) => {
    const key = `${run.pass.id}:${run.occurrence}`
    if (run.result.kind === 'failed' || run.result.kind === 'accepted') return { key, run, at: null, before: null, after: null }
    const at = places.get(run.result.output)!
    const size = (version: number) => at.stage.versions[version]?.artifact.size ?? null
    const after = size(at.version)
    return { key, run, at, after, before: run.result.kind === 'unchanged' ? after : size(at.version - 1) }
  })
}

/** Neighboring steps in one stage. Sizes compare within a group only, because every language counts in its own unit. */
export interface StepGroup {
  readonly stage: Stage | null
  readonly steps: readonly Step[]
  /** The largest size that any version of the stage has. */
  readonly peak: number
}

export function groupSteps(steps: readonly Step[]): readonly StepGroup[] {
  const groups: { stage: Stage | null; steps: Step[]; peak: number }[] = []
  for (const step of steps) {
    const stage = step.at?.stage ?? null
    const last = groups.at(-1)
    if (last && last.stage === stage) last.steps.push(step)
    else groups.push({ stage, steps: [step], peak: Math.max(1, ...(stage?.versions ?? []).map(({ artifact }) => artifact.size)) })
  }
  return groups
}

export const changesSomething = ({ run }: Step): boolean => run.result.kind !== 'unchanged'

/** The next step in a direction that is worth stopping at, or `null` at the end. */
export function neighborStep(steps: readonly Step[], current: StepKey | null, direction: 1 | -1): Step | null {
  const index = steps.findIndex(({ key }) => key === current)
  const start = index >= 0 ? index + direction : direction === 1 ? 0 : steps.length - 1
  for (let next = start; next >= 0 && next < steps.length; next += direction) {
    if (changesSomething(steps[next]!)) return steps[next]!
  }
  return null
}

/** The step whose outcome a stage shows: the chosen one if it still exists, or else the last. */
export function shownStep(steps: readonly Step[], stage: Stage, chosen: StepKey | undefined): Step | null {
  const own = steps.filter(({ at }) => at?.stage === stage)
  return own.find(({ key }) => key === chosen) ?? own.findLast(changesSomething) ?? null
}

/** The step that made a version. */
export const makerOf = (steps: readonly Step[], stage: Stage, version: number): Step | null =>
  steps.find((step) => step.at?.stage === stage && step.at.version === version && changesSomething(step)) ?? null
