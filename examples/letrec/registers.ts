/** Register allocation by coloring: variables needed at the same time conflict, and conflicting ones get different homes. */

import type { Fact, GraphView, NodeId, PassContext, SymbolId } from '@miorin/obyczm'
import { flowOf, loopDepths } from './flow.ts'
import type { Liveness, Names } from './liveness.ts'
import { allArgsOf, argsOf, callOf, namesOf, passedBy, targetsOf, type Fn, type Instr, type Operand } from './ssa.ts'

export const REGISTERS = [
  'rax', 'rbx', 'rcx', 'rdx', 'rsi', 'rdi', 'rbp', 'rsp', 'r8', 'r9', 'r10', 'r11', 'r12', 'r13', 'r14', 'r15',
] as const
export type Register = (typeof REGISTERS)[number]

/** Where the first six arguments of a call go (System V calling convention). */
export const ARGUMENTS: readonly Register[] = ['rdi', 'rsi', 'rdx', 'rcx', 'r8', 'r9']
/** Registers that a function must hand back as it found them. All others may change during a call. */
export const PRESERVED: ReadonlySet<Register> = new Set(['rbx', 'rbp', 'r12', 'r13', 'r14', 'r15'])

/**
 * Registers for variables, in the order in which they become available. Both kinds alternate, so that even a few
 * registers include some that survive calls. The rest serve as scratch space.
 */
export const ALLOCATABLE: readonly Register[] = [
  'rdi', 'rsi', 'rbx', 'rdx', 'r12', 'rcx', 'r13', 'r8', 'r14', 'r9', 'r15', 'rbp',
]

/** Where a variable lives for its whole life. */
export type Home =
  | { readonly kind: 'register'; readonly register: Register }
  | { readonly kind: 'slot'; readonly index: number }

export interface Conflicts {
  readonly fn: Fn
  readonly nodes: ReadonlyMap<SymbolId, NodeId>
  readonly neighbors: ReadonlyMap<SymbolId, Names>
}

export interface Interference {
  readonly liveness: Liveness
  readonly functions: readonly Conflicts[]
}

export interface Allocation extends Interference {
  readonly homes: ReadonlyMap<Fn, ReadonlyMap<SymbolId, Home>>
}

/** Operations that call a function, which may change every register it need not preserve. */
export const isCall = (instr: Instr): boolean =>
  instr.kind === 'let' && ['call', 'apply', 'print', 'alloc', 'array', 'closure'].includes(instr.op.kind)

/** Variables that a call must not destroy. Arrays and closures are filled after a call has allocated their memory. */
export function neededAcross(instr: Instr, after: Names): Names {
  const own = instr.kind === 'let' ? new Set([instr.name]) : new Set<SymbolId>()
  const items = instr.kind === 'let' && (instr.op.kind === 'array' || instr.op.kind === 'closure') ? namesOf(instr.op.args) : []
  return after.difference(own).union(new Set(items))
}

/** A definition conflicts with everything that is still needed right after it. */
export function findConflicts(context: PassContext, liveness: Liveness): Interference {
  const { program, after, entry } = liveness
  return {
    liveness,
    functions: program.functions.map((fn): Conflicts => {
      const nodes = new Map<SymbolId, NodeId>()
      const neighbors = new Map<SymbolId, Set<SymbolId>>()
      const define = (name: SymbolId, from: NodeId) => {
        nodes.set(name, context.fresh(from))
        neighbors.set(name, neighbors.get(name) ?? new Set())
      }
      const conflict = (a: SymbolId, b: SymbolId) => {
        if (a === b) return
        neighbors.get(a)!.add(b)
        neighbors.get(b)!.add(a)
      }
      for (const block of fn.blocks) {
        const params = block === fn.blocks[0] ? fn.params : block.params
        for (const param of params) define(param.name, param.id)
        for (const instr of block.body) if (instr.kind === 'let') define(instr.name, instr.id)
      }
      for (const block of fn.blocks) {
        const params = block === fn.blocks[0] ? fn.params : block.params
        const live = entry.get(block.id)!
        for (const { name } of params) for (const other of [...live, ...params.map((param) => param.name)]) conflict(name, other)
        for (const instr of block.body) {
          if (instr.kind !== 'let') continue
          // A copy and its original always hold the same value, so they can share a home.
          const source = instr.op.kind === 'copy' ? new Set(namesOf(instr.op.args)) : new Set<SymbolId>()
          for (const other of after.get(instr.id)!) if (!source.has(other)) conflict(instr.name, other)
        }
      }
      return { fn, nodes, neighbors }
    }),
  }
}

/**
 * Colors variables in the order in which they are defined. In SSA form a variable conflicts only with variables
 * whose definitions dominate its own, which makes this order optimal as long as nothing has to be spilled.
 */
export function assignHomes(context: PassContext, interference: Interference, registers: number): Allocation {
  const available = ALLOCATABLE.slice(0, registers)
  const homes = new Map(interference.functions.map((conflicts) =>
    [conflicts.fn, color(context, conflicts, interference.liveness, available)] as const))
  return { ...interference, homes }
}

function color(
  context: PassContext,
  { fn, nodes, neighbors }: Conflicts,
  liveness: Liveness,
  available: readonly Register[],
): ReadonlyMap<SymbolId, Home> {
  const flow = flowOf(fn)
  const depths = loopDepths(flow)
  const order = [...flow.order, ...fn.blocks.filter((block) => !flow.order.includes(block))]

  const across = new Set<SymbolId>()
  const weight = new Map<SymbolId, number>()
  /** Variables that a move connects, and registers that a call wants a variable in. */
  const partners = new Map<SymbolId, Set<SymbolId>>()
  const wanted = new Map<SymbolId, Register[]>()
  const count = (operands: readonly Operand[], depth: number) => {
    for (const name of namesOf(operands)) weight.set(name, (weight.get(name) ?? 0) + 10 ** depth)
  }
  const partner = (a: SymbolId, b: Operand) => {
    if (b.kind !== 'var') return
    partners.set(a, (partners.get(a) ?? new Set()).add(b.name))
    partners.set(b.name, (partners.get(b.name) ?? new Set()).add(a))
  }
  const passArguments = (args: readonly Operand[]) => args.forEach((arg, index) => {
    if (arg.kind === 'var' && index < ARGUMENTS.length) wanted.set(arg.name, [...wanted.get(arg.name) ?? [], ARGUMENTS[index]!])
  })

  fn.params.forEach((param, index) => { if (index < ARGUMENTS.length) wanted.set(param.name, [ARGUMENTS[index]!]) })
  for (const block of order) {
    const depth = depths.get(block.label) ?? 0
    for (const instr of block.body) {
      count(argsOf(instr), depth)
      if (instr.kind === 'let') {
        count([{ kind: 'var', name: instr.name }], depth)
        if (instr.op.kind === 'copy' || instr.op.kind === 'infix') partner(instr.name, instr.op.args[0])
        if (instr.op.kind === 'print') passArguments(instr.op.args)
      }
      const call = callOf(instr)
      if (call) passArguments(passedBy(call))
      if (isCall(instr)) for (const name of neededAcross(instr, liveness.after.get(instr.id)!)) across.add(name)
    }
    count(allArgsOf(block.end), depth)
    if (block.end.kind === 'tail') passArguments(passedBy(block.end.call))
    for (const { label, args } of targetsOf(block.end)) {
      fn.blocks.find((item) => item.label === label)!.params.forEach((param, index) => partner(param.name, args[index]!))
    }
  }

  const homes = new Map<SymbolId, Home>()
  const registerOf = (name: SymbolId): Register | null => {
    const home = homes.get(name)
    return home?.kind === 'register' ? home.register : null
  }
  const spill = (name: SymbolId) => {
    const taken = new Set([...neighbors.get(name)!].flatMap((other) => {
      const home = homes.get(other)
      return home?.kind === 'slot' ? [home.index] : []
    }))
    let index = 0
    while (taken.has(index)) index++
    homes.set(name, { kind: 'slot', index })
    context.missed('spill', `\`${name}\` lives on the stack: more values are needed at once than there are registers.`, nodes.get(name)!)
  }

  const place = (name: SymbolId) => {
    const conflicting = [...neighbors.get(name)!]
    const taken = Map.groupBy(conflicting.filter((other) => registerOf(other)), (other) => registerOf(other)!)
    const free = available.filter((register) => !taken.has(register))
    if (free.length > 0) {
      const crossing = across.has(name)
      const suits = free.filter((register) => PRESERVED.has(register) === crossing)
      const candidates = suits.length > 0 ? suits : free
      const near = [...partners.get(name) ?? []].flatMap((other) => registerOf(other) ?? [])
      const register = [...near, ...wanted.get(name) ?? []].find((item) => candidates.includes(item)) ?? candidates[0]!
      homes.set(name, { kind: 'register', register })
      if (crossing && PRESERVED.has(register)) {
        context.note('across-call', `\`${name}\` is needed after a call, so it gets ${register}, which calls preserve.`, nodes.get(name)!)
      }
      return
    }
    // Whatever is used least goes to the stack: this variable, or the only one that keeps it from a register.
    const evictable = [...taken].flatMap(([register, holders]) => (holders.length === 1 ? [{ register, name: holders[0]! }] : []))
    const least = evictable.reduce<{ readonly register: Register | null; readonly name: SymbolId }>(
      (best, item) => ((weight.get(item.name) ?? 0) < (weight.get(best.name) ?? 0) ? item : best), { register: null, name })
    spill(least.name)
    if (least.register) homes.set(name, { kind: 'register', register: least.register })
  }

  for (const block of order) {
    for (const param of block === fn.blocks[0] ? fn.params : block.params) place(param.name)
    for (const instr of block.body) if (instr.kind === 'let') place(instr.name)
  }
  return homes
}

export const describeHome = (home: Home): string =>
  home.kind === 'register' ? home.register : `stack slot ${home.index}`

export function showInterference(interference: Interference, homes?: Allocation['homes']): {
  readonly view: GraphView
  readonly facts: ReadonlyMap<SymbolId, readonly Fact[]>
} {
  const { functions } = interference
  const facts = new Map<SymbolId, Fact[]>()
  for (const { fn, neighbors } of functions) {
    for (const [name, others] of neighbors) {
      const home = homes?.get(fn)?.get(name)
      const label = functions.length > 1 ? ` in ${fn.name}` : ''
      facts.set(name, [...facts.get(name) ?? [], home
        ? { label: `home${label}`, value: describeHome(home) }
        : { label: `conflicts${label}`, value: String(others.size) }])
    }
  }
  return {
    facts,
    view: {
      kind: 'graph',
      groups: functions.map(({ fn, nodes, neighbors }) => ({
        title: fn.name,
        nodes: [...nodes].map(([name, node]) => {
          const home = homes?.get(fn)?.get(name)
          const base = { node, symbol: name, label: name }
          if (!home) return base
          return {
            ...base,
            mark: home.kind === 'register'
              ? { kind: 'color' as const, index: ALLOCATABLE.indexOf(home.register), name: home.register }
              : { kind: 'spill' as const, name: describeHome(home) },
          }
        }),
        edges: [...neighbors].flatMap(([name, others]) =>
          [...others].filter((other) => name < other).map((other) => [nodes.get(name)!, nodes.get(other)!] as const)),
      })),
    },
  }
}
