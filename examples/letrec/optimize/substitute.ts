import type { NodeId, PassContext, SymbolId } from '@miorin/obyczm'
import { mapEnd, mapInstr, type End, type Instr, type Operand } from '../ssa.ts'

export interface Replacement {
  readonly operand: Operand
  /** Nodes that prove the replacement right. The rewritten node descends from them too. */
  readonly because: readonly NodeId[]
}

export interface Substitution {
  readonly instr: (instr: Instr) => Instr
  readonly end: (end: End) => End
}

/** Replaces variables by other operands. Nodes that do not mention them stay as they are. */
export function substitution(
  context: PassContext,
  find: (name: SymbolId) => Replacement | undefined,
): Substitution {
  const rewrite = <Node extends Instr | End>(
    node: Node,
    map: (node: Node, change: (operand: Operand) => Operand) => Node,
  ): Node => {
    const because: NodeId[] = []
    const next = map(node, (operand) => {
      const found = operand.kind === 'var' ? find(operand.name) : undefined
      if (!found) return operand
      because.push(...found.because)
      return found.operand
    })
    return next === node ? node : { ...next, id: context.fresh(node.id, ...because) }
  }
  return { instr: (instr) => rewrite(instr, mapInstr), end: (end) => rewrite(end, mapEnd) }
}
