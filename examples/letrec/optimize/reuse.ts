import type { NodeId, PassContext, SymbolId } from '@miorin/obyczm'
import { flowOf } from '../flow.ts'
import { mapBlocks, mapFunctions, use, type Fn, type Instr, type Op, type Operand, type Ssa } from '../ssa.ts'

/** Something already computed or checked on every path to here. */
interface Earlier {
  readonly id: NodeId
  readonly name: SymbolId | null
}

const COMMUTATIVE = new Set(['+', '*', '==', '!=', '&&', '||'])

const written = (operand: Operand): string => (operand.kind === 'var' ? `%${operand.name}` : String(operand.value))

/**
 * Equal text means equal meaning. Reads, arrays, and calls have none, because repeating them can differ. A closure never
 * changes and nobody can compare it, so one is as good as two.
 */
function meaningOf(instr: Instr): string | null {
  if (instr.kind === 'check') return ['check', instr.demand, ...instr.args.map(written)].join(' ')
  return instr.kind === 'let' ? meaningOfOp(instr.op) : null
}

function meaningOfOp(op: Op): string | null {
  const args = op.args.map(written)
  switch (op.kind) {
    case 'infix': return [op.symbol, ...(COMMUTATIVE.has(op.symbol) ? args.sort() : args)].join(' ')
    case 'is': return ['is', op.type, ...args].join(' ')
    case 'not': case 'length': return [op.kind, ...args].join(' ')
    case 'closure': return ['closure', op.callee, ...args].join(' ')
    case 'copy': case 'get': case 'array': case 'alloc': case 'print': case 'call': case 'apply': return null
  }
}

/** Reuses results that every path has computed before. A repeated check needs no second look either. */
export const reuseResults = (context: PassContext, program: Ssa): Ssa =>
  mapFunctions(program, (fn) => inFunction(context, fn))

function inFunction(context: PassContext, fn: Fn): Fn {
  const { order, dominator } = flowOf(fn)
  const tables = new Map<SymbolId, Map<string, Earlier>>()
  const find = (label: SymbolId, meaning: string): Earlier | undefined => {
    const found = tables.get(label)!.get(meaning)
    const above = found ? null : dominator(label)
    return found ?? (above ? find(above.label, meaning) : undefined)
  }

  const visited = new Map(order.map((block) => {
    const table = new Map<string, Earlier>()
    tables.set(block.label, table)
    const body = block.body.flatMap((instr): readonly Instr[] => {
      const meaning = meaningOf(instr)
      if (meaning === null) return [instr]
      const earlier = find(block.label, meaning)
      if (!earlier) {
        table.set(meaning, { id: instr.id, name: instr.kind === 'let' ? instr.name : null })
        return [instr]
      }
      if (instr.kind !== 'let') {
        context.applied('repeated-check', 'The same check already passed on every path to here.', instr.id, earlier.id)
        return []
      }
      const next: Instr = { ...instr, id: context.fresh(instr.id, earlier.id), op: { kind: 'copy', args: [use(earlier.name!)] } }
      context.applied('reuse', `\`${instr.name}\` computes the same as \`${earlier.name}\`.`, instr.id, earlier.id, next.id)
      return [next]
    })
    const same = body.length === block.body.length && body.every((instr, index) => instr === block.body[index])
    return [block.label, same ? block : { ...block, body }]
  }))
  return mapBlocks(fn, (block) => visited.get(block.label) ?? block)
}
