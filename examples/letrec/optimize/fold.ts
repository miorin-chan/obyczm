import type { NodeId, PassContext, SymbolId } from '@miorin/obyczm'
import { flowOf } from '../flow.ts'
import {
  literal, mapBlocks, mapFunctions, passedBy, sameOperand, type Call, type Definition, type End, type Fn, type Instr,
  type Op, type Operand, type Ssa,
} from '../ssa.ts'
import { INT_MIN, type Comparison, type Infix } from '../syntax.ts'
import { ACCEPTED, applyInfix, isKindDemand, kindOf, operandDemand, wrap, type Kind } from '../value.ts'

/** Computes what is already known at compile time and applies algebraic laws. */
export const foldConstants = (context: PassContext, program: Ssa): Ssa =>
  mapFunctions(program, (fn) => inFunction(context, fn))

const copy = (from: Operand): Op => ({ kind: 'copy', args: [from] })
const infix = (symbol: Infix, left: Operand, right: Operand): Op => ({ kind: 'infix', symbol, args: [left, right] })

const NEGATED: Readonly<Record<Comparison, Comparison>> = {
  '<': '>=', '>=': '<', '>': '<=', '<=': '>', '==': '!=', '!=': '==',
}
const isComparison = (symbol: Infix): symbol is Comparison => Object.hasOwn(NEGATED, symbol)

interface Simpler<Simple extends Op = Op> {
  readonly op: Simple
  readonly rule: string
  readonly why: string
}

function inFunction(context: PassContext, fn: Fn): Fn {
  const definitions = new Map<SymbolId, Definition>()

  /** What the current instruction relies on, beyond itself. */
  let because: NodeId[] = []
  const definitionOf = (operand: Operand): Definition | undefined =>
    operand.kind === 'var' ? definitions.get(operand.name) : undefined
  const relyOn = (operand: Operand) => {
    const definition = definitionOf(operand)
    if (definition) because.push(definition.id)
  }
  const known = (operand: Operand): bigint | boolean | undefined => {
    if (operand.kind === 'const') return operand.value
    const op = definitionOf(operand)?.op
    return op?.kind === 'copy' && op.args[0].kind === 'const' ? op.args[0].value : undefined
  }
  const integer = (operand: Operand): bigint | undefined => {
    const value = known(operand)
    return typeof value === 'bigint' ? value : undefined
  }
  const closureOf = (operand: Operand): (Op & { readonly kind: 'closure' }) | undefined => {
    const op = definitionOf(operand)?.op
    return op?.kind === 'closure' ? op : undefined
  }
  const knownKind = (operand: Operand): Kind | null => {
    const value = known(operand)
    return value !== undefined ? kindOf(value) : closureOf(operand) ? 'function' : null
  }

  /** Views `y + 2` and `y - 2` as a variable and a distance. */
  const offset = (op: Op | undefined): { readonly base: Operand; readonly by: bigint } | null => {
    if (op?.kind !== 'infix' || (op.symbol !== '+' && op.symbol !== '-')) return null
    const [left, right] = op.args
    const by = integer(right)
    if (by !== undefined) return { base: left, by: op.symbol === '+' ? by : -by }
    const flipped = op.symbol === '+' ? integer(left) : undefined
    return flipped === undefined ? null : { base: right, by: flipped }
  }

  function simplify(op: Op): Simpler | null {
    switch (op.kind) {
      case 'infix': return simplifyInfix(op.symbol, op.args)
      case 'not': {
        const [operand] = op.args
        const value = known(operand)
        if (typeof value === 'boolean') { relyOn(operand); return { op: copy(literal(!value)), rule: 'constant', why: 'Its operand is known.' } }
        const inner = definitionOf(operand)?.op
        if (inner?.kind === 'not') { relyOn(operand); return { op: copy(inner.args[0]), rule: 'double-negation', why: 'Two negations cancel.' } }
        if (inner?.kind === 'infix' && isComparison(inner.symbol)) {
          relyOn(operand)
          return { op: { ...inner, symbol: NEGATED[inner.symbol] }, rule: 'negated-comparison', why: 'The opposite comparison says the same.' }
        }
        return null
      }
      case 'is': {
        const kind = knownKind(op.args[0])
        if (!kind) return null
        relyOn(op.args[0])
        return { op: copy(literal(kind === op.type)), rule: 'constant', why: 'Its operand is known.' }
      }
      case 'length': {
        const length = lengthOf(op.args[0])
        if (!length) return null
        relyOn(op.args[0])
        return { op: copy(length), rule: 'known-length', why: 'The array was created with that length.' }
      }
      case 'apply': return goDirectly(op)
      default: return null
    }
  }

  /** A call through a known closure can go to its function, and pass on what the closure keeps. */
  function goDirectly(call: Call): Simpler<Call> | null {
    if (call.kind !== 'apply') return null
    const [target] = call.args
    const closure = closureOf(target)
    if (target.kind !== 'var' || closure?.arity !== passedBy(call).length) return null
    relyOn(target)
    return {
      op: { kind: 'call', callee: closure.callee, args: [...closure.args, ...passedBy(call)] },
      rule: 'known-function', why: `\`${target.name}\` is a closure of \`${closure.callee}\`, so the call can go there directly.`,
    }
  }

  const lengthOf = (array: Operand): Operand | null => {
    const op = definitionOf(array)?.op
    return op?.kind === 'array' ? literal(BigInt(op.args.length)) : op?.kind === 'alloc' ? op.args[0] : null
  }

  function simplifyInfix(symbol: Infix, [left, right]: readonly [Operand, Operand]): Simpler | null {
    const [a, b] = [known(left), known(right)]
    if (a !== undefined && b !== undefined) {
      if (![a, b].every((value) => ACCEPTED[operandDemand(symbol)].includes(kindOf(value)))) return null
      relyOn(left); relyOn(right)
      const value = applyInfix(symbol, a, b) as bigint | boolean
      return { op: copy(literal(value)), rule: 'constant', why: `${a} ${symbol} ${b} is ${value}.` }
    }
    const identity = (result: Operand, why: string, using: Operand): Simpler => {
      relyOn(using)
      return { op: copy(result), rule: 'identity', why }
    }
    const [constant, other, constantSide] = b !== undefined ? [b, left, right] : [a, right, left]
    if (constant !== undefined) {
      const flipped = b === undefined
      if (constant === 0n && (symbol === '+' || (symbol === '-' && !flipped))) return identity(other, 'Adding zero changes nothing.', constantSide)
      if (constant === 1n && symbol === '*') return identity(other, 'Multiplying by one changes nothing.', constantSide)
      if (constant === 0n && symbol === '*') return identity(literal(0n), 'Anything times zero is zero.', constantSide)
      if (constant === true && symbol === '&&') return identity(other, 'The other operand decides.', constantSide)
      if (constant === false && symbol === '||') return identity(other, 'The other operand decides.', constantSide)
      if (constant === false && symbol === '&&') return identity(literal(false), 'One operand is false.', constantSide)
      if (constant === true && symbol === '||') return identity(literal(true), 'One operand is true.', constantSide)
    }
    if (left.kind === 'var' && sameOperand(left, right)) {
      switch (symbol) {
        case '-': return { op: copy(literal(0n)), rule: 'identity', why: 'Both sides are the same.' }
        case '&&': case '||': return { op: copy(left), rule: 'identity', why: 'Both sides are the same.' }
        case '==': case '<=': case '>=': return { op: copy(literal(true)), rule: 'identity', why: 'Both sides are the same.' }
        case '!=': case '<': case '>': return { op: copy(literal(false)), rule: 'identity', why: 'Both sides are the same.' }
        default: return null
      }
    }
    const outer = offset(infix(symbol, left, right))
    const inner = outer && offset(definitionOf(outer.base)?.op)
    if (!outer || !inner) return null
    relyOn(outer.base)
    const by = wrap(outer.by + inner.by)
    return {
      op: by === 0n ? copy(inner.base) : stepBy(inner.base, by),
      rule: 'reassociate', why: `Two steps of ${inner.by} and ${outer.by} are one step of ${by}.`,
    }
  }

  /** Writes a negative distance as a subtraction, unless its opposite does not fit in an integer. */
  const stepBy = (base: Operand, by: bigint): Op =>
    by < 0n && by !== INT_MIN ? infix('-', base, literal(-by)) : infix('+', base, literal(by))

  /** Whether a check is certain to pass or to fail. */
  function decide(instr: Instr & { readonly kind: 'check' }): boolean | null {
    const [first, second] = instr.args
    if (isKindDemand(instr.demand)) {
      const kind = knownKind(first!)
      return kind && ACCEPTED[instr.demand].includes(kind)
    }
    switch (instr.demand) {
      case 'arity': {
        const closure = closureOf(first!)
        return closure ? BigInt(closure.arity) === integer(second!) : null
      }
      case 'length': {
        const value = integer(first!)
        return value === undefined ? null : value >= 0n
      }
      case 'bounds': {
        const length = lengthOf(first!)
        const [size, index] = [length && integer(length), integer(second!)]
        return typeof size === 'bigint' && index !== undefined ? index >= 0n && index < size : null
      }
    }
  }

  const visit = (instr: Instr): readonly Instr[] => {
    because = []
    if (instr.kind === 'check') {
      const holds = decide(instr)
      if (holds === null) return [instr]
      if (holds) { context.applied('check', 'This check always passes.', instr.id); return [] }
      context.note('check', 'This check always fails, so the program stops here.', instr.id)
      return [instr]
    }
    if (instr.kind !== 'let') return [instr]
    const simpler = simplify(instr.op)
    if (!simpler) { definitions.set(instr.name, instr); return [instr] }
    const next: Definition = { ...instr, op: simpler.op, id: context.fresh(instr.id, ...because) }
    context.applied(simpler.rule, simpler.why, instr.id, next.id)
    definitions.set(next.name, next)
    return [next]
  }

  const visitEnd = (end: End): End => {
    because = []
    if (end.kind === 'tail') {
      const simpler = goDirectly(end.call)
      if (!simpler) return end
      const next: End = { id: context.fresh(end.id, ...because), kind: 'tail', call: simpler.op }
      context.applied(simpler.rule, simpler.why, end.id, next.id)
      return next
    }
    if (end.kind !== 'branch') return end
    const test = known(end.test)
    if (typeof test === 'boolean') {
      relyOn(end.test)
      const jump: End = { id: context.fresh(end.id, ...because), kind: 'jump', to: test ? end.then : end.else }
      context.applied('branch', `The test is always ${test}.`, end.id, jump.id)
      return jump
    }
    const definition = definitionOf(end.test)
    if (definition?.op.kind !== 'not') return end
    const swapped: End = {
      id: context.fresh(end.id, definition.id), kind: 'branch', test: definition.op.args[0], then: end.else, else: end.then,
    }
    context.applied('branch', 'Swapping the targets makes the negation unnecessary.', end.id, swapped.id)
    return swapped
  }

  // Dominators come first, so the definition of every operand has been simplified before its uses.
  const visited = new Map(flowOf(fn).order.map((block) => {
    const body = block.body.flatMap(visit)
    const end = visitEnd(block.end)
    const same = end === block.end && body.length === block.body.length && body.every((instr, index) => instr === block.body[index])
    return [block.label, same ? block : { ...block, body, end }]
  }))
  return mapBlocks(fn, (block) => visited.get(block.label) ?? block)
}
