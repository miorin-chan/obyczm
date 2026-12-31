/** What every interpreter needs: a step budget, a place to print, and a way to stop with an error. */

import type { Evaluation, EvalResult } from '../trace/model.ts'

export interface Machine {
  /** Counts one step. The run ends as `exhausted` when the budget is gone. */
  readonly step: () => void
  /** Counts memory in cells, against a budget of its own. */
  readonly allocate: (cells: number) => void
  /** Ends the run because a resource ran out. */
  readonly exhaust: (resource: 'steps' | 'memory') => never
  readonly print: (line: string) => void
  /** Ends the run with an error of the running program. */
  readonly fail: (message: string) => never
}

/** How many cells a run can allocate in total. */
export const MEMORY_BUDGET = 1 << 20

class Stopped extends Error {
  readonly result: EvalResult
  constructor(result: EvalResult) {
    super(result.kind)
    this.result = result
  }
}

/**
 * Runs a program to the text of its value. An interpreter that throws was given a program that a pass broke, so the
 * run ends with that as its error instead of taking the caller down.
 */
export function execute(fuel: number, run: (machine: Machine) => string): Evaluation {
  let printed = ''
  let steps = 0
  let cells = 0
  const exhaust = (resource: 'steps' | 'memory'): never => { throw new Stopped({ kind: 'exhausted', resource }) }
  const machine: Machine = {
    exhaust,
    step: () => { if (++steps > fuel) exhaust('steps') },
    allocate: (count) => {
      cells += count
      if (cells > MEMORY_BUDGET) exhaust('memory')
    },
    print: (line) => { printed += `${line}\n` },
    fail: (text) => { throw new Stopped({ kind: 'error', text }) },
  }
  const finish = (result: EvalResult): Evaluation => ({
    result, printed, steps: Math.min(steps, fuel), cells: Math.min(cells, MEMORY_BUDGET),
  })
  try {
    return finish({ kind: 'value', text: run(machine) })
  } catch (error) {
    if (error instanceof Stopped) return finish(error.result)
    return finish({ kind: 'error', text: `Stuck: ${error instanceof Error ? error.message : String(error)}` })
  }
}
