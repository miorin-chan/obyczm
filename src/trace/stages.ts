import type { Artifact, ArtifactId, LanguageInfo, PassRun, Trace } from './model.ts'

/** One form of the program: the pass that made it, or `null` for the source text. */
export interface Version {
  readonly artifact: Artifact
  readonly run: PassRun | null
}

/**
 * A language the program passed through, with every version it had there. An optimizer keeps to one stage and adds
 * versions; a lowering starts the next stage.
 */
export interface Stage {
  /** Stays the same when the program is compiled again, so that a card keeps its place and its selection. */
  readonly id: string
  readonly language: LanguageInfo
  readonly versions: readonly [Version, ...Version[]]
  /** Stages that the first version was made from. */
  readonly from: readonly string[]
  /** `side` stages describe a program instead of being one. */
  readonly lane: 'main' | 'side'
}

export function stagesOf(trace: Trace): readonly Stage[] {
  const byId = new Map(trace.artifacts.map((artifact) => [artifact.id, artifact]))
  const madeBy = new Map(trace.runs.flatMap((run): [ArtifactId, PassRun][] =>
    run.result.kind === 'done' ? [[run.result.output, run]] : []))
  const stages: (Omit<Stage, 'versions'> & { readonly versions: [Version, ...Version[]] })[] = []
  const home = new Map<ArtifactId, (typeof stages)[number]>()
  const seen = new Map<string, number>()

  for (const artifact of trace.artifacts) {
    const run = madeBy.get(artifact.id) ?? null
    const inputs = (run?.inputs ?? []).map((id) => byId.get(id)!)
    const previous = inputs.find((input) => {
      const stage = home.get(input.id)!
      return input.language.id === artifact.language.id && stage.versions.at(-1)!.artifact === input
    })
    if (previous) {
      const stage = home.get(previous.id)!
      stage.versions.push({ artifact, run })
      home.set(artifact.id, stage)
      continue
    }
    const nth = seen.get(artifact.language.id) ?? 0
    seen.set(artifact.language.id, nth + 1)
    const stage: (typeof stages)[number] = {
      id: nth === 0 ? artifact.language.id : `${artifact.language.id}/${nth + 1}`,
      language: artifact.language,
      versions: [{ artifact, run }],
      from: [...new Set(inputs.map((input) => home.get(input.id)!.id))],
      lane: run?.pass.role === 'analyze' ? 'side' : 'main',
    }
    stages.push(stage)
    home.set(artifact.id, stage)
  }
  return stages
}
