import { execute, type Evaluation, type Machine, type SymbolId } from '@miorin/obyczm'
import { namedFunctions, type Exp, type Lambda, type Primitive, type Program } from './syntax.ts'
import {
  allocate, allocateClosure, allocateItems, applyInfix, checkArity, checkBounds, checkKind, checkLength, kindOf,
  operandDemand, readInput, showValue, TESTED, type FunctionValue, type Value,
} from './value.ts'

/** Values by name, innermost first. */
type Env = null | { readonly name: SymbolId; readonly value: Value; readonly next: Env }

/** A function together with everything that it sees. */
interface Closure extends FunctionValue {
  readonly lambda: Lambda<SymbolId>
  /** For named functions this is set after creation, because those of one group see each other. */
  env: Env
}

type State = { readonly exp: Exp<SymbolId>; readonly env: Env } | { readonly value: Value }

/** Runs a program directly on its syntax. The stack is explicit, so deep recursion cannot overflow the host's. */
export const runProgram = (program: Program<SymbolId>, input: string, fuel: number): Evaluation =>
  execute(fuel, (machine) => {
    const { main } = program
    const functions = namedFunctions(program)
    const stack: ((value: Value) => State)[] = []

    const bind = (env: Env, name: SymbolId, value: Value): Env => ({ name, value, next: env })
    const find = (env: Env, name: SymbolId): Value => {
      for (let item = env; item; item = item.next) if (item.name === name) return item.value
      throw new Error(`"${name}" is not bound`)
    }
    /** What a function takes along is all that it sees. As long as nobody knows what that is, it sees everything. */
    const close = (lambda: Lambda<SymbolId>, env: Env): Closure => {
      const taken = lambda.captures?.names.reduce<Env>((next, name) => bind(next, name, find(env, name)), null)
      return { lambda, arity: lambda.params.length, env: taken === undefined ? env : taken }
    }
    const valueOf = (name: SymbolId, env: Env): Value => {
      const lambda = functions.get(name)
      return lambda?.captures ? close(lambda, env) : find(env, name)
    }

    const all = (exps: readonly Exp<SymbolId>[], env: Env, done: (values: readonly Value[]) => State): State => {
      const values: Value[] = []
      const next = (): State => {
        if (values.length === exps.length) return done(values)
        stack.push((value) => { values.push(value); return next() })
        return { exp: exps[values.length]!, env }
      }
      return next()
    }

    const step = (exp: Exp<SymbolId>, env: Env): State => {
      switch (exp.kind) {
        case 'int': case 'bool': return { value: exp.value }
        case 'var': return { value: valueOf(exp.name, env) }
        case 'closure': case 'fun': {
          const value = exp.kind === 'fun' ? close(exp, env) : valueOf(exp.name, env) as Closure
          if (value.lambda.captures) allocateClosure(machine, value.lambda.captures.names.length)
          return { value }
        }
        case 'prim': return all(exp.args, env, (args) => ({ value: applyPrimitive(machine, exp.prim, args) }))
        case 'if':
          return all([exp.test], env, ([test]) => {
            checkKind(machine, 'bool', test!)
            return { exp: test ? exp.then : exp.else, env }
          })
        case 'let': {
          const { name, value } = exp.binding
          return all([value], env, ([bound]) => ({ exp: exp.body, env: bind(env, name, bound!) }))
        }
        case 'functions': {
          const closures = exp.functions.filter(({ captures }) => !captures).map((def) => ({ name: def.name, value: close(def, env) }))
          const inner = closures.reduce<Env>((next, { name, value }) => bind(next, name, value), env)
          for (const { value } of closures) value.env = inner
          return { exp: exp.body, env: inner }
        }
        case 'call':
          return all([exp.callee, ...exp.args], env, ([callee, ...args]) => {
            checkKind(machine, 'function', callee!)
            checkArity(machine, callee!, args.length)
            const { lambda, env: seen } = callee as Closure
            return { exp: lambda.body, env: lambda.params.reduce((next, { name }, index) => bind(next, name, args[index]!), seen) }
          })
      }
    }

    let state: State = { exp: main.body, env: bind(null, main.params[0]!.name, readInput(machine, input)) }
    for (;;) {
      if ('value' in state) {
        const resume = stack.pop()
        if (!resume) return showValue(state.value)
        state = resume(state.value)
      } else {
        machine.step()
        state = step(state.exp, state.env)
      }
    }
  })

/** Checks operands from left to right, then applies the primitive. */
function applyPrimitive(machine: Machine, prim: Primitive, args: readonly Value[]): Value {
  const [first, second, third] = args as readonly [Value, Value, Value]
  switch (prim.kind) {
    case 'infix': {
      const demand = operandDemand(prim.symbol)
      checkKind(machine, demand, first)
      checkKind(machine, demand, second)
      return applyInfix(prim.symbol, first, second)
    }
    case 'array': return allocateItems(machine, args)
    case 'get': case 'set':
      checkKind(machine, 'array', first)
      checkKind(machine, 'int', second)
      checkBounds(machine, first, second)
      return prim.kind === 'get' ? (first as Value[])[Number(second)]! : ((first as Value[])[Number(second)] = third)
    case 'builtin':
      switch (prim.name) {
        case 'not': checkKind(machine, 'bool', first); return !first
        case 'isInt': case 'isBool': case 'isArray': case 'isFunction': return kindOf(first) === TESTED[prim.name]
        case 'length': checkKind(machine, 'array', first); return BigInt((first as Value[]).length)
        case 'zeros':
          checkKind(machine, 'int', first)
          checkLength(machine, first)
          return allocate(machine, first)
        case 'print': machine.print(showValue(first)); return first
      }
  }
}
