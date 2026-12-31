/** Control flow of one function: who jumps where, and which blocks lie on every path to which. */

import type { SymbolId } from '@miorin/obyczm'
import { allArgsOf, argsOf, nodesOf, opOf, targetsOf, type Block, type Fn, type Op, type Operand, type Ssa } from './ssa.ts'
import { wrap } from './value.ts'

export interface Flow {
  readonly block: (label: SymbolId) => Block
  /** Blocks that can be reached, each one after its dominators (reverse postorder). */
  readonly order: readonly Block[]
  /** Blocks that jump here, once for every jump. */
  readonly predecessors: (label: SymbolId) => readonly Block[]
  /** The closest block that every path to this one goes through; `null` for the entry. */
  readonly dominator: (label: SymbolId) => Block | null
  /** Whether every path to `below` goes through `above`. A block dominates itself. */
  readonly dominates: (above: SymbolId, below: SymbolId) => boolean
}

export function flowOf(fn: Fn): Flow {
  const blocks = new Map(fn.blocks.map((block) => [block.label, block]))
  const block = (label: SymbolId): Block => {
    const found = blocks.get(label)
    if (!found) throw new Error(`There is no block "${label}" in "${fn.name}"`)
    return found
  }

  const order: Block[] = []
  const visited = new Set<SymbolId>()
  const visit = (start: Block) => {
    visited.add(start.label)
    const stack = [{ block: start, next: 0 }]
    for (let top = stack.at(-1); top; top = stack.at(-1)) {
      const target = targetsOf(top.block.end)[top.next++]
      if (!target) {
        order.push(top.block)
        stack.pop()
      } else if (!visited.has(target.label)) {
        visited.add(target.label)
        stack.push({ block: block(target.label), next: 0 })
      }
    }
  }
  visit(fn.blocks[0])
  order.reverse()

  const predecessors = new Map<SymbolId, Block[]>(order.map((item) => [item.label, []]))
  for (const item of order) for (const { label } of targetsOf(item.end)) predecessors.get(label)!.push(item)

  // Cooper, Harvey, and Kennedy, "A Simple, Fast Dominance Algorithm" (2001).
  const position = new Map(order.map((item, index) => [item.label, index]))
  const immediate: number[] = [0]
  const meet = (a: number, b: number): number => {
    let [left, right] = [a, b]
    while (left !== right) {
      while (left > right) left = immediate[left]!
      while (right > left) right = immediate[right]!
    }
    return left
  }
  for (let changed = true; changed;) {
    changed = false
    for (let index = 1; index < order.length; index++) {
      const known = predecessors.get(order[index]!.label)!
        .map((item) => position.get(item.label)!)
        .filter((item) => immediate[item] !== undefined)
      const found = known.reduce(meet)
      if (immediate[index] !== found) { immediate[index] = found; changed = true }
    }
  }

  const dominates = (above: SymbolId, below: SymbolId): boolean => {
    const target = position.get(above)
    let index = position.get(below)
    if (target === undefined || index === undefined) return false
    while (index > target) index = immediate[index]!
    return index === target
  }
  return {
    block, order, dominates,
    predecessors: (label) => predecessors.get(label) ?? [],
    dominator: (label) => {
      const index = position.get(label)
      return index === undefined || index === 0 ? null : order[immediate[index]!]!
    },
  }
}

/** How many loops each reachable block is inside of. */
export function loopDepths(flow: Flow): ReadonlyMap<SymbolId, number> {
  // A jump back to a dominator closes a loop: the blocks that lead to the jump without passing the dominator.
  const loops = flow.order.flatMap((from) => targetsOf(from.end)
    .filter(({ label }) => flow.dominates(label, from.label))
    .map(({ label }) => {
      const inside = new Set([label])
      const pending = [from.label]
      for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
        if (inside.has(next)) continue
        inside.add(next)
        pending.push(...flow.predecessors(next).map((block) => block.label))
      }
      return inside
    }))
  return new Map(flow.order.map(({ label }) => [label, loops.filter((inside) => inside.has(label)).length]))
}

/** Everything wrong with a program's form. A pass that returns a program with faults has a bug. */
export function faultsOf(program: Ssa): readonly string[] {
  const takes = new Map(program.functions.map((fn) => [fn.name, fn.params.length]))
  /** How many arguments the closures of each function keep. It has to be the same number everywhere. */
  const kept = new Map<SymbolId, number>()
  const faultOf = (op: Op | null): string | null => {
    if (op?.kind === 'call' && takes.get(op.callee) !== op.args.length) return `the call to "${op.callee}" does not match its parameters`
    if (op?.kind !== 'closure') return null
    if (!kept.has(op.callee)) kept.set(op.callee, op.args.length)
    const fits = takes.get(op.callee) === op.args.length + op.arity && kept.get(op.callee) === op.args.length
    return fits ? null : `the closure of "${op.callee}" does not match its parameters`
  }
  return program.functions.flatMap((fn) => {
    const faults: string[] = []
    const fault = (text: string) => faults.push(`${fn.name}: ${text}`)
    const labels = new Map(fn.blocks.map((block) => [block.label, block]))
    if (labels.size !== fn.blocks.length) fault('two blocks share a label')
    if (fn.blocks[0].params.length > 0 || fn.blocks[0].label !== fn.name) fault('the entry block is malformed')

    const home = new Map<SymbolId, { readonly block: SymbolId; readonly index: number }>()
    const define = (name: SymbolId, block: SymbolId, index: number) => {
      if (home.has(name)) fault(`"${name}" is defined twice`)
      home.set(name, { block, index })
    }
    fn.params.forEach(({ name }) => define(name, fn.name, -1))
    for (const block of fn.blocks) {
      block.params.forEach(({ name }) => define(name, block.label, -1))
      block.body.forEach((instr, index) => { if (instr.kind === 'let') define(instr.name, block.label, index) })
      for (const { label, args } of targetsOf(block.end)) {
        const target = labels.get(label)
        if (!target || label === fn.name) fault(`"${block.label}" jumps to "${label}", which is not a block to jump to`)
        else if (target.params.length !== args.length) fault(`"${block.label}" jumps to "${label}" with ${args.length} arguments`)
      }
    }
    if (faults.length > 0) return faults

    const flow = flowOf(fn)
    for (const block of flow.order) {
      const check = (operands: readonly Operand[], index: number) => {
        for (const operand of operands) {
          if (operand.kind === 'const') {
            const { value } = operand
            if (typeof value === 'bigint' && wrap(value) !== value) fault(`${value} does not fit in 63 bits`)
            continue
          }
          const { name } = operand
          const at = home.get(name)
          const visible = at && (at.block === block.label ? at.index < index : flow.dominates(at.block, block.label))
          if (!visible) fault(`"${name}" is not defined where "${block.label}" uses it`)
        }
      }
      block.body.forEach((instr, index) => check(argsOf(instr), index))
      check(allArgsOf(block.end), block.body.length)
      for (const node of nodesOf(block)) {
        const wrong = faultOf(opOf(node))
        if (wrong) fault(wrong)
      }
    }
    return faults
  })
}
