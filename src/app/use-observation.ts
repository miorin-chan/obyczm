import { useEffect, useState } from 'react'
import { SOURCE } from '../kit/index.ts'
import { artifactId } from '../trace/index.ts'
import type { Evaluations, Observation, Subject, Task } from './engine/subject.ts'
import { pictureOf, type Picture } from './model/picture.ts'

export interface Watched {
  readonly observation: Observation
  readonly picture: Picture
  /** The last program that went all the way through. */
  readonly good: Picture | null
  readonly busy: boolean
  /** The compiler broke down, as opposed to rejecting the program. */
  readonly crash: string | null
}

/** Before the first answer, there is only the source text. */
function before({ info }: Subject, source: string): Watched {
  const view = { kind: 'text', lines: info.highlight(source), regions: [] } as const
  const observation: Observation = {
    source, problem: null, evaluate: null,
    trace: {
      compiler: info.id, runs: [], parents: {}, provenance: 'recorded',
      artifacts: [{ id: artifactId('source@0'), language: SOURCE, view, size: view.lines.length, facts: {} }],
    },
  }
  return { observation, picture: pictureOf(observation), good: null, busy: true, crash: null }
}

/** Compiles the program again whenever it changes, and keeps the last picture until there is a new one. */
export function useObservation(subject: Subject, { source, path, settings }: Task): Watched {
  const [watched, setWatched] = useState(() => before(subject, source))
  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    const start = () => {
      setWatched((last) => ({ ...last, busy: true }))
      subject.observe({ source, settings, ...(path !== undefined && { path }) }, signal).then((observation) => {
        if (signal.aborted) return
        const picture = pictureOf(observation)
        const { problem } = observation
        const isGood = picture.diagnostics.length === 0 && problem === null
        setWatched(({ good }) => ({ observation, picture, good: isGood ? picture : good, busy: false, crash: problem }))
      }).catch((error: unknown) => {
        // Nothing is known about this program. The last good one stays, but no longer as if it were this one.
        const crash = error instanceof Error ? error.message : String(error)
        if (!signal.aborted) setWatched(({ good }) => ({ ...before(subject, source), good, busy: false, crash }))
      })
    }
    const timer = setTimeout(start, subject.patience)
    return () => { clearTimeout(timer); controller.abort() }
  }, [subject, source, path, settings])
  return watched
}

const NONE: Evaluations = new Map()

/** Runs every version of the program again whenever the program or its input changes. */
export function useEvaluations(observation: Observation, input: string): Evaluations {
  const [evaluations, setEvaluations] = useState(NONE)
  useEffect(() => {
    if (!observation.evaluate) return setEvaluations(NONE)
    const controller = new AbortController()
    observation.evaluate(input, controller.signal).then(
      (found) => { if (!controller.signal.aborted) setEvaluations(found) },
      () => { if (!controller.signal.aborted) setEvaluations(NONE) },
    )
    return () => controller.abort()
  }, [observation, input])
  return evaluations
}
