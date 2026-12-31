import { memo, useContext, useMemo, useState, type CSSProperties, type Ref } from 'react'
import type { Evaluations } from '../engine/subject.ts'
import { LabelsContext, type Labels } from '../labels.ts'
import { changesSomething, groupSteps, neighborStep, type Step, type StepKey } from '../model/steps.ts'
import { ICONS } from './icons.tsx'

interface TimelineProps {
  readonly ref: Ref<HTMLElement>
  readonly steps: readonly Step[]
  readonly current: StepKey | null
  /** The steps whose outcome is on screen. */
  readonly shown: ReadonlySet<StepKey>
  readonly evaluations: Evaluations
  readonly playing: boolean
  readonly busy: boolean
  readonly onStep: (step: Step) => void
  readonly onPlay: (playing: boolean) => void
}

/** How a pass ends that leaves no program behind. */
const endingOf = ({ run: { result } }: Step, labels: Labels): string | null =>
  (result.kind === 'failed' ? labels.failed : result.kind === 'accepted' ? labels.accepted : null)

/** Bars get as wide as their number allows. The timeline scrolls when even narrow ones do not fit. */
const barWidth = (count: number): number => Math.max(14, Math.min(24, Math.floor(540 / count)))

/** Every pass that ran, in order, with the size of the program after it. */
export const Timeline = memo(function Timeline({ ref, steps, current, shown, evaluations, playing, busy, onStep, onPlay }: TimelineProps) {
  const labels = useContext(LabelsContext)
  const [hovered, setHovered] = useState<StepKey | null>(null)
  const groups = useMemo(() => groupSteps(steps), [steps])
  const last = steps.at(-1)
  const described = steps.find(({ key }) => key === (hovered ?? current)) ?? (last && last.at === null ? last : null)
  const [previous, next] = [neighborStep(steps, current, -1), neighborStep(steps, current, 1)]
  const move = (step: Step | null) => { if (step) onStep(step) }
  return (
    <nav ref={ref} className="timeline island" aria-label={labels.passes} data-busy={busy}>
      <div className="timeline-head">
        <button type="button" className="hud-button hud-icon" aria-label={playing ? labels.pause : labels.play} title={playing ? labels.pause : labels.play} onClick={() => onPlay(!playing)}>
          {playing ? ICONS.pause : ICONS.play}
        </button>
        <button type="button" className="hud-button hud-icon" aria-label={labels.previousChange} title={`${labels.previousChange} (←)`} disabled={!previous || current === null} onClick={() => move(previous)}>{ICONS.left}</button>
        <button type="button" className="hud-button hud-icon" aria-label={labels.nextChange} title={`${labels.nextChange} (→)`} disabled={!next} onClick={() => move(next)}>{ICONS.right}</button>
        <p className="timeline-text">
          {described ? <Description step={described} evaluations={evaluations} />
            : steps.length > 0 && <><span>{labels.passCount(steps.length, steps.filter(changesSomething).length)}</span><small>{labels.pinHint}</small></>}
        </p>
      </div>
      <div className="timeline-groups" style={{ '--bar': `${barWidth(steps.length)}px` } as CSSProperties}>
        {groups.map(({ stage, steps: own, peak }, index) => (
          <div key={index} className="timeline-group">
            <div className="timeline-bars">
              {own.map((step) => (
                <button
                  key={step.key} type="button" className="timeline-step" data-kind={step.run.result.kind} data-shown={shown.has(step.key)}
                  aria-current={step.key === current ? 'step' : undefined} aria-label={step.run.pass.title}
                  style={{ '--size': step.after === null ? 1 : step.after / peak } as CSSProperties}
                  onClick={() => onStep(step)} onPointerEnter={() => setHovered(step.key)} onPointerLeave={() => setHovered(null)}
                >
                  <i />
                </button>
              ))}
            </div>
            <span className="timeline-label">{stage?.language.title ?? endingOf(own[0]!, labels)}</span>
          </div>
        ))}
      </div>
    </nav>
  )
})

function Description({ step, evaluations }: { readonly step: Step; readonly evaluations: Evaluations }) {
  const labels = useContext(LabelsContext)
  const { run, before, after, at } = step
  const { pass, occurrence, result } = run
  const ending = endingOf(step, labels)
  const stepsAt = (version: number) => {
    const artifact = at?.stage.versions[version]?.artifact
    const evaluation = artifact && evaluations.get(artifact.id)
    if (!evaluation) return undefined
    const count = evaluation.steps.toLocaleString('en')
    return evaluation.result.kind === 'exhausted' ? `> ${count}` : count
  }
  const [slow, fast] = at ? [stepsAt(at.version - 1), stepsAt(at.version)] : []
  return (
    <>
      <b>{pass.title}{occurrence > 1 && `, ${labels.occurrence(occurrence)}`}</b>
      {result.kind === 'unchanged' && <span>{labels.noChange}</span>}
      {ending !== null && <span>{ending}</span>}
      {result.kind === 'done' && after !== null && <span>{labels.size} {before === null ? after : `${before} → ${after}`}</span>}
      {result.kind === 'done' && slow !== undefined && fast !== undefined && <span>{labels.steps} {slow} → {fast}</span>}
      <small>{pass.summary}</small>
    </>
  )
}
