import { nonEmpty, type PassContext, type SymbolId } from '@miorin/obyczm'
import { flowOf } from '../flow.ts'
import {
  isPure, mapTargets, namesOf, nodesOf, opOf, ownArgsOf, targetsOf, type Block, type Call, type End, type Fn, type Instr,
  type Op, type Operand, type Ssa, type Target,
} from '../ssa.ts'
import type { Param } from '../syntax.ts'

/**
 * Drops code that no path reaches and values that nothing uses. It starts from what the outside can notice and
 * follows operands backwards, so values that only feed each other go away together.
 */
export function removeDeadCode(context: PassContext, program: Ssa): Ssa {
  const functions = program.functions.map((fn) => withoutUnreachableBlocks(context, fn))
  const byName = new Map(functions.map((fn) => [fn.name, fn]))
  const main = functions[0]!

  /** For every function that can run, its variables that something needs. */
  const live = new Map<SymbolId, Set<SymbolId>>()
  let changed = true
  const need = (fn: Fn, names: readonly SymbolId[]) => {
    const known = live.get(fn.name) ?? new Set()
    if (live.has(fn.name) && names.every((name) => known.has(name))) return
    live.set(fn.name, new Set([...known, ...names]))
    changed = true
  }
  const isLive = (fn: Fn, name: SymbolId): boolean => live.get(fn.name)?.has(name) ?? false
  const isNeeded = (fn: Fn) => (param: Param<SymbolId>): boolean => isLive(fn, param.name)

  /** Arguments matter only if the other side uses the parameter. */
  const matching = (args: readonly Operand[], needed: readonly boolean[]): readonly Operand[] =>
    (args.every((_, index) => needed[index]) ? args : args.filter((_, index) => needed[index]))
  const argsOfOp = (op: Op): readonly Operand[] => {
    if (op.kind !== 'call' && op.kind !== 'closure') return op.args
    const callee = byName.get(op.callee)!
    return matching(op.args, callee.params.map(isNeeded(callee)))
  }
  const argsOfJump = (fn: Fn, { label, args }: Target): readonly Operand[] =>
    matching(args, fn.blocks.find((block) => block.label === label)!.params.map(isNeeded(fn)))
  const argsOfNode = (fn: Fn, node: Instr | End): readonly Operand[] => {
    switch (node.kind) {
      case 'check': case 'set': return node.args
      case 'let': return argsOfOp(node.op)
      case 'tail': return argsOfOp(node.call)
      case 'return': case 'jump': case 'branch':
        return [...ownArgsOf(node), ...targetsOf(node).flatMap((target) => argsOfJump(fn, target))]
    }
  }

  const visit = (fn: Fn, node: Instr | End) => {
    if (node.kind === 'let' && isPure(node.op) && !isLive(fn, node.name)) return
    const op = opOf(node)
    if (op?.kind === 'call') need(byName.get(op.callee)!, [])
    if (op?.kind === 'closure') {
      // Whoever calls a closure passes all the other arguments, so the function has to take them.
      const callee = byName.get(op.callee)!
      need(callee, callee.params.slice(op.args.length).map(({ name }) => name))
    }
    need(fn, namesOf(argsOfNode(fn, node)))
  }
  need(main, main.params.map(({ name }) => name))
  while (changed) {
    changed = false
    for (const fn of functions) if (live.has(fn.name)) for (const node of fn.blocks.flatMap(nodesOf).toReversed()) visit(fn, node)
  }

  for (const fn of functions) if (!live.has(fn.name)) context.applied('unreachable', `Nothing calls \`${fn.name}\`.`, fn.id)
  return { functions: nonEmpty(functions.filter((fn) => live.has(fn.name)).map(trim)) }

  function trim(fn: Fn): Fn {
    const params = (all: readonly Param<SymbolId>[]) => all.filter((param) => {
      const needed = isLive(fn, param.name)
      if (!needed) context.applied('unused', `Nothing uses \`${param.name}\`.`, param.id)
      return needed
    })
    const instr = (item: Instr): readonly Instr[] => {
      if (item.kind !== 'let') return [item]
      if (isPure(item.op) && !isLive(fn, item.name)) {
        context.applied('unused', `Nothing uses \`${item.name}\`.`, item.id)
        return []
      }
      const args = argsOfOp(item.op)
      return args === item.op.args ? [item] : [{ ...item, id: context.fresh(item.id), op: { ...item.op, args } as Op }]
    }
    const end = (item: End): End => {
      if (item.kind === 'tail') {
        const args = argsOfOp(item.call)
        return args === item.call.args ? item : { ...item, id: context.fresh(item.id), call: { ...item.call, args } as Call }
      }
      const next = mapTargets(item, (target) => {
        const args = argsOfJump(fn, target)
        return args === target.args ? target : { ...target, args }
      })
      return next === item ? item : { ...next, id: context.fresh(item.id) }
    }
    return {
      ...fn, params: params(fn.params),
      blocks: nonEmpty(fn.blocks.map((block): Block => ({
        ...block, params: params(block.params), body: block.body.flatMap(instr), end: end(block.end),
      }))),
    }
  }
}

function withoutUnreachableBlocks(context: PassContext, fn: Fn): Fn {
  const reachable = new Set(flowOf(fn).order)
  for (const block of fn.blocks) {
    if (!reachable.has(block)) context.applied('unreachable', `No path leads to \`${block.label}\`.`, block.id)
  }
  return { ...fn, blocks: nonEmpty(fn.blocks.filter((block) => reachable.has(block))) }
}
