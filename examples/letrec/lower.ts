import { nonEmpty, type NodeId, type PassContext, type SymbolId } from '@miorin/obyczm'
import {
  literal, use, type Block, type Call, type End, type Fn, type Instr, type Op, type Operand, type Ssa,
} from './ssa.ts'
import { everyPartOf, namedFunctions, type Exp, type FunctionDef, type Param, type Program } from './syntax.ts'
import { operandDemand, TESTED, type Failure } from './value.ts'

type Def = FunctionDef<SymbolId>

/** Where the value of an expression goes: out of the function, or to a block that waits for it. */
type Goal = { readonly kind: 'return' } | { readonly kind: 'join'; readonly label: SymbolId }

const RETURN: Goal = { kind: 'return' }

/** The variables that a function takes along. They are its first parameters, wherever it is called. */
const takenBy = ({ name, captures }: Def): readonly SymbolId[] => {
  if (!captures) throw new Error(`"${name}" is a block, so only its own function can go there`)
  return captures.names
}

/**
 * Turns nested expressions into blocks. The walk carries the goal of the current expression along, so conditionals in
 * tail position end in a return each, and all others meet again in a join block.
 */
export function lower(context: PassContext, program: Program<SymbolId>): Ssa {
  const { fresh, name: freshName } = context
  const { main } = program
  const functions = namedFunctions(program)
  // Without closures there is nothing that could not be compared.
  const hasClosures = everyPartOf(main.body).some(({ kind }) => kind === 'closure' || kind === 'fun')
  const waiting: Def[] = []

  const lowerFunction = (def: Def): Fn => {
    const blocks: Block[] = []
    let open: { readonly id: NodeId; readonly label: SymbolId; readonly params: readonly Param<SymbolId>[]; readonly body: Instr[] }
    const start = (id: NodeId, label: SymbolId, params: readonly Param<SymbolId>[]) => { open = { id, label, params, body: [] } }
    const finish = (end: End) => { blocks.push({ ...open, end }) }
    const emit = (instr: Instr) => { open.body.push(instr) }

    const define = (from: NodeId, op: Op, name = freshName('t')): Operand => {
      emit({ id: fresh(from), kind: 'let', name, op })
      return use(name)
    }
    const check = (demand: Failure, exp: Exp<SymbolId>, ...args: readonly Operand[]) => {
      emit({ id: fresh(exp.id), kind: 'check', demand, args })
    }
    const deliver = (goal: Goal, value: Operand, from: NodeId) => finish(goal.kind === 'return'
      ? { id: fresh(from), kind: 'return', args: [value] }
      : { id: fresh(from), kind: 'jump', to: { label: goal.label, args: [value] } })
    const close = (from: NodeId, def: Def, name?: SymbolId): Operand =>
      define(from, { kind: 'closure', callee: def.name, arity: def.params.length, args: takenBy(def).map(use) }, name)
    /** The function that a call goes straight to. Anywhere else, the name of a function has become a closure. */
    const calledBy = ({ callee }: Exp<SymbolId> & { readonly kind: 'call' }): Def | undefined =>
      (callee.kind === 'var' ? functions.get(callee.name) : undefined)
    const call = (exp: Exp<SymbolId> & { readonly kind: 'call' }): Call => {
      const def = calledBy(exp)
      if (def) {
        const values = exp.args.map((arg) => value(arg))
        return { kind: 'call', callee: def.name, args: [...takenBy(def).map(use), ...values] }
      }
      const closure = value(exp.callee)
      const values = exp.args.map((arg) => value(arg))
      check('function', exp.callee, closure)
      check('arity', exp, closure, literal(BigInt(values.length)))
      return { kind: 'apply', args: [closure, ...values] }
    }

    /** Lowers an expression whose value the code right after it needs. */
    function value(exp: Exp<SymbolId>, name?: SymbolId): Operand {
      switch (exp.kind) {
        case 'int': case 'bool': case 'var': {
          const operand = exp.kind === 'var' ? use(exp.name) : literal(exp.value)
          return name === undefined ? operand : define(exp.id, { kind: 'copy', args: [operand] }, name)
        }
        case 'prim': return primitive(exp, name)
        case 'closure': return close(exp.id, functions.get(exp.name)!, name)
        case 'fun': {
          const def: Def = { ...exp, name: freshName('lambda') }
          waiting.push(def)
          return close(exp.id, def, name)
        }
        case 'call': return define(exp.id, call(exp), name)
        case 'let':
          value(exp.binding.value, exp.binding.name)
          return value(exp.body, name)
        case 'if': case 'functions': {
          const label = freshName('join')
          const result = name ?? freshName('t')
          tail(exp, { kind: 'join', label })
          start(fresh(exp.id), label, [{ id: fresh(exp.id), name: result }])
          return use(result)
        }
      }
    }

    function primitive(exp: Exp<SymbolId> & { readonly kind: 'prim' }, name?: SymbolId): Operand {
      const { prim } = exp
      const args: readonly Operand[] = exp.args.map((arg) => value(arg))
      const [first, second, third] = args as readonly [Operand, Operand, Operand]
      const [firstExp, secondExp] = exp.args as readonly [Exp<SymbolId>, Exp<SymbolId>]
      switch (prim.kind) {
        case 'infix': {
          const demand = operandDemand(prim.symbol)
          if (demand !== 'comparable' || hasClosures) { check(demand, firstExp, first); check(demand, secondExp, second) }
          return define(exp.id, { kind: 'infix', symbol: prim.symbol, args: [first, second] }, name)
        }
        case 'array': return define(exp.id, { kind: 'array', args }, name)
        case 'get': case 'set': {
          check('array', firstExp, first)
          check('int', secondExp, second)
          check('bounds', exp, first, second)
          if (prim.kind === 'get') return define(exp.id, { kind: 'get', args: [first, second] }, name)
          emit({ id: fresh(exp.id), kind: 'set', args: [first, second, third] })
          return name === undefined ? third : define(exp.id, { kind: 'copy', args: [third] }, name)
        }
        case 'builtin':
          switch (prim.name) {
            case 'not':
              check('bool', firstExp, first)
              return define(exp.id, { kind: 'not', args: [first] }, name)
            case 'isInt': case 'isBool': case 'isArray': case 'isFunction':
              return define(exp.id, { kind: 'is', type: TESTED[prim.name]!, args: [first] }, name)
            case 'length':
              check('array', firstExp, first)
              return define(exp.id, { kind: 'length', args: [first] }, name)
            case 'zeros':
              check('int', firstExp, first)
              check('length', exp, first)
              return define(exp.id, { kind: 'alloc', args: [first] }, name)
            case 'print': return define(exp.id, { kind: 'print', args: [first] }, name)
          }
      }
    }

    /** Lowers an expression that ends the current block by sending its value to the goal. */
    function tail(exp: Exp<SymbolId>, goal: Goal): void {
      switch (exp.kind) {
        case 'int': case 'bool': case 'var': case 'prim': case 'closure': case 'fun': deliver(goal, value(exp), exp.id); return
        case 'let':
          value(exp.binding.value, exp.binding.name)
          tail(exp.body, goal)
          return
        case 'if': {
          const test = value(exp.test)
          check('bool', exp.test, test)
          const [then, otherwise] = [freshName('yes'), freshName('no')]
          finish({ id: fresh(exp.id), kind: 'branch', test, then: { label: then, args: [] }, else: { label: otherwise, args: [] } })
          start(fresh(exp.then.id), then, [])
          tail(exp.then, goal)
          start(fresh(exp.else.id), otherwise, [])
          tail(exp.else, goal)
          return
        }
        case 'call': {
          const def = calledBy(exp)
          if (def && !def.captures) {
            finish({ id: fresh(exp.id), kind: 'jump', to: { label: def.name, args: exp.args.map((arg) => value(arg)) } })
          } else if (goal.kind === 'return') {
            finish({ id: fresh(exp.id), kind: 'tail', call: call(exp) })
          } else deliver(goal, value(exp), exp.id)
          return
        }
        case 'functions': {
          tail(exp.body, goal)
          for (const local of exp.functions) {
            if (local.captures) { waiting.push(local); continue }
            start(fresh(local.id), local.name, local.params.map((item) => ({ id: fresh(item.id), name: item.name })))
            tail(local.body, goal)
          }
        }
      }
    }

    start(fresh(def.id), def.name, [])
    tail(def.body, RETURN)
    const { captures } = def
    return {
      id: fresh(def.id),
      name: def.name,
      params: [
        ...(captures ? captures.names.map((name) => ({ id: fresh(captures.id), name })) : []),
        ...def.params.map((item) => ({ id: fresh(item.id), name: item.name })),
      ],
      blocks: nonEmpty(blocks),
    }
  }

  const lowered = [lowerFunction(main)]
  for (let next = waiting.shift(); next; next = waiting.shift()) lowered.push(lowerFunction(next))
  return { functions: nonEmpty(lowered) }
}
