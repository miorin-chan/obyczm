import type { PassContext } from '@miorin/obyczm'
import type { Ssa } from '../ssa.ts'
import { propagateCopies } from './copies.ts'
import { removeDeadCode } from './dead.ts'
import { foldConstants } from './fold.ts'
import { inlineCalls } from './inline.ts'
import { simplifyJumps } from './jumps.ts'
import { removeChecks } from './kinds.ts'
import { reuseResults } from './reuse.ts'

interface Optimization {
  readonly title: string
  readonly summary: string
  readonly run: (context: PassContext, program: Ssa) => Ssa
}

/** Every optimization keeps the meaning of the program, so a plan may run them in any order and any number of times. */
export const OPTIMIZATIONS = {
  inline: {
    title: 'Inlining', run: inlineCalls,
    summary: 'Puts the body of a function in place of a call to it.',
  },
  fold: {
    title: 'Constant folding', run: foldConstants,
    summary: 'Computes what is known at compile time and applies algebraic laws.',
  },
  copies: {
    title: 'Copy propagation', run: propagateCopies,
    summary: 'Uses the original instead of its copy.',
  },
  checks: {
    title: 'Check removal', run: removeChecks,
    summary: 'Drops checks that the kinds of values already guarantee.',
  },
  reuse: {
    title: 'Common subexpressions', run: reuseResults,
    summary: 'Reuses results that every path has computed before.',
  },
  jumps: {
    title: 'Jump simplification', run: simplifyJumps,
    summary: 'Joins blocks that always run one after the other.',
  },
  dead: {
    title: 'Dead code elimination', run: removeDeadCode,
    summary: 'Drops code that no path reaches and values that nothing uses.',
  },
} as const satisfies Readonly<Record<string, Optimization>>

export type OptimizationId = keyof typeof OPTIMIZATIONS
