/** Runtime values and the rules every stage must agree on, from the surface language down to the machine. */

import type { Machine } from '@miorin/obyczm'
import type { Builtin, Comparison, Infix } from './syntax.ts'

/** Integers, booleans, arrays, and functions. Arrays are shared, and `===` tells whether two are the same one. */
export type Value = bigint | boolean | Value[] | FunctionValue

/** A function as a value. Each stage has a form of its own for what is inside. */
export interface FunctionValue {
  readonly arity: number
}

export type Kind = 'int' | 'bool' | 'array' | 'function'
export const KINDS: readonly Kind[] = ['int', 'bool', 'array', 'function']
export const KIND_NAMES: Readonly<Record<Kind, string>> = {
  int: 'an integer', bool: 'a boolean', array: 'an array', function: 'a function',
}

export function kindOf(value: Value): Kind {
  switch (typeof value) {
    case 'bigint': return 'int'
    case 'boolean': return 'bool'
    default: return Array.isArray(value) ? 'array' : 'function'
  }
}

/** What an operation can demand of the kind of an operand. */
export type KindDemand = Kind | 'comparable'
/**
 * The kinds that satisfy each demand. Nobody can tell whether two functions do the same, and comparing their closures
 * would show how often the compiler makes one. So functions cannot be compared, and it is free to copy and drop them.
 */
export const ACCEPTED: Readonly<Record<KindDemand, readonly Kind[]>> = {
  int: ['int'], bool: ['bool'], array: ['array'], function: ['function'], comparable: ['int', 'bool', 'array'],
}

/** Ways a program can stop early. The machine code has one exit for each. */
export type Failure = KindDemand | 'length' | 'bounds' | 'arity'
export const FAILURES: Readonly<Record<Failure, string>> = {
  int: 'Expected an integer.',
  bool: 'Expected a boolean.',
  array: 'Expected an array.',
  function: 'Expected a function.',
  comparable: 'Functions cannot be compared.',
  length: 'An array cannot have a negative length.',
  bounds: 'The index is out of bounds.',
  arity: 'The number of arguments is wrong.',
}

export const isKindDemand = (demand: Failure): demand is KindDemand => Object.hasOwn(ACCEPTED, demand)

/** Arithmetic wraps around at 63 bits, which is what a tagged 64-bit word can hold. */
export const wrap = (value: bigint): bigint => BigInt.asIntN(63, value)

export function compare(symbol: Comparison, left: Value, right: Value): boolean {
  switch (symbol) {
    case '<': return (left as bigint) < (right as bigint)
    case '<=': return (left as bigint) <= (right as bigint)
    case '>': return (left as bigint) > (right as bigint)
    case '>=': return (left as bigint) >= (right as bigint)
    case '==': return left === right
    case '!=': return left !== right
  }
}

/** What an infix operator requires of both operands. */
export function operandDemand(symbol: Infix): 'int' | 'bool' | 'comparable' {
  switch (symbol) {
    case '+': case '-': case '*': case '<': case '<=': case '>': case '>=': return 'int'
    case '&&': case '||': return 'bool'
    case '==': case '!=': return 'comparable'
  }
}

/** Applies an infix operator to operands that already have the right kind. */
export function applyInfix(symbol: Infix, left: Value, right: Value): Value {
  switch (symbol) {
    case '+': return wrap((left as bigint) + (right as bigint))
    case '-': return wrap((left as bigint) - (right as bigint))
    case '*': return wrap((left as bigint) * (right as bigint))
    case '&&': return (left as boolean) && (right as boolean)
    case '||': return (left as boolean) || (right as boolean)
    default: return compare(symbol, left, right)
  }
}

/** The kind a type test asks about. */
export const TESTED: Readonly<Partial<Record<Builtin, Kind>>> = {
  isInt: 'int', isBool: 'bool', isArray: 'array', isFunction: 'function',
}

export const checkKind = (machine: Machine, demand: KindDemand, value: Value): void => {
  if (!ACCEPTED[demand].includes(kindOf(value))) machine.fail(FAILURES[demand])
}

export const checkLength = (machine: Machine, value: Value): void => {
  if ((value as bigint) < 0n) machine.fail(FAILURES.length)
}

export const checkBounds = (machine: Machine, array: Value, index: Value): void => {
  if ((index as bigint) < 0n || (index as bigint) >= BigInt((array as Value[]).length)) machine.fail(FAILURES.bounds)
}

export const checkArity = (machine: Machine, target: Value, passed: number): void => {
  if ((target as FunctionValue).arity !== passed) machine.fail(FAILURES.arity)
}

/** An array takes a cell for its length and one for each item. */
export function allocate(machine: Machine, length: Value): Value[] {
  machine.allocate(Number(length) + 1)
  return Array.from({ length: Number(length) }, () => 0n)
}

export function allocateItems(machine: Machine, items: readonly Value[]): Value[] {
  machine.allocate(items.length + 1)
  return [...items]
}

/** A closure takes a cell for its code, one for the number of its arguments, and one for each value that it keeps. */
export const allocateClosure = (machine: Machine, kept: number): void => machine.allocate(kept + 2)

export function showValue(value: Value, outer: readonly Value[] = []): string {
  if (typeof value !== 'object') return String(value)
  if (!Array.isArray(value)) return '<function>'
  if (outer.includes(value)) return '<loop>'
  return `[${value.map((item) => showValue(item, [...outer, value])).join(', ')}]`
}

/** Reads the array that `main` receives: integers and booleans separated by spaces. */
export function readInput(machine: Machine, input: string): (bigint | boolean)[] {
  return input.split(/[\s,]+/).filter((word) => word !== '').map((word) => {
    if (word === 'true' || word === 'false') return word === 'true'
    if (!/^[+-]?\d+$/.test(word)) return machine.fail(`The input "${word}" is neither an integer nor a boolean.`)
    return wrap(BigInt(word))
  })
}
