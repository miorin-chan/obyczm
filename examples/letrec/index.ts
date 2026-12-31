/** The compiler of Letrec: its languages, its passes, and the order in which they run. */

import {
  defineCompiler, highlight, layout, pass, plan, range, repeat,
  type Fact, type Language, type Pass, type SourceText, type SymbolId,
} from '@miorin/obyczm'
import { makeClosures } from './closures.ts'
import { runAsm } from './emulate.ts'
import { EXAMPLES } from './examples.ts'
import { runProgram } from './interpret.ts'
import { findLive, showLiveness, type Liveness } from './liveness.ts'
import { lower } from './lower.ts'
import { OPTIMIZATIONS, type OptimizationId } from './optimize/index.ts'
import { analyzeKinds, describeKinds } from './optimize/kinds.ts'
import {
  ALLOCATABLE, assignHomes, findConflicts, showInterference, type Allocation, type Interference,
} from './registers.ts'
import { resolve } from './resolve.ts'
import { runSsa } from './run-ssa.ts'
import { select } from './select.ts'
import { showSsa, sizeOfSsa, type Ssa } from './ssa.ts'
import { LEXICON, parse, PLAIN_NAMES, showProgram, sizeOfExp, UNIQUE_NAMES, type Program } from './syntax.ts'
import { showAsm, sizeOfAsm, type Asm } from './x86.ts'

// --- Languages -----------------------------------------------------------------------------------------------------

const AST = { id: 'ast', title: 'Syntax', size: ({ main }: Program<unknown>) => sizeOfExp(main.body) }

/** Fresh from the parser: names are only text, and may be wrong. */
const PARSED: Language<Program<string>> = {
  ...AST,
  show: (program) => ({ view: layout(showProgram(program, PLAIN_NAMES)) }),
}

const RESOLVED: Language<Program<SymbolId>> = {
  ...AST,
  show: (program) => ({ view: layout(showProgram(program, UNIQUE_NAMES)) }),
  run: runProgram,
}

const SSA: Language<Ssa> = {
  id: 'ssa', title: 'SSA', size: sizeOfSsa, run: runSsa,
  show: (program) => {
    const { atDefinition } = analyzeKinds(program)
    const facts = program.functions.flatMap((fn) => [...atDefinition(fn)].map(([name, kinds]): [SymbolId, Fact] =>
      [name, { label: program.functions.length > 1 ? `kind in ${fn.name}` : 'kind', value: describeKinds(kinds) }]))
    return {
      view: layout(showSsa(program)),
      facts: new Map([...Map.groupBy(facts, ([name]) => name)].map(([name, found]) => [name, found.map(([, fact]) => fact)])),
    }
  },
}

const LIVENESS: Language<Liveness> = {
  id: 'liveness', title: 'Liveness',
  show: (liveness) => ({ view: layout(showLiveness(liveness)) }),
  /** The largest number of values that are needed at once. */
  size: ({ after, entry }) => Math.max(0, ...[...after.values(), ...entry.values()].map((names) => names.size)),
}

const GRAPH = { id: 'interference', title: 'Interference' }

const INTERFERENCE: Language<Interference> = {
  ...GRAPH,
  show: (interference) => showInterference(interference),
  size: ({ functions }) => functions.reduce((sum, { nodes }) => sum + nodes.size, 0),
}

const ALLOCATION: Language<Allocation> = {
  ...INTERFERENCE,
  show: (allocation) => showInterference(allocation, allocation.homes),
}

const ASM: Language<Asm> = {
  id: 'x86', title: 'x86-64', size: sizeOfAsm, run: runAsm,
  show: (asm) => ({ view: layout(showAsm(asm)) }),
}

// --- Passes --------------------------------------------------------------------------------------------------------

const PARSE = pass({
  id: 'parse', title: 'Parse', role: 'parse', output: PARSED,
  summary: 'Reads the text as nested expressions.',
  run: (context, source: SourceText) => parse(context, source),
})

const RESOLVE = pass({
  id: 'resolve', title: 'Resolve names', role: 'elaborate', output: RESOLVED,
  summary: 'Gives every binder a name of its own and rejects names that mean nothing.',
  run: (context, program: Program<string>) => resolve(context, program),
})

const CLOSURES = pass({
  id: 'closures', title: 'Closures', role: 'elaborate', output: RESOLVED,
  summary: 'Finds the variables that each function takes along, and the functions that need a closure to keep them.',
  run: (context, program: Program<SymbolId>) => makeClosures(context, program),
})

const LOWER = pass({
  id: 'lower', title: 'Lower to SSA', role: 'lower', output: SSA,
  summary: 'Turns nested expressions into blocks and makes every check explicit.',
  run: (context, program: Program<SymbolId>) => lower(context, program),
})

const OPTIMIZE = Object.fromEntries(Object.entries(OPTIMIZATIONS).map(([id, { title, summary, run }]) =>
  [id, pass({ id, title, summary, role: 'optimize', output: SSA, run: (context, program: Ssa) => run(context, program) })],
)) as Readonly<Record<OptimizationId, Pass<readonly [Ssa], Ssa>>>

const LIVE = pass({
  id: 'liveness', title: 'Liveness', role: 'analyze', output: LIVENESS,
  summary: 'Finds the variables whose value is still needed at each point.',
  run: (context, program: Ssa) => findLive(context, program),
})

const CONFLICTS = pass({
  id: 'conflicts', title: 'Interference', role: 'analyze', output: INTERFERENCE,
  summary: 'Connects variables that are needed at the same time.',
  run: (context, liveness: Liveness) => findConflicts(context, liveness),
})

const allocate = (registers: number) => pass({
  id: 'color', title: 'Color', role: 'analyze', output: ALLOCATION,
  summary: `Gives connected variables different registers, out of ${registers}.`,
  run: (context, interference: Interference) => assignHomes(context, interference, registers),
})

const SELECT = pass({
  id: 'select', title: 'Select instructions', role: 'emit', output: ASM,
  summary: 'Implements every operation on tagged machine words.',
  run: (context, program: Ssa, allocation: Allocation) => select(context, program, allocation),
})

// --- The compiler --------------------------------------------------------------------------------------------------

export default defineCompiler({
  id: 'letrec',
  title: 'Letrec',
  summary: 'A small functional language with arrays and closures, compiled through SSA to x86-64.',
  examples: EXAMPLES,
  input: { title: 'Arguments', hint: 'Integers and booleans, such as 5 true 3' },
  controls: {
    plan: plan('Optimizations', OPTIMIZE, [
      { title: 'All', plan: ['inline', 'fold', 'copies', 'checks', 'reuse', 'jumps', 'dead'] },
      { title: 'None', plan: [] },
    ]),
    rounds: range('Rounds', 1, 5, 3),
    registers: range('Registers', 2, ALLOCATABLE.length, 8),
  },
  highlight: (text) => highlight(text, LEXICON),
  compile: (recorder, source, { plan: optimizations, rounds, registers }) => {
    const syntax = recorder.run(CLOSURES, recorder.run(RESOLVE, recorder.run(PARSE, source)))
    const program = repeat(rounds, recorder.run(LOWER, syntax), (round) =>
      optimizations.reduce((current, id) => recorder.run(OPTIMIZE[id], current), round))
    const interference = recorder.run(CONFLICTS, recorder.run(LIVE, program))
    recorder.run(SELECT, program, recorder.run(allocate(registers), interference))
  },
})
