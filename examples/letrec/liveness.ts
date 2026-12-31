import { doc, join, token, type Doc, type NodeId, type PassContext, type SymbolId } from '@miorin/obyczm'
import { allArgsOf, argsOf, namesOf, targetsOf, showSsa, type Block, type Fn, type Ssa } from './ssa.ts'
import { variable } from './syntax.ts'

export type Names = ReadonlySet<SymbolId>

/** For every point of a program, the variables whose value is still needed. */
export interface Liveness {
  readonly program: Ssa
  /** Right after an instruction, by its node. A terminator has nothing after it. */
  readonly after: ReadonlyMap<NodeId, Names>
  /** At the start of a block, by its node, once its parameters are set. */
  readonly entry: ReadonlyMap<NodeId, Names>
}

/** Walks each block backwards, and around loops until nothing more turns out to be needed. */
export function findLive(_: PassContext, program: Ssa): Liveness {
  const after = new Map<NodeId, Names>()
  const entry = new Map<NodeId, Names>()
  for (const fn of program.functions) solve(fn, entry, after)
  return { program, after, entry }
}

function solve(fn: Fn, entry: Map<NodeId, Names>, after: Map<NodeId, Names>): void {
  const blocks = new Map(fn.blocks.map((block) => [block.label, block]))
  const atEnd = (block: Block): Names => new Set([
    ...namesOf(allArgsOf(block.end)),
    ...targetsOf(block.end).flatMap(({ label }) => {
      const next = blocks.get(label)!
      const params = new Set(next.params.map((param) => param.name))
      return [...entry.get(next.id) ?? []].filter((name) => !params.has(name))
    }),
  ])
  for (let changed = true; changed;) {
    changed = false
    for (const block of fn.blocks.toReversed()) {
      const live = block.body.reduceRight<Names>((below, instr) => {
        after.set(instr.id, below)
        const defined = instr.kind === 'let' ? new Set([instr.name]) : new Set<SymbolId>()
        return below.difference(defined).union(new Set(namesOf(argsOf(instr))))
      }, atEnd(block))
      if (live.size === entry.get(block.id)?.size) continue
      entry.set(block.id, live)
      changed = true
    }
  }
}

const showNames = (names: Names): Doc =>
  doc(token('comment', '{ '), join(token('comment', ', '), [...names].sort().map(variable)), token('comment', names.size > 0 ? ' }' : '}'))

export const showLiveness = ({ program, after, entry }: Liveness): Doc =>
  showSsa(program, (id) => {
    const names = after.get(id) ?? entry.get(id)
    return names ? showNames(names) : null
  })
