import { nonEmpty, type PassContext, type SymbolId } from '@miorin/obyczm'
import { flowOf, type Flow } from '../flow.ts'
import {
  callOf, literal, mapFunctions, passedBy, targetsOf, type Block, type Call, type Fn, type Instr, type Op, type Operand,
  type Ssa,
} from '../ssa.ts'
import { ACCEPTED, isKindDemand, kindOf, KIND_NAMES, KINDS, operandDemand, type Kind, type KindDemand } from '../value.ts'

/** The kinds a value may still have. The empty set belongs to code that never runs. */
export type Kinds = ReadonlySet<Kind>

const ANY: Kinds = new Set(KINDS)
const NONE: Kinds = new Set()
const only = (kind: Kind): Kinds => new Set([kind])
const accepted = (demand: KindDemand): Kinds => new Set(ACCEPTED[demand])

/** What is known about each variable at one point of the program. */
type State = ReadonlyMap<SymbolId, Kinds>

/** What is known about each function across all of its calls. */
interface Summary {
  readonly params: readonly Kinds[]
  readonly result: Kinds
}

/** A function by its name, or all that closures with so many missing arguments can stand for. */
type Callee = SymbolId | number

export interface KindAnalysis {
  /** What is known about a variable once its definition ran. */
  readonly atDefinition: (fn: Fn) => ReadonlyMap<SymbolId, Kinds>
  readonly before: (block: Block) => State
  readonly after: (state: State, instr: Instr) => State
}

/** Finds out which kinds every variable can have, following checks along paths and values through calls. */
export function analyzeKinds(program: Ssa): KindAnalysis {
  // Everything starts out as "never happens" and only grows, so the first state that stops changing is the answer.
  const summaries = new Map<Callee, Summary>(program.functions.map((fn, index) =>
    [fn.name, { params: fn.params.map(() => (index === 0 ? only('array') : NONE)), result: NONE }]))
  const summaryOf = (callee: Callee): Summary =>
    summaries.get(callee) ?? { params: Array.from({ length: callee as number }, () => NONE), result: NONE }
  const entries = new Map<Block, State>()
  let changed = true

  const grow = (callee: Callee, params: readonly Kinds[], result: Kinds) => {
    const old = summaryOf(callee)
    const next = {
      params: old.params.map((kinds, index) => kinds.union(params[index] ?? NONE)), result: old.result.union(result),
    }
    if (next.result.size === old.result.size && next.params.every((kinds, i) => kinds.size === old.params[i]!.size)) return
    summaries.set(callee, next)
    changed = true
  }
  const calleeOf = (call: Call): Callee => (call.kind === 'call' ? call.callee : passedBy(call).length)

  const kindsOf = (state: State, operand: Operand): Kinds =>
    operand.kind === 'const' ? only(kindOf(operand.value)) : state.get(operand.name) ?? NONE

  const resultOf = (state: State, op: Op): Kinds => {
    switch (op.kind) {
      case 'copy': case 'print': return kindsOf(state, op.args[0])
      case 'infix': return only(operandDemand(op.symbol) === 'int' && '+-*'.includes(op.symbol) ? 'int' : 'bool')
      case 'not': case 'is': return only('bool')
      case 'length': return only('int')
      case 'array': case 'alloc': return only('array')
      case 'closure': return only('function')
      case 'get': return ANY
      case 'call': case 'apply': return summaryOf(calleeOf(op)).result
    }
  }
  const enterCall = (state: State, call: Call) =>
    grow(calleeOf(call), passedBy(call).map((arg) => kindsOf(state, arg)), NONE)

  const after = (state: State, instr: Instr): State => {
    if (instr.kind === 'let') return new Map([...state, [instr.name, resultOf(state, instr.op)]])
    const [first] = instr.args
    if (instr.kind !== 'check' || first?.kind !== 'var' || !isKindDemand(instr.demand)) return state
    return new Map([...state, [first.name, kindsOf(state, first).intersection(accepted(instr.demand))]])
  }

  const visit = (fn: Fn, flow: Flow) => {
    const exits = new Map<Block, State>()
    const enter = (block: Block): State | null => {
      if (block === fn.blocks[0]) {
        return new Map(fn.params.map((param, index) => [param.name, summaries.get(fn.name)!.params[index]!]))
      }
      const from = [...new Set(flow.predecessors(block.label))].flatMap((item) => {
        const state = exits.get(item)
        return state ? [{ item, state }] : []
      })
      const [first, ...rest] = from
      if (!first) return null
      const shared = [...first.state].flatMap(([name, kinds]): [SymbolId, Kinds][] =>
        rest.every(({ state }) => state.has(name))
          ? [[name, rest.reduce((sum, { state }) => sum.union(state.get(name)!), kinds)]]
          : [])
      const params = block.params.map((param, index): [SymbolId, Kinds] => [param.name, from
        .flatMap(({ item, state }) => targetsOf(item.end)
          .filter((target) => target.label === block.label)
          .map((target) => kindsOf(state, target.args[index]!)))
        .reduce((sum, kinds) => sum.union(kinds), NONE)])
      return new Map([...shared, ...params])
    }

    for (let stable = false; !stable;) {
      stable = true
      for (const block of flow.order) {
        const entry = enter(block)
        const old = entries.get(block)
        if (!entry || (exits.has(block) && old && sameState(entry, old))) continue
        stable = false
        entries.set(block, entry)
        const exit = block.body.reduce((state, instr) => {
          const call = callOf(instr)
          if (call) enterCall(state, call)
          if (instr.kind === 'let' && instr.op.kind === 'closure') {
            // Any call through a closure with as many missing arguments may arrive at this function.
            const { callee, arity, args } = instr.op
            grow(callee, [...args.map((arg) => kindsOf(state, arg)), ...summaryOf(arity).params], NONE)
            grow(arity, [], summaryOf(callee).result)
          }
          return after(state, instr)
        }, entry)
        exits.set(block, exit)
        const { end } = block
        if (end.kind === 'return') grow(fn.name, [], kindsOf(exit, end.args[0]))
        if (end.kind === 'tail') {
          enterCall(exit, end.call)
          grow(fn.name, [], summaryOf(calleeOf(end.call)).result)
        }
      }
    }
  }

  const flows = program.functions.map((fn) => [fn, flowOf(fn)] as const)
  while (changed) {
    changed = false
    for (const [fn, flow] of flows) visit(fn, flow)
  }

  return {
    before: (block) => entries.get(block) ?? new Map(),
    after,
    atDefinition: (fn) => new Map([
      ...fn.params.map((param, index) => [param.name, summaries.get(fn.name)!.params[index]!] as const),
      ...fn.blocks.flatMap((block) => {
        const entry = entries.get(block) ?? new Map<SymbolId, Kinds>()
        let state: State = entry
        return [
          ...block.params.map((param) => [param.name, entry.get(param.name) ?? NONE] as const),
          ...block.body.flatMap((instr) => {
            state = after(state, instr)
            return instr.kind === 'let' ? [[instr.name, state.get(instr.name)!] as const] : []
          }),
        ]
      }),
    ]),
  }
}

const sameState = (a: State, b: State): boolean =>
  a.size === b.size && [...a].every(([name, kinds]) => b.get(name)?.size === kinds.size)

export const describeKinds = (kinds: Kinds): string => {
  const missing = KINDS.filter((kind) => !kinds.has(kind)).map((kind) => KIND_NAMES[kind])
  if (missing.length === 0) return 'anything'
  if (missing.length === 1) return `anything but ${missing[0]}`
  if (kinds.size === 0) return 'nothing'
  return KINDS.filter((kind) => kinds.has(kind)).map((kind) => KIND_NAMES[kind]).join(' or ')
}

/** Removes checks that the kinds of their operands already guarantee, and answers type tests the same way. */
export function removeChecks(context: PassContext, program: Ssa): Ssa {
  const analysis = analyzeKinds(program)
  return mapFunctions(program, (fn) => {
    const blocks = fn.blocks.map((block): Block => {
      let state = analysis.before(block)
      const body = block.body.flatMap((instr): readonly Instr[] => {
        const kinds = (operand: Operand): Kinds =>
          operand.kind === 'const' ? only(kindOf(operand.value)) : state.get(operand.name) ?? NONE
        const visited = visit(context, instr, kinds)
        state = analysis.after(state, instr)
        return visited
      })
      const same = body.length === block.body.length && body.every((instr, index) => instr === block.body[index])
      return same ? block : { ...block, body }
    })
    return blocks.every((block, index) => block === fn.blocks[index]) ? fn : { ...fn, blocks: nonEmpty(blocks) }
  })
}

function visit(context: PassContext, instr: Instr, kindsOf: (operand: Operand) => Kinds): readonly Instr[] {
  if (instr.kind === 'let' && instr.op.kind === 'is') {
    const [operand] = instr.op.args
    const kinds = kindsOf(operand)
    const answer = kinds.isSubsetOf(only(instr.op.type)) ? true : kinds.has(instr.op.type) ? null : false
    if (answer === null || kinds.size === 0) return [instr]
    const next: Instr = { ...instr, id: context.fresh(instr.id), op: { kind: 'copy', args: [literal(answer)] } }
    context.applied('test', `The operand is always ${describeKinds(kinds)}, so the answer is ${answer}.`, instr.id, next.id)
    return [next]
  }
  if (instr.kind !== 'check' || !isKindDemand(instr.demand)) return [instr]
  const [operand] = instr.args
  const kinds = kindsOf(operand!)
  const name = operand!.kind === 'var' ? `\`${operand!.name}\`` : 'This constant'
  if (kinds.size === 0) return [instr]
  if (kinds.isSubsetOf(accepted(instr.demand))) {
    const what = instr.demand === 'comparable' ? 'never a function' : `always ${KIND_NAMES[instr.demand]}`
    context.applied('check', `${name} is ${what} here.`, instr.id)
    return []
  }
  if (kinds.isDisjointFrom(accepted(instr.demand))) {
    context.note('check', `${name} is ${describeKinds(kinds)}, so this check always fails.`, instr.id)
  } else {
    context.missed('check', `${name} may be ${describeKinds(kinds)} here, so the check stays.`, instr.id)
  }
  return [instr]
}
