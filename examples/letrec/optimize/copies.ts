import type { PassContext, SymbolId } from '@miorin/obyczm'
import { flowOf } from '../flow.ts'
import {
  mapBlocks, mapFunctions, mapTargets, sameOperand, targetsOf, use, type Fn, type Operand, type Ssa,
} from '../ssa.ts'
import { substitution, type Replacement } from './substitute.ts'

const shown = (operand: Operand): string => `\`${operand.kind === 'var' ? operand.name : operand.value}\``

/** Uses the original instead of its copy. A block parameter that is given the same thing by every jump is a copy too. */
export const propagateCopies = (context: PassContext, program: Ssa): Ssa =>
  mapFunctions(program, (fn) => inFunction(context, fn))

function inFunction(context: PassContext, fn: Fn): Fn {
  const { order, predecessors } = flowOf(fn)
  const copies = new Map<SymbolId, Replacement>()
  const original = (operand: Operand): Replacement => {
    const found = operand.kind === 'var' ? copies.get(operand.name) : undefined
    if (!found) return { operand, because: [] }
    const next = original(found.operand)
    return { operand: next.operand, because: [...found.because, ...next.because] }
  }

  for (const block of order) {
    for (const instr of block.body) {
      if (instr.kind !== 'let' || instr.op.kind !== 'copy') continue
      copies.set(instr.name, { operand: instr.op.args[0], because: [instr.id] })
    }
  }
  // Finding one copy can show that another parameter is one, so this runs until nothing is new.
  for (let before = -1; before !== copies.size;) {
    before = copies.size
    for (const block of order) {
      const jumps = predecessors(block.label).flatMap((from) => targetsOf(from.end).filter((to) => to.label === block.label))
      block.params.forEach((param, index) => {
        if (copies.has(param.name)) return
        const [first, ...rest] = jumps
          .map((jump) => original(jump.args[index]!).operand)
          .filter((operand) => !sameOperand(operand, use(param.name)))
        if (!first || !rest.every((operand) => sameOperand(operand, first))) return
        copies.set(param.name, { operand: first, because: [param.id] })
      })
    }
  }
  if (copies.size === 0) return fn

  const kept = new Map(fn.blocks.map((block) => [block.label, block.params.map((param) => !copies.has(param.name))]))
  const { instr, end } = substitution(context, (name) => (copies.has(name) ? original(use(name)) : undefined))
  return mapBlocks(fn, (block) => {
    const report = (name: SymbolId, id: Parameters<PassContext['applied']>[2]) =>
      context.applied('copy', `\`${name}\` is always ${shown(original(use(name)).operand)}.`, id!)
    for (const param of block.params) if (copies.has(param.name)) report(param.name, param.id)
    const body = block.body.flatMap((item) => {
      if (item.kind !== 'let' || !copies.has(item.name)) return [instr(item)]
      report(item.name, item.id)
      return []
    })
    const passed = end(block.end)
    const trimmed = mapTargets(passed, (target) => {
      const keep = kept.get(target.label)!
      return keep.every(Boolean) ? target : { ...target, args: target.args.filter((_, index) => keep[index]) }
    })
    return {
      ...block,
      params: block.params.filter((param) => !copies.has(param.name)),
      body,
      end: trimmed === passed ? passed : { ...trimmed, id: passed === block.end ? context.fresh(passed.id) : passed.id },
    }
  })
}
