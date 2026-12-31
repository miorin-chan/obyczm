import { nonEmpty, type PassContext, type SymbolId } from '@miorin/obyczm'
import { flowOf } from '../flow.ts'
import {
  allArgsOf, argsOf, mapEnd, mapFunctions, mapTargets, namesOf, type Block, type End, type Fn, type Operand, type Ssa,
} from '../ssa.ts'
import { substitution, type Replacement } from './substitute.ts'

/** Joins blocks that always run one after the other, and goes around blocks that only pass control on. */
export const simplifyJumps = (context: PassContext, program: Ssa): Ssa =>
  mapFunctions(program, (fn) => {
    let current = onlyReachable(takeShortcuts(context, onlyReachable(fn)))
    for (let next = joinBlocks(context, current); next; next = joinBlocks(context, current)) current = next
    return current
  })

function onlyReachable(fn: Fn): Fn {
  const reachable = new Set(flowOf(fn).order)
  const blocks = fn.blocks.filter((block) => reachable.has(block))
  return blocks.length === fn.blocks.length ? fn : { ...fn, blocks: nonEmpty(blocks) }
}

type PassingEnd = End & { readonly kind: 'jump' | 'return' }

/** Blocks without instructions that jump on or return. Going around one must not lose parameters used elsewhere. */
function findPassing(fn: Fn): ReadonlyMap<SymbolId, { readonly block: Block; readonly end: PassingEnd }> {
  const usedOutside = (block: Block) => {
    const others = fn.blocks.filter((other) => other !== block)
    const used = new Set(others.flatMap((other) =>
      namesOf([...other.body.flatMap(argsOf), ...allArgsOf(other.end)])))
    return block.params.some((param) => used.has(param.name))
  }
  const passing = new Map(fn.blocks.slice(1).flatMap((block) => {
    const { end } = block
    const passes = block.body.length === 0 && (end.kind === 'jump' || end.kind === 'return') && !usedOutside(block)
    return passes ? [[block.label, { block, end: end as PassingEnd }] as const] : []
  }))
  // A ring of empty blocks is an endless loop and has to stay one.
  const inRing = (start: SymbolId): boolean => {
    const seen = new Set<SymbolId>()
    for (let label = start; ;) {
      const end = passing.get(label)?.end
      if (end?.kind !== 'jump' || seen.has(label)) return false
      seen.add(label)
      label = end.to.label
      if (label === start) return true
    }
  }
  const rings = [...passing.keys()].filter(inRing)
  for (const label of rings) passing.delete(label)
  return passing
}

function takeShortcuts(context: PassContext, fn: Fn): Fn {
  const passing = findPassing(fn)
  /** Follows a jump through blocks that pass it on. */
  const follow = (end: PassingEnd): { readonly end: PassingEnd; readonly passed: readonly Block[] } => {
    const found = end.kind === 'jump' ? passing.get(end.to.label) : undefined
    if (!found || end.kind !== 'jump') return { end, passed: [] }
    const params = new Map(found.block.params.map((param, index) => [param.name, end.to.args[index]!]))
    const next = follow(mapEnd(found.end, (operand) =>
      (operand.kind === 'var' ? params.get(operand.name) ?? operand : operand)) as PassingEnd)
    return { end: next.end, passed: [found.block, ...next.passed] }
  }
  const renew = (old: End, next: End, passed: readonly Block[]): End => {
    if (passed.length === 0) return old
    const renamed = { ...next, id: context.fresh(old.id, ...passed.map((block) => block.end.id)) }
    for (const block of passed) context.applied('shortcut', `\`${block.label}\` only passes control on.`, block.end.id, renamed.id)
    return renamed
  }
  const blocks = fn.blocks.map((block) => {
    const { end } = block
    if (end.kind === 'jump') {
      const { end: next, passed } = follow(end)
      return passed.length === 0 ? block : { ...block, end: renew(end, next, passed) }
    }
    const passed: Block[] = []
    const next = mapTargets(end, (target) => {
      const route = follow({ id: end.id, kind: 'jump', to: target })
      // A branch can only go to blocks, so a block that returns stays.
      if (route.end.kind !== 'jump') return target
      passed.push(...route.passed)
      return route.passed.length === 0 ? target : route.end.to
    })
    return passed.length === 0 ? block : { ...block, end: renew(end, next, passed) }
  })
  return blocks.every((block, index) => block === fn.blocks[index]) ? fn : { ...fn, blocks: nonEmpty(blocks) }
}

function joinBlocks(context: PassContext, fn: Fn): Fn | null {
  const { order, predecessors, block: blockOf } = flowOf(fn)
  for (const block of order) {
    const { end } = block
    if (end.kind !== 'jump' || end.to.label === block.label) continue
    const next = blockOf(end.to.label)
    if (predecessors(next.label).length !== 1) continue
    context.applied('join', `Only \`${block.label}\` leads to \`${next.label}\`, so they become one block.`, end.id, next.id)
    const { instr, end: rewriteEnd } = substitution(context, replaceParams(next, end.to.args))
    // The parameters may be used further down, in blocks that the joined block dominates.
    return {
      ...fn,
      blocks: nonEmpty(fn.blocks.filter((item) => item !== next).map((item) => (item === block
        ? { ...block, body: [...block.body, ...next.body.map(instr)], end: rewriteEnd(next.end) }
        : { ...item, body: item.body.map(instr), end: rewriteEnd(item.end) }))),
    }
  }
  return null
}

function replaceParams(block: Block, args: readonly Operand[]): (name: SymbolId) => Replacement | undefined {
  const found = new Map(block.params.map((param, index): [SymbolId, Replacement] =>
    [param.name, { operand: args[index]!, because: [param.id] }]))
  return (name) => found.get(name)
}
