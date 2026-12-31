/** Random programs: well formed, mostly free of runtime errors, and rich in functions, which are often values. */

import type { Random } from '../../../test/support/random.mts'
import { INT_MAX, INT_MIN } from '../syntax.ts'

type Type = 'int' | 'bool' | 'array' | FunctionType

interface FunctionType {
  readonly params: readonly Type[]
  readonly result: Type
}

/** Everything that has a name. Functions are among the variables, because they share one namespace. */
type Scope = readonly { readonly name: string; readonly type: Type }[]

const isSame = (a: Type, b: Type): boolean => JSON.stringify(a) === JSON.stringify(b)
const extend = (scope: Scope, more: Scope): Scope =>
  [...scope.filter((item) => !more.some((own) => own.name === item.name)), ...more]

export function randomProgram(random: Random): string {
  let count = 0
  const fresh = (base: string) => (random.chance(0.15) ? base : `${base}${++count}`)
  const several = <Item,>(length: number, item: (index: number) => Item) => Array.from({ length }, (_, index) => item(index))

  const anyType = (depth: number): Type => {
    if (depth <= 0 || random.chance(0.6)) return random.pick<Type>(['int', 'int', 'int', 'bool', 'array'])
    return functionTo(random.chance(0.7) ? 'int' : anyType(depth - 1), depth)
  }
  const functionTo = (result: Type, depth: number): FunctionType =>
    ({ result, params: several(random.below(random.chance(0.12) ? 9 : 3), (index) => (index === 0 ? 'int' : anyType(depth - 1))) })

  const variable = (scope: Scope, type: Type): string | null => {
    const candidates = scope.filter((item) => isSame(item.type, type))
    return candidates.length > 0 ? random.pick(candidates).name : null
  }

  /** Whatever this writes can be an argument, so it fits anywhere. */
  const expression = (type: Type, scope: Scope, depth: number): string => {
    if (random.chance(0.02)) return leaf(random.pick(['int', 'bool', 'array', functionTo('int', 1)]), scope)
    if (depth <= 0) return leaf(type, scope)
    const again = (inner: Type, from = scope) => expression(inner, from, depth - 1)
    const shared: (() => string)[] = [
      () => `(if ${again('bool')} then ${again(type)} else ${again(type)})`,
      () => {
        const [name, bound] = [fresh(random.pick(['x', 'y', 'z', 'f'])), anyType(2)]
        return `(let ${name} = ${again(bound)} in ${again(type, extend(scope, [{ name, type: bound }]))})`
      },
      () => leaf(type, scope),
      () => functions(type, scope, depth),
      () => call(type, scope, depth),
    ]
    const own = typeof type === 'object' ? ownOfFunction(type, scope, depth) : ownOf[type](scope, depth)
    return random.pick([...shared, ...own, ...own])()
  }

  const ownOfFunction = (type: FunctionType, scope: Scope, depth: number): readonly (() => string)[] => [
    () => lambda(type, scope, depth),
    () => lambda(type, scope, depth),
    () => `(print ${expression(type, scope, depth - 1)})`,
    () => `[${expression(type, scope, depth - 1)}, ${leaf(type, scope)}].[${random.below(2)}]`,
  ]
  const ownOf: Readonly<Record<'int' | 'bool' | 'array', (scope: Scope, depth: number) => readonly (() => string)[]>> = {
    int: (scope, depth) => [
      () => `(${expression('int', scope, depth - 1)} ${random.pick(['+', '-', '*'])} ${expression('int', scope, depth - 1)})`,
      () => `(print ${expression('int', scope, depth - 1)})`,
      () => `(length ${expression('array', scope, depth - 1)})`,
      () => functions('int', scope, depth),
      () => call('int', scope, depth),
      () => read(scope) ?? leaf('int', scope),
      () => read(scope) ?? leaf('int', scope),
      () => `${expression('array', scope, depth - 1)}.[${random.below(3)}]`,
      () => {
        const array = variable(scope, 'array')
        if (!array) return leaf('int', scope)
        const index = random.below(3)
        return `((${array}.[${index}] + (${array}.[${random.below(3)}] <- ${expression('int', scope, depth - 1)})) - ${array}.[${index}])`
      },
    ],
    bool: (scope, depth) => {
      const again = (type: Type) => expression(type, scope, depth - 1)
      return [
        () => `(${again('int')} ${random.pick(['<', '<=', '>', '>='])} ${again('int')})`,
        () => `(${again(random.pick(['int', 'bool']))} ${random.pick(['==', '!='])} ${again('int')})`,
        () => `(${again('bool')} ${random.pick(['&&', '||'])} ${again('bool')})`,
        () => `(not ${again('bool')})`,
        () => `(${random.pick(['isInt', 'isBool', 'isArray', 'isFunction'])} ${again(anyType(1))})`,
      ]
    },
    array: (scope, depth) => {
      const again = (type: Type) => expression(type, scope, depth - 1)
      return [
        () => `[${again('int')}, ${again('int')}, ${again(random.chance(0.1) ? anyType(1) : 'int')}]`,
        () => `(zeros ${2 + random.below(3)})`,
        () => {
          const array = variable(scope, 'array')
          return array ? `(let _ = ${array}.[${random.below(3)}] <- ${again('int')} in ${array})` : leaf('array', scope)
        },
      ]
    },
  }

  const leaf = (type: Type, scope: Scope): string => {
    const name = random.chance(0.75) ? variable(scope, type) : null
    if (name) return name
    switch (type) {
      case 'int': return random.pick(['0', '1', '2', '3', '5', '7', '(-1)', String(INT_MAX), `(${INT_MIN})`])
      case 'bool': return random.pick(['true', 'false'])
      case 'array': return `[${random.below(4)}, ${random.below(4)}, ${random.below(9)}]`
      default: return lambda(type, scope, 0)
    }
  }

  const read = (scope: Scope): string | null => {
    const array = variable(scope, 'array')
    return array && `${array}.[${random.below(3)}]`
  }

  const lambda = ({ params, result }: FunctionType, scope: Scope, depth: number): string => {
    const names = params.map((type, index) => ({ name: fresh(`q${index}`), type }))
    return `(fun ${names.map(({ name }) => name).join(' ') || '()'} -> ${expression(result, extend(scope, names), depth - 1)})`
  }

  /** Calls count down with their first argument, so that recursion usually ends. A few pass one argument too many. */
  const applied = (callee: string, { params }: FunctionType, first: string, scope: Scope, depth: number): string => {
    const args = params.map((type, index) => (index === 0 ? first : expression(type, scope, depth - 2)))
    if (random.chance(0.01)) args.push('0')
    return `(${callee} ${args.join(' ') || '()'})`
  }

  /** A call of something with a name, or of a function made on the spot. */
  const call = (result: Type, scope: Scope, depth: number): string => {
    const first = String(random.below(6))
    const known = scope.flatMap(({ name, type }) => (typeof type === 'object' && isSame(type.result, result) ? [{ name, type }] : []))
    if (known.length > 0 && random.chance(0.8)) {
      const { name, type } = random.pick(known)
      return applied(name, type, first, scope, depth)
    }
    const type = functionTo(result, 1)
    return applied(expression(type, scope, depth - 1), type, first, scope, depth)
  }

  /** One or two functions that may call each other, in tail position or not. */
  const functions = (result: Type, scope: Scope, depth: number): string => {
    const group = several(1 + random.below(2), () => {
      const more = several(random.below(random.chance(0.12) ? 8 : 3), () => anyType(1))
      return { name: fresh('f'), type: { params: ['int' as const, ...more], result: random.chance(0.8) ? 'int' as const : anyType(1) } }
    }).filter((item, index, all) => all.findIndex((other) => other.name === item.name) === index)
    const inner = extend(scope, group)
    const definitions = group.map(({ name, type }) => {
      const params = type.params.map((param, index) => ({ name: `p${index}`, type: param }))
      const own = extend(inner, params)
      const next = random.pick(group.filter((item) => isSame(item.type.result, type.result)))
      const again = applied(next.name, next.type, '(p0 - 1)', own, depth)
      const end = () => random.pick([() => expression(type.result, own, depth - 1), () => call(type.result, own, depth - 1)])()
      const step = random.pick([again, again, type.result === 'int' ? `(${again} + ${expression('int', own, depth - 2)})` : again, end()])
      return `${name} ${params.map((param) => param.name).join(' ')} = if p0 <= 0 then ${end()} else ${step}`
    })
    return `(let rec ${definitions.join(' and ')} in ${expression(result, inner, depth - 1)})`
  }

  // The inputs keep constant folding from computing the whole program.
  const scope: Scope = [
    { name: 'a', type: 'array' }, { name: 'u', type: 'int' }, { name: 'v', type: 'int' }, { name: 'w', type: 'int' },
  ]
  const body = expression(random.pick<Type>(['int', 'int', 'bool', 'array']), scope, 4 + random.below(3))
  return `let main a = let u = a.[0] in let v = a.[1] in let w = a.[2] in ${body}`
}
