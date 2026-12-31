/** The surface language: expressions, arrays, and functions, which are values like all others. */

import {
  at, constant, Cursor, doc, group, join, keyword, line, list, nest, newline, operator, token,
  type Doc, type Lexicon, type NodeId, type PassContext, type Position, type SourceText, type SymbolId,
} from '@miorin/obyczm'

export const COMPARISONS = ['<', '<=', '>', '>=', '==', '!='] as const
export type Comparison = (typeof COMPARISONS)[number]
export type Infix = '+' | '-' | '*' | '&&' | '||' | Comparison
/** Operations written like a call. `print` is the only one with an effect besides array allocation. */
export const BUILTINS = ['not', 'isInt', 'isBool', 'isArray', 'isFunction', 'zeros', 'length', 'print'] as const
export type Builtin = (typeof BUILTINS)[number]

export type Primitive =
  | { readonly kind: 'infix'; readonly symbol: Infix }
  | { readonly kind: 'builtin'; readonly name: Builtin }
  | { readonly kind: 'array' }
  | { readonly kind: 'get' }
  | { readonly kind: 'set' }

/** `Name` is the text of a name before resolution, and a unique symbol after it. */
export type Exp<Name> = { readonly id: NodeId } & (
  | { readonly kind: 'int'; readonly value: bigint }
  | { readonly kind: 'bool'; readonly value: boolean }
  | { readonly kind: 'var'; readonly name: Name }
  | { readonly kind: 'prim'; readonly prim: Primitive; readonly args: readonly Exp<Name>[] }
  | { readonly kind: 'let'; readonly binding: Binding<Name>; readonly body: Exp<Name> }
  | { readonly kind: 'if'; readonly test: Exp<Name>; readonly then: Exp<Name>; readonly else: Exp<Name> }
  | { readonly kind: 'functions'; readonly functions: readonly FunctionDef<Name>[]; readonly body: Exp<Name> }
  | { readonly kind: 'fun' } & Lambda<Name>
  | { readonly kind: 'call'; readonly callee: Exp<Name>; readonly args: readonly Exp<Name>[] }
  /** Makes a closure of a named function. Only the pass `closures` writes this, in place of the bare name. */
  | { readonly kind: 'closure'; readonly name: Name }
)

export interface Param<Name> {
  readonly id: NodeId
  readonly name: Name
}

export interface Binding<Name> extends Param<Name> {
  readonly value: Exp<Name>
}

/** What all functions have, with or without a name. */
export interface Lambda<Name> {
  readonly params: readonly Param<Name>[]
  readonly body: Exp<Name>
  /**
   * What the function takes along to wherever it is called, once the pass `closures` has found out. `null` means that it
   * stays in place, as a block of the function around it.
   */
  readonly captures: Captures<Name> | null
}

/** Variables from around a function that it needs wherever it is called. */
export interface Captures<Name> {
  readonly id: NodeId
  readonly names: readonly Name[]
}

export interface FunctionDef<Name> extends Param<Name>, Lambda<Name> {}

export interface Program<Name> {
  readonly main: FunctionDef<Name>
}

/** Integers keep one bit of a 64-bit word for their tag. */
export const INT_MIN = -(2n ** 62n)
export const INT_MAX = 2n ** 62n - 1n

// --- Reading -------------------------------------------------------------------------------------------------------

export const LEXICON: Lexicon = {
  rules: [
    [/--.*/, 'comment'],
    [/[0-9]+/, 'constant'],
    [/[A-Za-z_][A-Za-z0-9_']*/, 'name'],
    [/<-|->|<=|>=|==|!=|&&|\|\||[+\-*<>=]/, 'operator'],
    [/\.\[|[()[\],]/, 'punctuation'],
  ],
  words: {
    ...Object.fromEntries(['let', 'rec', 'and', 'in', 'fun', 'if', 'then', 'else'].map((word) => [word, 'keyword' as const])),
    ...Object.fromEntries(BUILTINS.map((word) => [word, 'instruction' as const])),
    true: 'constant', false: 'constant',
  },
}

/** Binary operators from loosest to tightest. The logical ones associate to the right. */
const PRECEDENCE: readonly { readonly symbols: readonly Infix[]; readonly right?: true }[] = [
  { symbols: ['||'], right: true },
  { symbols: ['&&'], right: true },
  { symbols: COMPARISONS },
  { symbols: ['+', '-'] },
  { symbols: ['*'] },
]

export function parse(context: PassContext, { text }: SourceText): Program<string> {
  const cursor = new Cursor(text, LEXICON, context)

  const node = <Rest extends object>(from: Position, rest: Rest): Rest & { readonly id: NodeId } => {
    const id = context.fresh()
    context.locate(id, from, cursor.behind)
    return { ...rest, id }
  }
  const name = (what: string) => cursor.expectRole('name', what)
  const param = (): Param<string> => {
    const { text: found, from } = name('a parameter name')
    return node(from, { name: found })
  }
  const startsArgument = (): boolean => {
    const { role, text: next } = cursor.peek()
    return role === 'name' || role === 'constant' || next === '(' || next === '['
  }
  /** Reads parameters or arguments, which stand side by side. `()` says that there are none. */
  const several = <Item>(starts: () => boolean, item: () => Item): readonly Item[] => {
    if (cursor.peek(1).text === ')' && cursor.accept('(')) { cursor.expect(')'); return [] }
    const items = [item()]
    while (starts()) items.push(item())
    return items
  }
  const parameters = () => several(() => cursor.peek().role === 'name', param)

  /** A definition starts at its name, except that `main` includes the `let` before it. */
  const functionDef = (from = cursor.peek().from): FunctionDef<string> => {
    const { text: found } = name('a function name')
    const params = parameters()
    cursor.expect('=')
    const body = expression()
    return node(from, { name: found, params, body, captures: null })
  }

  const binding = (): Binding<string> => {
    const { text: found, from, to } = name('a variable name')
    if (cursor.peek().role === 'name' || cursor.is('(')) {
      context.fail({ message: `"${found}" has parameters. Functions are defined with "let rec".`, where: { from, to } })
    }
    cursor.expect('=')
    const value = expression()
    return node(from, { name: found, value })
  }

  function expression(): Exp<string> {
    const { from } = cursor.peek()
    if (cursor.accept('let')) {
      if (cursor.accept('rec')) {
        const functions = [functionDef()]
        while (cursor.accept('and')) functions.push(functionDef())
        cursor.expect('in')
        const body = expression()
        return node(from, { kind: 'functions' as const, functions, body })
      }
      const bound = binding()
      cursor.expect('in')
      const body = expression()
      return node(from, { kind: 'let' as const, binding: bound, body })
    }
    if (cursor.accept('fun')) {
      const params = parameters()
      cursor.expect('->')
      const body = expression()
      return node(from, { kind: 'fun' as const, params, body, captures: null })
    }
    if (cursor.accept('if')) {
      const test = expression()
      cursor.expect('then')
      const then = expression()
      cursor.expect('else')
      const otherwise = expression()
      return node(from, { kind: 'if' as const, test, then, else: otherwise })
    }
    const left = infix(0)
    if (!cursor.is('<-')) return left
    if (left.kind !== 'prim' || left.prim.kind !== 'get') {
      context.fail({ message: 'Only an element such as "xs.[i]" can stand before "<-".', where: left.id })
    }
    cursor.next()
    const value = expression()
    return node(from, { kind: 'prim' as const, prim: { kind: 'set' as const }, args: [...left.args, value] })
  }

  function infix(level: number): Exp<string> {
    const tier = PRECEDENCE[level]
    if (!tier) return unary()
    const { from } = cursor.peek()
    let left = infix(level + 1)
    for (let found = cursor.accept(...tier.symbols); found; found = cursor.accept(...tier.symbols)) {
      const prim = { kind: 'infix' as const, symbol: found.text as Infix }
      const right = infix(tier.right ? level : level + 1)
      left = node(from, { kind: 'prim' as const, prim, args: [left, right] })
    }
    return left
  }

  function unary(): Exp<string> {
    const { from } = cursor.peek()
    return cursor.accept('-') ? integer(from, -1n) : application()
  }

  function application(): Exp<string> {
    const { from, text: word, role } = cursor.peek()
    if (role === 'instruction') {
      cursor.next()
      if (!startsArgument()) cursor.reject('Expected an argument')
      const prim = { kind: 'builtin' as const, name: word as Builtin }
      return node(from, { kind: 'prim' as const, prim, args: [argument()] })
    }
    const callee = argument()
    if (!startsArgument()) return callee
    const args = several(startsArgument, argument)
    return node(from, { kind: 'call' as const, callee, args })
  }

  function argument(): Exp<string> {
    const { from } = cursor.peek()
    let base = primary()
    while (cursor.accept('.[')) {
      const index = expression()
      cursor.expect(']')
      base = node(from, { kind: 'prim' as const, prim: { kind: 'get' as const }, args: [base, index] })
    }
    return base
  }

  function integer(from: Position, sign: bigint): Exp<string> {
    // `true` and `false` are constants as well, but not numbers.
    if (!/^[0-9]/.test(cursor.peek().text)) cursor.reject('Expected a number')
    const value = sign * BigInt(cursor.next().text)
    if (value < INT_MIN || value > INT_MAX) {
      context.fail({ message: `${value} does not fit in 63 bits.`, where: { from, to: cursor.behind } })
    }
    return node(from, { kind: 'int' as const, value })
  }

  function primary(): Exp<string> {
    const { from, text: word, role } = cursor.peek()
    if (cursor.accept('(')) {
      const inner = expression()
      cursor.expect(')')
      return inner
    }
    if (cursor.accept('[')) {
      const args = cursor.list(',', ']', expression)
      cursor.expect(']')
      return node(from, { kind: 'prim' as const, prim: { kind: 'array' as const }, args })
    }
    if (cursor.accept('true', 'false')) return node(from, { kind: 'bool' as const, value: word === 'true' })
    if (role === 'constant') return integer(from, 1n)
    if (role === 'name') {
      cursor.next()
      return node(from, { kind: 'var' as const, name: word })
    }
    return cursor.reject('Expected an expression')
  }

  const start = cursor.next()
  const main = start.text === 'let' && cursor.is('main') ? functionDef(start.from) : null
  if (main?.params.length !== 1) {
    const message = 'A program starts with "let main xs =", where xs is the array of inputs.'
    context.fail({ message, where: main?.id ?? start })
  }
  if (!cursor.done) cursor.reject('Expected the end of the program')
  return { main }
}

// --- Writing -------------------------------------------------------------------------------------------------------

export const variable = (name: SymbolId): Doc => token('name', name, name)
export const definition = (name: SymbolId): Doc => token('definition', name, name)

/** How to write a name where it is used and where it is defined. */
export interface Naming<Name> {
  readonly use: (name: Name) => Doc
  readonly define: (name: Name) => Doc
}

/** Before resolution, two equal names need not mean the same variable, so they carry no symbol. */
export const PLAIN_NAMES: Naming<string> = {
  use: (name) => token('name', name),
  define: (name) => token('definition', name),
}
export const UNIQUE_NAMES: Naming<SymbolId> = { use: variable, define: definition }

/**
 * How tightly an expression holds together: from open ones such as `let`, which reach as far as they can, over the
 * operators and calls, to what can be an argument.
 */
const OPEN = 0
const CALL = PRECEDENCE.length + 1
const ARGUMENT = CALL + 1

const tierOfInfix = (symbol: Infix): number => 1 + PRECEDENCE.findIndex(({ symbols }) => symbols.includes(symbol))

function tierOf(exp: Exp<unknown>): number {
  switch (exp.kind) {
    case 'let': case 'if': case 'functions': case 'fun': return OPEN
    case 'call': case 'closure': return CALL
    // As an argument, `-1` would be subtracted from the function.
    case 'int': return exp.value < 0n ? CALL : ARGUMENT
    case 'bool': case 'var': return ARGUMENT
    case 'prim':
      switch (exp.prim.kind) {
        case 'set': return OPEN
        case 'infix': return tierOfInfix(exp.prim.symbol)
        case 'builtin': return CALL
        case 'array': case 'get': return ARGUMENT
      }
  }
}

const sideBySide = (head: Doc, items: readonly Doc[]): Doc =>
  group(head, items.length === 0 ? ' ()' : nest(items.map((item) => [line, item])))

export function showProgram<Name>({ main }: Program<Name>, { use, define }: Naming<Name>): Doc {
  /** What stands in front of a body: a name or a keyword, what the function takes along, and its parameters. */
  const showHead = (first: Doc, { captures, params }: Lambda<Name>): Doc => sideBySide(
    captures ? doc(first, ' ', at(captures.id, '{', join(', ', captures.names.map(use)), '}')) : first,
    params.map((item) => at(item.id, define(item.name))),
  )
  const showFunction = (def: FunctionDef<Name>): Doc => doc(showHead(define(def.name), def), ' =', nest(newline, show(def.body)))

  /** Shows an expression in a place for this tier or a tighter one, so any other gets parentheses. */
  const show = (exp: Exp<Name>, tier = OPEN): Doc => {
    const shown = at(exp.id, showBare(exp))
    return tierOf(exp) < tier ? doc('(', nest(shown), ')') : shown
  }

  const showBare = (exp: Exp<Name>): Doc => {
    switch (exp.kind) {
      case 'int': case 'bool': return constant(String(exp.value))
      case 'var': return use(exp.name)
      case 'closure': return doc(keyword('closure'), ' ', use(exp.name))
      case 'fun': return group(showHead(keyword(exp.captures ? 'closure' : 'fun'), exp), ' ->', nest(line, show(exp.body)))
      case 'call': return sideBySide(show(exp.callee, ARGUMENT), exp.args.map((arg) => show(arg, ARGUMENT)))
      case 'prim': return showPrimitive(exp.prim, exp.args)
      case 'let': {
        const { id, name, value } = exp.binding
        const bound = at(id, define(name), ' =', nest(line, show(value)))
        return doc(group(keyword('let'), ' ', bound, line, keyword('in')), newline, show(exp.body))
      }
      case 'if':
        return group(
          keyword('if'), ' ', show(exp.test), ' ', keyword('then'), nest(line, show(exp.then)), line,
          keyword('else'), exp.else.kind === 'if' ? doc(' ', show(exp.else)) : nest(line, show(exp.else)),
        )
      case 'functions': {
        const functions = exp.functions.map((def) => at(def.id, showFunction(def)))
        return doc(keyword('let'), ' ', keyword('rec'), ' ', join([newline, keyword('and'), ' '], functions), newline,
          keyword('in'), newline, show(exp.body))
      }
    }
  }

  const showPrimitive = (prim: Primitive, args: readonly Exp<Name>[]): Doc => {
    const [first, second, third] = args as readonly [Exp<Name>, Exp<Name>, Exp<Name>]
    switch (prim.kind) {
      case 'infix': {
        // An operand of the same tier goes without parentheses on the side that the operator associates to.
        const own = tierOfInfix(prim.symbol)
        const [left, right] = PRECEDENCE[own - 1]!.right ? [own + 1, own] : [own, own + 1]
        return group(show(first, left), ' ', operator(prim.symbol), nest(line, show(second, right)))
      }
      case 'builtin': return doc(token('instruction', prim.name), ' ', show(first, ARGUMENT))
      case 'array': return list('[', args.map((arg) => show(arg)), ']')
      case 'get': return doc(show(first, ARGUMENT), '.[', show(second), ']')
      case 'set': return doc(show(first, ARGUMENT), '.[', show(second), '] ', operator('<-'), ' ', show(third))
    }
  }

  return at(main.id, keyword('let'), ' ', showFunction(main))
}

// --- Traversal -----------------------------------------------------------------------------------------------------

/** The expressions right inside another one. */
export function partsOf<Name>(exp: Exp<Name>): readonly Exp<Name>[] {
  switch (exp.kind) {
    case 'int': case 'bool': case 'var': case 'closure': return []
    case 'prim': return exp.args
    case 'call': return [exp.callee, ...exp.args]
    case 'let': return [exp.binding.value, exp.body]
    case 'if': return [exp.test, exp.then, exp.else]
    case 'fun': return [exp.body]
    case 'functions': return [...exp.functions.map((item) => item.body), exp.body]
  }
}

/** The same expression with other ones right inside it. */
export function mapParts<Name>(exp: Exp<Name>, change: (part: Exp<Name>) => Exp<Name>): Exp<Name> {
  switch (exp.kind) {
    case 'int': case 'bool': case 'var': case 'closure': return exp
    case 'prim': return { ...exp, args: exp.args.map(change) }
    case 'call': return { ...exp, callee: change(exp.callee), args: exp.args.map(change) }
    case 'let': return { ...exp, binding: { ...exp.binding, value: change(exp.binding.value) }, body: change(exp.body) }
    case 'if': return { ...exp, test: change(exp.test), then: change(exp.then), else: change(exp.else) }
    case 'fun': return { ...exp, body: change(exp.body) }
    case 'functions': {
      const functions = exp.functions.map((def) => ({ ...def, body: change(def.body) }))
      return { ...exp, functions, body: change(exp.body) }
    }
  }
}

/** An expression and all expressions inside it. */
export const everyPartOf = <Name>(exp: Exp<Name>): readonly Exp<Name>[] => [exp, ...partsOf(exp).flatMap(everyPartOf)]

/** All functions that have a name, by that name. After resolution, no two of them share one. */
export const namedFunctions = <Name>({ main }: Program<Name>): ReadonlyMap<Name, FunctionDef<Name>> =>
  new Map(everyPartOf(main.body).flatMap((exp) =>
    (exp.kind === 'functions' ? exp.functions.map((def) => [def.name, def] as const) : [])))

export const sizeOfExp = (exp: Exp<unknown>): number => everyPartOf(exp).length
