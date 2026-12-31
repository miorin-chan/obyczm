/** Everything about a trace that the interface looks up again and again. */

import { agrees, createdNodes, familyOf, stagesOf, type Diagnostic, type Evaluation, type Family, type NodeId, type Stage, type TextView, type Trace } from '../../trace/index.ts'
import type { Evaluations, Observation } from '../engine/subject.ts'
import { graphBody, graphColumns, ownSpans, textBody, textColumns, trackLines, type Body, type Span, type TrackedText } from './body.ts'
import { CARD, cardShape, placeNotes, placeProblem, type CardShape, type Note, type Problem } from './layout.ts'
import { shownStep, stepsOf, type Step, type StepKey } from './steps.ts'

export interface Picture {
  readonly source: string
  readonly trace: Trace
  readonly stages: readonly Stage[]
  readonly steps: readonly Step[]
  readonly family: Family
  /** What went wrong, if the compiler rejected the program. */
  readonly diagnostics: readonly Diagnostic[]
  /** All versions of a stage that is text. */
  readonly texts: ReadonlyMap<string, readonly TrackedText[]>
}

export function pictureOf({ source, trace }: Observation): Picture {
  const stages = stagesOf(trace)
  const { result } = trace.runs.at(-1) ?? {}
  return {
    source, trace, stages,
    steps: stepsOf(trace, stages),
    family: familyOf(trace),
    diagnostics: result?.kind === 'failed' ? result.diagnostics : [],
    texts: new Map(stages.map(({ id, versions }) => [id, trackLines(versions.flatMap(({ artifact: { view } }) => (view.kind === 'text' ? [view] : [])))])),
  }
}

/** One stage on the canvas, in the version that is chosen for it. */
export interface Card {
  readonly id: string
  readonly stage: Stage
  readonly version: number
  /** The step whose outcome this is; `null` for the source text. */
  readonly step: Step | null
  /** Made from an earlier text, because the current one does not get this far. */
  readonly stale: boolean
  readonly collapsed: boolean
  readonly body: Body
  /** What the step wrote, without the code it kept in between. */
  readonly created: readonly Span[]
  readonly notes: readonly Note[]
  /** Why the compiler rejected this text. Only the source text has any. */
  readonly problems: readonly Problem[]
  readonly shape: CardShape
  readonly outcome: Outcome | null
}

/** What came out of running a version, and the stage it disagrees with, if there is one. */
export interface Outcome {
  readonly evaluation: Evaluation
  readonly differsFrom: string | null
}

export interface CardOptions {
  readonly chosen: Readonly<Record<string, StepKey>>
  readonly collapsed: ReadonlySet<string>
  readonly showChanges: boolean
  readonly columnWidth: number
  readonly evaluations: Evaluations
  /** What the editor shows. It runs ahead of the trace while the program is compiled. */
  readonly draft: TextView
  /** Whether programs of this compiler read anything. */
  readonly asksInput: boolean
}

const MINIMUM_COLUMNS = 40

export function cardsOf(now: Picture, good: Picture | null, options: CardOptions): readonly Card[] {
  const current = now.stages.map((stage) => cardOf(now, stage, false, options))
  const known = new Set(now.stages.map(({ id }) => id))
  const rest = good?.stages.filter(({ id }) => !known.has(id)) ?? []
  return [...current, ...rest.map((stage) => cardOf(good!, stage, true, options))]
}

function cardOf(picture: Picture, stage: Stage, stale: boolean, options: CardOptions): Card {
  const { chosen, columnWidth, evaluations, showChanges, draft } = options
  const { id, versions } = stage
  const step = shownStep(picture.steps, stage, chosen[id])
  const version = step?.at?.version ?? 0
  const { artifact } = versions[version]!
  const isSource = step === null
  const texts = isSource ? trackLines([draft]) : picture.texts.get(id)!
  const { view } = artifact
  const changes = showChanges && step?.run.result.kind === 'done'
  const body = view.kind === 'graph' ? graphBody(view) : textBody(texts[version]!, changes)
  const before = texts[version]?.before
  const created: ReadonlySet<NodeId> = changes && before && view.kind === 'text' ? createdNodes(before.view, view) : new Set()
  const notes = placeNotes(step?.run ?? null, body)
  const collapsed = options.collapsed.has(id)
  const evaluation = stale ? undefined : evaluations.get(artifact.id)
  const columns = Math.max(MINIMUM_COLUMNS - (body.kind === 'graph' ? 8 : 0), ...(isSource ? [textColumns(draft)]
    : versions.map(({ artifact: { view: each } }) => (each.kind === 'graph' ? graphColumns(each) : textColumns(each)))))
  const problems = isSource ? picture.diagnostics.map((diagnostic) => placeProblem(diagnostic, columns)) : []
  const foot = problems.reduce((sum, { height }) => sum + height, 0) + ((isSource ? options.asksInput : evaluation) ? CARD.foot : 0)
  return {
    id, stage, version, step, stale, collapsed, body, notes, problems,
    created: ownSpans(body, created),
    shape: cardShape(id, collapsed, columnWidth, {
      kind: body.kind, rows: body.rows.length, notes, columns, foot,
      noteSpace: picture.steps.some(({ at, run }) => at?.stage === stage && run.remarks.length > 0),
    }),
    outcome: evaluation ? { evaluation, differsFrom: disagreement(picture, evaluations, evaluation) } : null,
  }
}

/** The first stage that can run says what is right. */
function disagreement({ stages }: Picture, evaluations: Evaluations, evaluation: Evaluation): string | null {
  for (const { language, versions } of stages) {
    for (const { artifact } of versions) {
      const reference = evaluations.get(artifact.id)
      if (reference) return agrees(reference, evaluation) ? null : language.title
    }
  }
  return null
}
