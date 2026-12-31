/**
 * Static single assignment form. A function is a list of basic blocks; a block takes parameters where other
 * presentations use phi nodes. What an operation needs from its operands is spelled out by `check` instructions, so
 * that removing a check is an ordinary optimization.
 */

import {
  at, constant, doc, join, keyword, list, margin, nest, newline, nonEmpty, operator, token,
  type Doc, type NodeId, type NonEmpty, type SymbolId,
} from '@miorin/obyczm'
import { definition, variable, type Infix, type Param } from './syntax.ts'
import type { Failure, Kind } from './value.ts'

export type Operand =
  | { readonly kind: 'var'; readonly name: SymbolId }
  | { readonly kind: 'const'; readonly value: bigint | boolean }

type Shape<Tag extends string, Args extends readonly Operand[]> = { readonly kind: Tag; readonly args: Args }

export type Op =
  | Shape<'copy' | 'not' | 'length' | 'alloc' | 'print', readonly [Operand]>
  | Shape<'get', readonly [array: Operand, index: Operand]>
  | Shape<'array', readonly Operand[]>
  | Shape<'is', readonly [Operand]> & { readonly type: Kind }
  | Shape<'infix', readonly [Operand, Operand]> & { readonly symbol: Infix }
  /** Keeps the first arguments of a function until a call brings the others, which are `arity` many. */
  | Shape<'closure', readonly Operand[]> & { readonly callee: SymbolId; readonly arity: number }
  | Call

/** Calls a function by its name, or the one that a closure belongs to. */
export type Call =
  | Shape<'call', readonly Operand[]> & { readonly callee: SymbolId }
  | Shape<'apply', readonly [closure: Operand, ...passed: Operand[]]>

export interface Definition {
  readonly id: NodeId
  readonly kind: 'let'
  readonly name: SymbolId
  readonly op: Op
}

export interface Check {
  readonly id: NodeId
  readonly kind: 'check'
  /**
   * What the check demands: a kind, a length that is not negative, an index (second) inside an array (first), or a
   * function (first) that takes so many arguments (second).
   */
  readonly demand: Failure
  readonly args: readonly Operand[]
}

export interface Store {
  readonly id: NodeId
  readonly kind: 'set'
  readonly args: readonly [array: Operand, index: Operand, value: Operand]
}

export type Instr = Definition | Check | Store

export interface Target {
  readonly label: SymbolId
  readonly args: readonly Operand[]
}

export type End = { readonly id: NodeId } & (
  | { readonly kind: 'return'; readonly args: readonly [Operand] }
  /** Returns whatever the call returns. */
  | { readonly kind: 'tail'; readonly call: Call }
  | { readonly kind: 'jump'; readonly to: Target }
  | { readonly kind: 'branch'; readonly test: Operand; readonly then: Target; readonly else: Target }
)

export interface Block {
  readonly id: NodeId
  readonly label: SymbolId
  readonly params: readonly Param<SymbolId>[]
  readonly body: readonly Instr[]
  readonly end: End
}

export interface Fn {
  readonly id: NodeId
  readonly name: SymbolId
  readonly params: readonly Param<SymbolId>[]
  /** The first block is the entry. It carries the function's name, has no parameters, and is never jumped to. */
  readonly blocks: NonEmpty<Block>
}

export interface Ssa {
  /** The first function is `main`. */
  readonly functions: NonEmpty<Fn>
}

export const use = (name: SymbolId): Operand => ({ kind: 'var', name })
export const literal = (value: bigint | boolean): Operand => ({ kind: 'const', value })

export const sameOperand = (a: Operand, b: Operand): boolean =>
  a.kind === 'var' ? b.kind === 'var' && a.name === b.name : b.kind === 'const' && a.value === b.value

// --- Traversal -----------------------------------------------------------------------------------------------------

export const argsOf = (instr: Instr): readonly Operand[] => (instr.kind === 'let' ? instr.op.args : instr.args)

export const targetsOf = (end: End): readonly Target[] =>
  end.kind === 'jump' ? [end.to] : end.kind === 'branch' ? [end.then, end.else] : []

/** Operands of a terminator, without the arguments it passes to blocks. */
export function ownArgsOf(end: End): readonly Operand[] {
  switch (end.kind) {
    case 'return': return end.args
    case 'tail': return end.call.args
    case 'jump': return []
    case 'branch': return [end.test]
  }
}

export const allArgsOf = (end: End): readonly Operand[] =>
  [...ownArgsOf(end), ...targetsOf(end).flatMap((target) => target.args)]

export const namesOf = (operands: readonly Operand[]): readonly SymbolId[] =>
  operands.flatMap((operand) => (operand.kind === 'var' ? [operand.name] : []))

/** The operation of an instruction or a terminator, if it has one. */
export const opOf = (node: Instr | End): Op | null =>
  (node.kind === 'let' ? node.op : node.kind === 'tail' ? node.call : null)

/** The call that an instruction or a terminator makes, if it makes one. */
export function callOf(node: Instr | End): Call | null {
  const op = opOf(node)
  return op?.kind === 'call' || op?.kind === 'apply' ? op : null
}

/** What a call passes on, without the closure that it goes through. */
export const passedBy = (call: Call): readonly Operand[] => (call.kind === 'call' ? call.args : call.args.slice(1))

/** Everything that a block executes, in order. */
export const nodesOf = (block: Block): readonly (Instr | End)[] => [...block.body, block.end]

type Rewrite = (operand: Operand) => Operand

function mapArgs<Node extends { readonly args: readonly Operand[] }>(node: Node, rewrite: Rewrite): Node {
  const args = node.args.map(rewrite)
  // `map` keeps the length, which is all that a tuple of operands promises.
  return args.every((operand, index) => operand === node.args[index]) ? node : { ...node, args } as Node
}

/** Rewrites operands. The result is the same object when no operand changed. */
export function mapInstr(instr: Instr, rewrite: Rewrite): Instr {
  if (instr.kind !== 'let') return mapArgs(instr, rewrite)
  const op = mapArgs(instr.op, rewrite)
  return op === instr.op ? instr : { ...instr, op }
}

export function mapTargets(end: End, rewrite: (target: Target) => Target): End {
  switch (end.kind) {
    case 'return': case 'tail': return end
    case 'jump': {
      const to = rewrite(end.to)
      return to === end.to ? end : { ...end, to }
    }
    case 'branch': {
      const [then, otherwise] = [rewrite(end.then), rewrite(end.else)]
      return then === end.then && otherwise === end.else ? end : { ...end, then, else: otherwise }
    }
  }
}

export function mapEnd(end: End, rewrite: Rewrite): End {
  const outer = mapTargets(end, (target) => mapArgs(target, rewrite))
  switch (outer.kind) {
    case 'jump': return outer
    case 'branch': {
      const test = rewrite(outer.test)
      return test === outer.test ? outer : { ...outer, test }
    }
    case 'return': return mapArgs(outer, rewrite)
    case 'tail': {
      const call = mapArgs(outer.call, rewrite)
      return call === outer.call ? outer : { ...outer, call }
    }
  }
}

export const mapBlocks = (fn: Fn, rewrite: (block: Block) => Block): Fn => {
  const blocks = fn.blocks.map(rewrite)
  return blocks.every((block, index) => block === fn.blocks[index]) ? fn : { ...fn, blocks: nonEmpty(blocks) }
}

export const mapFunctions = (program: Ssa, rewrite: (fn: Fn, index: number) => Fn): Ssa => {
  const functions = program.functions.map(rewrite)
  return functions.every((fn, index) => fn === program.functions[index])
    ? program
    : { functions: nonEmpty(functions) }
}

/** Whether an operation can be dropped when nobody uses its result. Checks before it already did the complaining. */
export const isPure = (op: Op): boolean => op.kind !== 'call' && op.kind !== 'apply' && op.kind !== 'print'

/** Instructions and terminators: what is left to execute. */
export const sizeOfSsa = (program: Ssa): number =>
  program.functions.flatMap((fn) => fn.blocks).reduce((sum, block) => sum + block.body.length + 1, 0)

// --- Writing -------------------------------------------------------------------------------------------------------

const showOperand = (operand: Operand): Doc =>
  operand.kind === 'var' ? variable(operand.name) : constant(String(operand.value))

const label = (name: SymbolId): Doc => token('label', name, name)
const showArgs = (args: readonly Operand[]): Doc => list('(', args.map(showOperand), ')')
const showParams = (params: readonly Param<SymbolId>[]): Doc =>
  list('(', params.map((item) => at(item.id, definition(item.name))), ')')
const showTarget = (target: Target): Doc => doc(label(target.label), showArgs(target.args))

const TEST_NAMES: Readonly<Record<Kind, string>> = { int: 'isInt', bool: 'isBool', array: 'isArray', function: 'isFunction' }

const showCall = (call: Call): Doc => (call.kind === 'call'
  ? doc(keyword('call'), ' ', variable(call.callee), showArgs(call.args))
  : doc(keyword('apply'), ' ', showOperand(call.args[0]), showArgs(passedBy(call))))

function showOp(op: Op): Doc {
  switch (op.kind) {
    case 'copy': return showOperand(op.args[0])
    case 'not': return doc(token('instruction', 'not'), ' ', showOperand(op.args[0]))
    case 'infix': return doc(showOperand(op.args[0]), ' ', operator(op.symbol), ' ', showOperand(op.args[1]))
    case 'get': return doc(showOperand(op.args[0]), '[', showOperand(op.args[1]), ']')
    case 'array': return list('[', op.args.map(showOperand), ']')
    case 'length': return doc(token('instruction', 'length'), showArgs(op.args))
    case 'alloc': return doc(token('instruction', 'zeros'), showArgs(op.args))
    case 'print': return doc(token('instruction', 'print'), showArgs(op.args))
    case 'is': return doc(token('instruction', TEST_NAMES[op.type]), showArgs(op.args))
    case 'closure': {
      const missing = Array.from({ length: op.arity }, () => '_')
      return doc(keyword('closure'), ' ', variable(op.callee), list('(', [...op.args.map(showOperand), ...missing], ')'))
    }
    case 'call': case 'apply': return showCall(op)
  }
}

function showInstr(instr: Instr): Doc {
  switch (instr.kind) {
    case 'let': return doc(definition(instr.name), ' = ', showOp(instr.op))
    case 'set': {
      const [array, index, value] = instr.args.map(showOperand)
      return doc(array!, '[', index!, '] ', operator('<-'), ' ', value!)
    }
    case 'check': {
      const [first, second] = instr.args.map(showOperand)
      switch (instr.demand) {
        case 'bounds': return doc(keyword('check'), ' ', second!, ' ', keyword('in'), ' ', first!)
        case 'length': return doc(keyword('check'), ' ', first!, ' ', operator('>='), ' ', constant('0'))
        case 'arity': return doc(keyword('check'), ' ', first!, ' ', keyword('takes'), ' ', second!)
        case 'comparable': return doc(keyword('check'), ' ', first!, ' ', keyword('is'), ' ', keyword('not'), ' ', token('type', 'function'))
        default: return doc(keyword('check'), ' ', first!, ' ', keyword('is'), ' ', token('type', instr.demand))
      }
    }
  }
}

function showEnd(end: End): Doc {
  switch (end.kind) {
    case 'return': return doc(keyword('return'), ' ', showOperand(end.args[0]))
    case 'tail': return doc(keyword('return'), ' ', showCall(end.call))
    case 'jump': return doc(keyword('jump'), ' ', showTarget(end.to))
    case 'branch':
      return doc(keyword('if'), ' ', showOperand(end.test), ' ', keyword('then'), ' ', showTarget(end.then), ' ',
        keyword('else'), ' ', showTarget(end.else))
  }
}

/** Prints a program. `note` adds something to the right of the line of an instruction, a terminator, or a block. */
export function showSsa(program: Ssa, note: (id: NodeId) => Doc | null = () => null): Doc {
  const row = (id: NodeId, text: Doc) => {
    const beside = note(id)
    return doc(at(id, text), beside && margin(beside))
  }
  const showBlock = (block: Block, header: Doc): Doc =>
    at(block.id, row(block.id, header), nest(newline, join(newline, [
      ...block.body.map((instr) => row(instr.id, showInstr(instr))),
      row(block.end.id, showEnd(block.end)),
    ])))
  const showFn = (fn: Fn): Doc =>
    at(fn.id, join(newline, fn.blocks.map((block, index) => showBlock(block, index === 0
      ? doc(keyword('fun'), ' ', definition(fn.name), showParams(fn.params))
      : doc(label(block.label), showParams(block.params), ':')))))
  return join([newline, newline], program.functions.map(showFn))
}
