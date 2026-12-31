/**
 * Finds out what each function has to take along, and which functions need a closure.
 *
 * Code that runs where it was defined sees the variables around it; anywhere else, somebody has to bring them. A call by
 * name can pass them like arguments. Whoever calls a value does not know what it needs, so a closure keeps them.
 */

import type { PassContext, SymbolId } from '@miorin/obyczm'
import {
  everyPartOf, mapParts, namedFunctions, partsOf, type Captures, type Exp, type FunctionDef, type Param, type Program,
} from './syntax.ts'

type Term = Exp<SymbolId>
type Def = FunctionDef<SymbolId>
type Functions = ReadonlyMap<SymbolId, Def>
/** A function that leaves the place where it was defined. */
type Lifted = Def | Term & { readonly kind: 'fun' }

/**
 * Finds the functions that cannot be blocks, beyond those that are values. A block runs in place of the expression that
 * defines the function, so a function can be one only if every call wants its result to go where that expression's own
 * result goes.
 */
function findLifted(main: Def, values: Iterable<SymbolId>): ReadonlySet<SymbolId> {
  const lifted = new Set(values)
  // Goals are compared by identity: a new object is a new place for a value to go.
  const walk = (exp: Term, goal: object, homes: ReadonlyMap<SymbolId, object>): void => {
    const inside = (part: Term) => walk(part, {}, homes)
    switch (exp.kind) {
      case 'let': inside(exp.binding.value); walk(exp.body, goal, homes); return
      case 'if': inside(exp.test); walk(exp.then, goal, homes); walk(exp.else, goal, homes); return
      case 'functions': {
        const inner = new Map([...homes, ...exp.functions.map((def) => [def.name, goal] as const)])
        for (const def of exp.functions) walk(def.body, lifted.has(def.name) ? {} : goal, inner)
        walk(exp.body, goal, inner)
        return
      }
      case 'call':
        if (exp.callee.kind === 'var' && (homes.get(exp.callee.name) ?? goal) !== goal) lifted.add(exp.callee.name)
        partsOf(exp).forEach(inside)
        return
      default: partsOf(exp).forEach(inside)
    }
  }
  // Lifting a function moves the calls inside it away, which can force others to be lifted too.
  for (let before = -1; before !== lifted.size;) {
    before = lifted.size
    walk(main.body, {}, new Map())
  }
  return lifted
}

const bindersOf = (exp: Term): readonly Param<SymbolId>[] => {
  switch (exp.kind) {
    case 'let': return [exp.binding]
    case 'fun': return exp.params
    case 'functions': return exp.functions.flatMap((def) => def.params)
    default: return []
  }
}

/** The variables that lifted functions use from around their definitions, including what the functions they name need. */
function findFree(lifted: readonly Lifted[], functions: Functions): ReadonlyMap<Lifted, ReadonlySet<SymbolId>> {
  const scans = lifted.map((fn) => {
    const parts = everyPartOf(fn.body)
    const names = parts.flatMap((exp) => (exp.kind === 'var' ? [exp.name] : []))
    const bound = new Set([...fn.params, ...parts.flatMap(bindersOf)].map(({ name }) => name))
    const free = new Set(names.filter((name) => !functions.has(name) && !bound.has(name)))
    return { fn, bound, free, named: names.flatMap((name) => functions.get(name) ?? []) }
  })
  const found = new Map<Lifted, Set<SymbolId>>(scans.map(({ fn, free }) => [fn, free]))
  for (let changed = true; changed;) {
    changed = false
    for (const { bound, free, named } of scans) {
      const more = named.flatMap((other) => [...found.get(other) ?? []]).filter((name) => !bound.has(name) && !free.has(name))
      for (const name of more) free.add(name)
      changed ||= more.length > 0
    }
  }
  return found
}

const counted = (count: number, noun: string): string => `${count} ${noun}${count === 1 ? '' : 's'}`

/** Writes down what every function takes along, and makes closures of the functions that are values. */
export function makeClosures(context: PassContext, program: Program<SymbolId>): Program<SymbolId> {
  const { main } = program
  const parts = everyPartOf(main.body)
  const functions = namedFunctions(program)

  /** The names in calls that go straight to a function. Anywhere else, the name of a function stands for a value. */
  const called = new Set<Term>()
  for (const exp of parts) {
    const def = exp.kind === 'call' && exp.callee.kind === 'var' && functions.get(exp.callee.name)
    if (!def) continue
    const [takes, passed] = [def.params.length, exp.args.length]
    if (takes === passed) called.add(exp.callee)
    else context.note('arity', `\`${def.name}\` takes ${counted(takes, 'argument')}, but this call passes ${passed}, so it will fail.`, exp.id)
  }
  const isValue = (exp: Term): exp is Term & { readonly kind: 'var' } =>
    exp.kind === 'var' && functions.has(exp.name) && !called.has(exp)
  const values = Map.groupBy(parts.filter(isValue), ({ name }) => name)

  const lifted = findLifted(main, values.keys())
  const free = findFree(parts.flatMap((exp): readonly Lifted[] =>
    (exp.kind === 'fun' ? [exp] : exp.kind === 'functions' ? exp.functions.filter(({ name }) => lifted.has(name)) : [])), functions)
  const capturesOf = (fn: Lifted): Captures<SymbolId> | null => {
    const names = free.get(fn)
    return names ? { id: context.fresh(fn.id), names: [...names] } : null
  }

  /** A phrase about the variables that a function takes along, or nothing if there are none. */
  const about = (fn: Lifted, phrase: (names: string) => string): string => {
    const names = [...free.get(fn)!].map((name) => `\`${name}\``)
    return names.length === 0 ? '' : ` ${phrase(names.join(', '))}`
  }
  const keeping = (fn: Lifted): string => about(fn, (names) => `that keeps ${names}`)
  const explain = (def: Def) => {
    const [use] = values.get(def.name) ?? []
    if (use) {
      context.applied('closure', `\`${def.name}\` is used as a value, so it needs a closure${keeping(def)}.`, def.id, use.id)
    } else if (lifted.has(def.name)) {
      context.applied('lift', `Some call of \`${def.name}\` needs its result to continue, so it becomes a function of its own. `
        + `Every call uses its name${about(def, (names) => `and can pass ${names} along`)}, so it needs no closure.`, def.id)
    } else {
      context.applied('block', `Every call of \`${def.name}\` is a tail call, so it becomes a block and needs no closure.`, def.id)
    }
  }

  const rewrite = (exp: Term): Term => {
    if (isValue(exp)) return { id: context.fresh(exp.id), kind: 'closure', name: exp.name }
    if (exp.kind === 'functions') {
      exp.functions.forEach(explain)
      return mapParts({ ...exp, functions: exp.functions.map((def) => ({ ...def, captures: capturesOf(def) })) }, rewrite)
    }
    if (exp.kind !== 'fun') return mapParts(exp, rewrite)
    const id = context.fresh(exp.id)
    context.applied('closure', `This function has no name that a call could use, so it needs a closure${keeping(exp)}.`, exp.id, id)
    return mapParts({ ...exp, id, captures: capturesOf(exp) }, rewrite)
  }
  return { main: { ...main, body: rewrite(main.body) } }
}
