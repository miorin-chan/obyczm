/**
 * Turns allocated SSA into machine code.
 *
 * A value is one tagged word. An integer `n` is `2n`, and a boolean ends in the bits `001`. An array is the address of
 * its length and items with the bits `011` added. A closure is the address of its code, the number of arguments that it
 * waits for, and the values that it keeps, with the bits `101` added.
 *
 * Every instruction descends from the node it implements.
 */

import type { NodeId, PassContext, SymbolId } from '@miorin/obyczm'
import {
  ARGUMENTS, isCall, neededAcross, PRESERVED, type Allocation, type Home, type Register,
} from './registers.ts'
import {
  argsOf, callOf, namesOf, nodesOf, opOf, passedBy, targetsOf, allArgsOf, type Block, type Call, type Check,
  type Definition, type End, type Fn, type Instr, type Operand, type Ssa, type Target,
} from './ssa.ts'
import type { Comparison, Infix, Param } from './syntax.ts'
import { ACCEPTED, isKindDemand, kindOf, type Failure, type Kind } from './value.ts'
import {
  immediate, register, sameLocation, type Asm, type AsmBlock, type AsmFunction, type Condition, type Instruction,
  type Location, type MemoryOperand, type Place, type RegisterOperand, type Runtime, type Source,
} from './x86.ts'

const WORD = 8
export const TAG_BITS = 7n
export const TAGS = { bool: 1n, array: 3n, function: 5n } as const satisfies Readonly<Record<Exclude<Kind, 'int'>, bigint>>
export const TRUE = 9n
export const FALSE = 1n
/** From a tagged array pointer to its length, and to its first item. */
export const LENGTH_OFFSET = -3
export const ITEMS_OFFSET = LENGTH_OFFSET + WORD
/** From a tagged closure pointer to its code, to the number of arguments that it waits for, and to the first kept value. */
export const CODE_OFFSET = -5
export const ARITY_OFFSET = CODE_OFFSET + WORD
const KEPT_OFFSET = ARITY_OFFSET + WORD

const [RAX, R10, R11] = [register('rax'), register('r10'), register('r11')]
const RSP = register('rsp')
/** Where the code of a closure finds that closure. The calling convention sets the register aside for this purpose. */
const CLOSURE = R10

export const encode = (value: bigint | boolean): bigint =>
  typeof value === 'bigint' ? value << 1n : value ? TRUE : FALSE

const CONDITIONS: Readonly<Record<Comparison, Condition>> = {
  '<': 'l', '<=': 'le', '>': 'g', '>=': 'ge', '==': 'e', '!=': 'ne',
}
/** The condition for the same comparison with its operands swapped. */
const MIRRORED: Readonly<Record<Condition, Condition>> = {
  l: 'g', g: 'l', le: 'ge', ge: 'le', e: 'e', ne: 'ne', ae: 'be', be: 'ae',
}
const OPPOSITE: Readonly<Record<Condition, Condition>> = {
  l: 'ge', ge: 'l', le: 'g', g: 'le', e: 'ne', ne: 'e', ae: 'be', be: 'ae',
}

const fitsImmediate = (value: bigint): boolean => value === BigInt.asIntN(32, value)
/** Only a move into a register can carry a 64-bit constant. */
const isWide = (source: Source): boolean => source.kind === 'immediate' && !fitsImmediate(source.value)

/** How a function is entered through its closures. */
interface Entry {
  readonly label: SymbolId
  /** How many of its first arguments they keep. */
  readonly kept: number
}

export function select(context: PassContext, { functions }: Ssa, allocation: Allocation): Asm {
  const entries = new Map<SymbolId, Entry>()
  for (const op of functions.flatMap((fn) => fn.blocks).flatMap(nodesOf).map(opOf)) {
    if (op?.kind !== 'closure' || entries.has(op.callee)) continue
    // Without kept values, a call through the closure is like any other.
    const kept = op.args.length
    entries.set(op.callee, { kept, label: kept === 0 ? op.callee : context.name(`${op.callee}.entry`) })
  }
  return { functions: functions.map((fn) => selectFunction(context, fn, allocation, entries)) }
}

interface Move {
  readonly to: Location
  readonly from: Source
}

/** How many words a frame needs for `words` of content. Calls want the stack aligned to two, and one is taken already. */
const alignedFrame = (words: number): number => (words % 2 === 0 ? words + 1 : words)
/** How many arguments of a call do not fit in registers. */
const overflowOf = (count: number): number => Math.max(0, count - ARGUMENTS.length)

function selectFunction(
  context: PassContext, fn: Fn, { homes: allHomes, liveness }: Allocation, entries: ReadonlyMap<SymbolId, Entry>,
): AsmFunction {
  const homes = allHomes.get(fn)!
  const instrs = fn.blocks.flatMap((block) => block.body)

  // --- The frame, from the top of the stack: arguments for callees, spilled variables, saved registers.
  const calls = fn.blocks.flatMap(nodesOf).flatMap((node) => callOf(node) ?? [])
  const outgoing = Math.max(0, ...calls.map((call) => overflowOf(passedBy(call).length)))
  const slots = Math.max(0, ...[...homes.values()].map((home) => (home.kind === 'slot' ? home.index + 1 : 0)))
  const inUse = new Set([...homes.values()].flatMap((home) => (home.kind === 'register' ? [home.register] : [])))
  const registerHolding = (name: SymbolId): Register | null => {
    const home = homes.get(name)!
    return home.kind === 'register' ? home.register : null
  }
  const savedAround = (instr: Instr): readonly RegisterOperand[] =>
    [...neededAcross(instr, liveness.after.get(instr.id)!)].flatMap((name) => {
      const held = registerHolding(name)
      return held && !PRESERVED.has(held) ? [register(held, name)] : []
    })
  const savedByCaller = new Set(instrs.filter(isCall).flatMap(savedAround).map((item) => item.register))
  const saved: readonly Register[] = [...[...inUse].filter((item) => PRESERVED.has(item)), ...savedByCaller]
  const callsSomething = instrs.some(isCall) || outgoing > 0
  const words = outgoing + slots + saved.length
  const frame = WORD * (callsSomething ? alignedFrame(words) : words)

  const onStack = (index: number, holds?: SymbolId): MemoryOperand =>
    ({ kind: 'memory', base: RSP, offset: WORD * index, ...(holds === undefined ? {} : { holds }) })
  const saveSlot = (item: Register, holds?: SymbolId) => onStack(outgoing + slots + saved.indexOf(item), holds)
  const homeOf = (name: SymbolId): Location => {
    const home: Home = homes.get(name)!
    return home.kind === 'register' ? register(home.register, name) : onStack(outgoing + home.index, name)
  }
  const sourceOf = (operand: Operand): Source =>
    operand.kind === 'const' ? immediate(encode(operand.value)) : homeOf(operand.name)
  /** Where a callee finds its arguments, seen from right before the call. */
  const argumentPlace = (index: number): Location =>
    (index < ARGUMENTS.length ? register(ARGUMENTS[index]!) : onStack(index - ARGUMENTS.length))
  /** Where code finds its own arguments, once a frame of so many words is set up. */
  const parameterPlace = (index: number, frameWords: number): Location =>
    (index < ARGUMENTS.length ? register(ARGUMENTS[index]!) : onStack(frameWords + 1 + index - ARGUMENTS.length))

  // --- Emission. `from` is the node that the current instructions implement.
  const blocks: AsmBlock[] = []
  let body: Instruction[] = []
  let from: NodeId = fn.id
  const emit = (instruction: DistributiveOmit<Instruction, 'id'>) => {
    body.push({ ...instruction, id: context.fresh(from) } as Instruction)
  }
  const close = (id: NodeId, label: SymbolId) => {
    blocks.push({ id, label, body })
    body = []
  }

  type TwoOperand = Extract<Instruction, { readonly to: Location; readonly from: Source }>['op']
  /** Emits an instruction with two operands, of which at most one is in memory and none is too wide. */
  const two = (op: Exclude<TwoOperand, 'cmov'>, to: Location, source: Source) => {
    if (op === 'mov' && sameLocation(to, source)) return
    if ((isWide(source) && !(op === 'mov' && to.kind === 'register')) || (to.kind === 'memory' && source.kind === 'memory')) {
      emit({ op: 'mov', to: R11, from: source })
      emit({ op, to, from: R11 })
    } else emit({ op, to, from: source })
  }
  const jump = (label: SymbolId, condition: Condition | null = null) =>
    emit({ op: 'jmp', condition, to: { kind: 'label', name: label } })
  const failUnless = (condition: Condition, failure: Failure) =>
    emit({ op: 'jmp', condition: OPPOSITE[condition], to: { kind: 'runtime', name: `fail_${failure}` } })
  const callRuntime = (name: Runtime) => emit({ op: 'call', to: { kind: 'runtime', name } })
  /** Brings a value into a register, using `scratch` only when it is not in one already. */
  const inRegister = (source: Source, scratch: RegisterOperand): RegisterOperand => {
    if (source.kind === 'register') return source
    two('mov', scratch, source)
    return scratch
  }

  /** Performs moves as if all happened at once. */
  const moveAll = (moves: readonly Move[]) => {
    let left = moves.filter(({ to, from: source }) => !sameLocation(to, source))
    const reads = (source: Source, place: Location) => sameLocation(source, place)
    while (left.length > 0) {
      const ready = left.find(({ to }) => left.every((other) => other.to === to || !reads(other.from, to)))
      if (ready) {
        // A circle may be waiting in R11, so anything that needs a register on the way uses RAX.
        if (ready.to.kind === 'memory' && (ready.from.kind === 'memory' || isWide(ready.from))) {
          two('mov', RAX, ready.from)
          two('mov', ready.to, RAX)
        } else two('mov', ready.to, ready.from)
        left = left.filter((item) => item !== ready)
      } else {
        // Only circles are left. Setting one value aside opens a circle.
        const { to } = left[0]!
        two('mov', R11, to)
        left = left.map((item) => (reads(item.from, to) ? { ...item, from: R11 } : item))
      }
    }
  }

  // --- Values
  const materialize = (condition: Condition, to: Location) => {
    const target = to.kind === 'register' ? to : R10
    two('mov', target, immediate(FALSE))
    two('mov', RAX, immediate(TRUE))
    emit({ op: 'cmov', condition, to: target, from: RAX })
    two('mov', to, target)
  }
  /** Compares and returns the condition under which the comparison holds. */
  const comparison = (symbol: Comparison, left: Source, right: Source): Condition => {
    if (left.kind === 'immediate') {
      if (right.kind !== 'immediate') { two('cmp', right, left); return MIRRORED[CONDITIONS[symbol]] }
      two('mov', RAX, left)
      two('cmp', RAX, right)
    } else two('cmp', left, right)
    return CONDITIONS[symbol]
  }
  const inClosure = (closure: RegisterOperand, offset: number): MemoryOperand => ({ kind: 'memory', base: closure, offset })
  /** Leaves the zero flag set if the value has the kind. */
  const testKind = (value: Source, kind: Kind) => {
    if (kind === 'int') { two('test', inRegister(value, RAX), immediate(1n)); return }
    two('mov', RAX, value)
    two('and', RAX, immediate(TAG_BITS))
    two('cmp', RAX, immediate(TAGS[kind]))
  }
  const itemAt = (array: Operand, index: Operand): MemoryOperand => {
    const base = inRegister(sourceOf(array), R10)
    if (index.kind === 'const') {
      const offset = (index.value as bigint) * BigInt(WORD) + BigInt(ITEMS_OFFSET)
      if (fitsImmediate(offset)) return { kind: 'memory', base, offset: Number(offset) }
    }
    return { kind: 'memory', base, index: inRegister(sourceOf(index), R11), offset: ITEMS_OFFSET }
  }

  const arithmetic = (symbol: Exclude<Infix, Comparison>, to: Location, left: Source, right: Source) => {
    if (symbol === '*') {
      const [factor, other] = right.kind === 'immediate' ? [right, left] : [left, right]
      if (factor.kind === 'immediate' && fitsImmediate(factor.value >> 1n)) {
        const target = to.kind === 'register' ? to : RAX
        two('mov', target, other)
        two('imul', target, immediate(factor.value >> 1n))
        two('mov', to, target)
        return
      }
      // Both operands are doubled, and the product should be doubled only once.
      two('mov', RAX, left)
      two('sar', RAX, immediate(1n))
      two('imul', RAX, right)
      two('mov', to, RAX)
      return
    }
    const op = ({ '+': 'add', '-': 'sub', '&&': 'and', '||': 'or' } as const)[symbol]
    if (sameLocation(to, right) && symbol !== '-' && !sameLocation(to, left)) { two(op, to, left); return }
    const direct = sameLocation(to, left) || (to.kind === 'register' && !sameLocation(to, right))
    const target = direct ? to : RAX
    two('mov', target, left)
    two(op, target, right)
    two('mov', to, target)
  }

  /** Puts the arguments of a call where the function expects them. The answer says where that function is. */
  const pass = (call: Call): Place => {
    const moves = passedBy(call).map((arg, index): Move => ({ to: argumentPlace(index), from: sourceOf(arg) }))
    if (call.kind === 'call') { moveAll(moves); return { kind: 'label', name: call.callee } }
    moveAll([...moves, { to: CLOSURE, from: sourceOf(call.args[0]) }])
    return inClosure(CLOSURE, CODE_OFFSET)
  }

  const define = ({ name, op }: Definition) => {
    const to = homeOf(name)
    switch (op.kind) {
      case 'copy': two('mov', to, sourceOf(op.args[0])); return
      case 'not': {
        const target = to.kind === 'register' ? to : RAX
        two('mov', target, sourceOf(op.args[0]))
        two('xor', target, immediate(TRUE ^ FALSE))
        two('mov', to, target)
        return
      }
      case 'infix': {
        const [left, right] = op.args.map(sourceOf) as [Source, Source]
        if (Object.hasOwn(CONDITIONS, op.symbol)) materialize(comparison(op.symbol as Comparison, left, right), to)
        else arithmetic(op.symbol as Exclude<Infix, Comparison>, to, left, right)
        return
      }
      case 'is': testKind(sourceOf(op.args[0]), op.type); materialize('e', to); return
      case 'length': {
        const value: MemoryOperand = { kind: 'memory', base: inRegister(sourceOf(op.args[0]), R10), offset: LENGTH_OFFSET }
        const target = to.kind === 'register' ? to : RAX
        two('mov', target, value)
        two('mov', to, target)
        return
      }
      case 'get': {
        const target = to.kind === 'register' ? to : RAX
        two('mov', target, itemAt(...op.args))
        two('mov', to, target)
        return
      }
      case 'alloc': case 'print':
        moveAll([{ to: argumentPlace(0), from: sourceOf(op.args[0]) }])
        callRuntime(op.kind === 'print' ? 'print' : 'new_array')
        return
      case 'array':
        two('mov', argumentPlace(0), immediate(encode(BigInt(op.args.length))))
        callRuntime('new_array')
        return
      case 'closure':
        two('mov', argumentPlace(0), immediate(encode(BigInt(op.args.length))))
        callRuntime('new_closure')
        return
      case 'call': case 'apply': emit({ op: 'call', to: pass(op) })
    }
  }
  /** What is left to do once a call returned and the saved registers are back. */
  const afterCall = ({ name, op }: Definition) => {
    if (op.kind === 'array') op.args.forEach((item, index) => {
      two('mov', { kind: 'memory', base: RAX, offset: ITEMS_OFFSET + WORD * index }, sourceOf(item))
    })
    if (op.kind === 'closure') {
      emit({ op: 'lea', to: R11, from: { kind: 'label', name: entries.get(op.callee)!.label } })
      two('mov', inClosure(RAX, CODE_OFFSET), R11)
      two('mov', inClosure(RAX, ARITY_OFFSET), immediate(encode(BigInt(op.arity))))
      op.args.forEach((arg, index) => two('mov', inClosure(RAX, KEPT_OFFSET + WORD * index), sourceOf(arg)))
    }
    two('mov', homeOf(name), RAX)
  }

  const check = ({ demand, args }: Check) => {
    const [first, second] = args
    const value = sourceOf(first!)
    if (isKindDemand(demand)) {
      if (first!.kind === 'const') {
        const passes = ACCEPTED[demand].includes(kindOf(first!.value))
        if (!passes) emit({ op: 'jmp', condition: null, to: { kind: 'runtime', name: `fail_${demand}` } })
      } else if (demand === 'comparable') { testKind(value, 'function'); failUnless('ne', demand) }
      else { testKind(value, demand); failUnless('e', demand) }
      return
    }
    switch (demand) {
      case 'arity':
        two('cmp', inClosure(inRegister(value, R10), ARITY_OFFSET), sourceOf(second!))
        failUnless('e', 'arity')
        return
      case 'length':
        if (value.kind === 'immediate') two('mov', RAX, value)
        two('cmp', value.kind === 'immediate' ? RAX : value, immediate(0n))
        failUnless('ge', 'length')
        return
      case 'bounds': {
        // Without its sign, a negative index is larger than any length.
        const length: MemoryOperand = { kind: 'memory', base: inRegister(value, R10), offset: LENGTH_OFFSET }
        const index = sourceOf(second!)
        if (index.kind === 'immediate' && fitsImmediate(index.value)) {
          two('cmp', length, index)
          emit({ op: 'jmp', condition: 'be', to: { kind: 'runtime', name: 'fail_bounds' } })
        } else {
          two('cmp', inRegister(index, RAX), length)
          emit({ op: 'jmp', condition: 'ae', to: { kind: 'runtime', name: 'fail_bounds' } })
        }
      }
    }
  }

  // --- Control flow
  const blockOf = new Map(fn.blocks.map((block) => [block.label, block]))
  const paramMoves = (target: Target): readonly Move[] =>
    blockOf.get(target.label)!.params.map((param, index) => ({ to: homeOf(param.name), from: sourceOf(target.args[index]!) }))
  const leave = () => {
    for (const item of saved) if (PRESERVED.has(item)) two('mov', register(item), saveSlot(item))
    if (frame > 0) emit({ op: 'add', to: RSP, from: immediate(BigInt(frame)) })
  }
  const useCount = new Map<SymbolId, number>()
  for (const name of fn.blocks.flatMap((block) => [...block.body.flatMap((instr) => namesOf(argsOf(instr))), ...namesOf(allArgsOf(block.end))])) {
    useCount.set(name, (useCount.get(name) ?? 0) + 1)
  }
  /** A comparison right before the branch that is its only use needs no boolean in between. */
  const fusedComparison = (block: Block): (Definition & { readonly op: { readonly kind: 'infix' } }) | null => {
    const last = block.body.at(-1)
    const { end } = block
    return end.kind === 'branch' && end.test.kind === 'var' && last?.kind === 'let' && last.name === end.test.name
      && last.op.kind === 'infix' && Object.hasOwn(CONDITIONS, last.op.symbol) && useCount.get(last.name) === 1
      ? last as Definition & { readonly op: { readonly kind: 'infix' } }
      : null
  }

  const goTo = (target: Target, next: Block | undefined) => {
    moveAll(paramMoves(target))
    if (next?.label !== target.label) jump(target.label)
  }
  const finish = (end: End, fused: Condition | null, next: Block | undefined): readonly AsmBlock[] => {
    from = end.id
    switch (end.kind) {
      case 'return':
        two('mov', RAX, sourceOf(end.args[0]))
        leave()
        emit({ op: 'ret' })
        return []
      case 'tail': {
        const to = pass(end.call)
        if (overflowOf(passedBy(end.call).length) > 0) {
          // The arguments on the stack would be overwritten together with the frame, so this stays a plain call.
          emit({ op: 'call', to })
          leave()
          emit({ op: 'ret' })
        } else {
          leave()
          emit({ op: 'jmp', condition: null, to })
        }
        return []
      }
      case 'jump': goTo(end.to, next); return []
      case 'branch': {
        if (end.test.kind === 'const') { goTo(end.test.value === true ? end.then : end.else, next); return [] }
        if (!fused) two('cmp', homeOf(end.test.name), immediate(TRUE))
        const condition = fused ?? 'e'
        const [then, otherwise] = [paramMoves(end.then), paramMoves(end.else)]
        const needsMoves = (moves: readonly Move[]) => moves.some(({ to, from: source }) => !sameLocation(to, source))
        if (!needsMoves(then) && next?.label !== end.then.label) {
          jump(end.then.label, condition)
          goTo(end.else, next)
          return []
        }
        if (!needsMoves(otherwise)) {
          jump(end.else.label, OPPOSITE[condition])
          goTo(end.then, next)
          return []
        }
        // Each side has its own moves, so the jump to the first one goes through a block in between.
        const label = context.name('edge')
        jump(label, condition)
        goTo(end.else, undefined)
        const main = body
        body = []
        goTo(end.then, next)
        const edge: AsmBlock = { id: context.fresh(end.id), label, body }
        body = main
        return [edge]
      }
    }
  }

  /** The code that a closure points to. It puts the values that the closure keeps in front of the arguments. */
  const enterThrough = ({ label, kept }: Entry) => {
    const overflow = overflowOf(fn.params.length)
    const frameWords = overflow > 0 ? alignedFrame(overflow) : 0
    const size = immediate(BigInt(WORD * frameWords))
    if (overflow > 0) emit({ op: 'sub', to: RSP, from: size })
    moveAll(fn.params.map((_, index) => ({
      to: argumentPlace(index),
      from: index < kept ? inClosure(CLOSURE, KEPT_OFFSET + WORD * index) : parameterPlace(index - kept, frameWords),
    })))
    // With all arguments in registers, control falls into the function itself.
    if (overflow > 0) {
      emit({ op: 'call', to: { kind: 'label', name: fn.name } })
      emit({ op: 'add', to: RSP, from: size })
      emit({ op: 'ret' })
    }
    close(context.fresh(fn.id), label)
  }

  const entry = entries.get(fn.name)
  if (entry && entry.kept > 0) enterThrough(entry)
  fn.blocks.forEach((block, index) => {
    if (index === 0) {
      from = fn.id
      if (frame > 0) emit({ op: 'sub', to: RSP, from: immediate(BigInt(frame)) })
      for (const item of saved) if (PRESERVED.has(item)) two('mov', saveSlot(item), register(item))
      moveAll(fn.params.map((param: Param<SymbolId>, position) =>
        ({ to: homeOf(param.name), from: parameterPlace(position, frame / WORD) })))
    }
    const fused = fusedComparison(block)
    let condition: Condition | null = null
    for (const instr of block.body) {
      from = instr.id
      if (instr === fused) {
        condition = comparison(fused.op.symbol as Comparison, sourceOf(fused.op.args[0]), sourceOf(fused.op.args[1]))
        continue
      }
      switch (instr.kind) {
        case 'check': check(instr); break
        case 'set': {
          const [array, position, value] = instr.args
          const target = itemAt(array, position)
          const source = sourceOf(value)
          // R10 and R11 may be part of the address, so a value that needs a register gets RAX.
          two('mov', target, source.kind === 'memory' || isWide(source) ? inRegister(source, RAX) : source)
          break
        }
        case 'let': {
          const around = isCall(instr) ? savedAround(instr) : []
          for (const item of around) two('mov', saveSlot(item.register, item.holds), item)
          define(instr)
          for (const item of around) two('mov', item, saveSlot(item.register, item.holds))
          if (isCall(instr)) afterCall(instr)
        }
      }
    }
    const edges = finish(block.end, condition, fn.blocks[index + 1])
    close(context.fresh(block.id), block.label)
    blocks.push(...edges)
  })
  return { id: context.fresh(fn.id), name: fn.name, blocks }
}

type DistributiveOmit<Union, Key extends PropertyKey> = Union extends unknown ? Omit<Union, Key> : never
