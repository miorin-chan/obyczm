import type { NodeId, PassContext, Problem, SymbolId } from '@miorin/obyczm'
import type { Exp, Lambda, Param, Program } from './syntax.ts'

/** What each name means at some point of the program. An inner definition hides an outer one, whatever they define. */
type Scope = ReadonlyMap<string, SymbolId>

/** Gives every binder a name of its own, and rejects names that are unknown or repeated. */
export function resolve(context: PassContext, { main }: Program<string>): Program<SymbolId> {
  const problems: Problem[] = []
  const reject = (where: NodeId, message: string) => { problems.push({ where, message }) }

  const rename = ({ id, name }: Param<string>): Param<SymbolId> => {
    const unique = context.name(name)
    context.refer(id, unique)
    return { id, name: unique }
  }
  const rejectRepeats = (items: readonly Param<string>[]) => {
    items.forEach(({ id, name }, index) => {
      const repeated = items.findIndex((item) => item.name === name) < index
      if (repeated && name !== '_') reject(id, `"${name}" is defined twice.`)
    })
  }
  const inside = (scope: Scope, from: readonly Param<string>[], to: readonly Param<SymbolId>[]): Scope =>
    new Map([...scope, ...from.map(({ name }, index) => [name, to[index]!.name] as const)])

  const lambda = ({ params, body }: Lambda<string>, scope: Scope): Lambda<SymbolId> => {
    rejectRepeats(params)
    const renamed = params.map(rename)
    return { params: renamed, body: expression(body, inside(scope, params, renamed)), captures: null }
  }

  /** Finds out what a name stands for. `expected` says what it should be, if it is nothing at all. */
  const reference = (
    exp: Exp<string> & { readonly kind: 'var' | 'closure' }, scope: Scope, expected: 'variable' | 'function',
  ): Exp<SymbolId> => {
    const name = scope.get(exp.name)
    if (name === undefined) {
      reject(exp.id, `There is no ${expected} "${exp.name}" here.`)
      return { id: exp.id, kind: 'bool', value: false }
    }
    context.refer(exp.id, name)
    return { ...exp, name }
  }

  function expression(exp: Exp<string>, scope: Scope): Exp<SymbolId> {
    switch (exp.kind) {
      case 'int': case 'bool': return exp
      case 'var': case 'closure': return reference(exp, scope, 'variable')
      case 'prim': return { ...exp, args: exp.args.map((arg) => expression(arg, scope)) }
      case 'if':
        return {
          ...exp, test: expression(exp.test, scope), then: expression(exp.then, scope), else: expression(exp.else, scope),
        }
      case 'let': {
        // A variable is not in scope in its own value.
        const value = expression(exp.binding.value, scope)
        const renamed = rename(exp.binding)
        return { ...exp, binding: { ...renamed, value }, body: expression(exp.body, inside(scope, [exp.binding], [renamed])) }
      }
      case 'functions': {
        rejectRepeats(exp.functions)
        const selves = exp.functions.map(rename)
        const inner = inside(scope, exp.functions, selves)
        return {
          ...exp,
          functions: exp.functions.map((def, index) => ({ ...selves[index]!, ...lambda(def, inner) })),
          body: expression(exp.body, inner),
        }
      }
      case 'fun': return { id: exp.id, kind: 'fun', ...lambda(exp, scope) }
      case 'call': {
        const callee = exp.callee.kind === 'var' ? reference(exp.callee, scope, 'function') : expression(exp.callee, scope)
        return { ...exp, callee, args: exp.args.map((arg) => expression(arg, scope)) }
      }
    }
  }

  const resolved = { ...rename(main), ...lambda(main, new Map()) }
  if (problems.length > 0) context.fail(...problems)
  return { main: resolved }
}
