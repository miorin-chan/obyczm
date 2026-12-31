/** The part of x86-64 that the compiler uses, in the notation of Intel. */

import {
  at, constant, doc, join, nest, newline, operator, token,
  type Doc, type DocLike, type NodeId, type SymbolId,
} from '@miorin/obyczm'
import type { Register } from './registers.ts'
import type { Failure } from './value.ts'

/** A register, together with the variable it holds at that moment. */
export interface RegisterOperand {
  readonly kind: 'register'
  readonly register: Register
  readonly holds?: SymbolId
}

/** The word at `base + 4 * index + offset`. A tagged index is twice the real one, so four steps make one word. */
export interface MemoryOperand {
  readonly kind: 'memory'
  readonly base: RegisterOperand
  readonly index?: RegisterOperand
  readonly offset: number
  readonly holds?: SymbolId
}

export interface Immediate {
  readonly kind: 'immediate'
  readonly value: bigint
}

export type Location = RegisterOperand | MemoryOperand
export type Source = Location | Immediate

/** Functions of the runtime system. The failing ones never return. */
export type Runtime = 'print' | 'new_array' | 'new_closure' | `fail_${Failure}`

export interface Label {
  readonly kind: 'label'
  readonly name: SymbolId
}

/** Where a jump or a call goes. A closure keeps the address of its code in memory. */
export type Place = Label | { readonly kind: 'runtime'; readonly name: Runtime } | MemoryOperand

/** `b` and `ae` compare without sign, the others with it. */
export type Condition = 'e' | 'ne' | 'l' | 'le' | 'g' | 'ge' | 'be' | 'ae'

export type Instruction = { readonly id: NodeId } & (
  | {
      readonly op: 'mov' | 'add' | 'sub' | 'imul' | 'and' | 'or' | 'xor' | 'sar' | 'cmp' | 'test'
      readonly to: Location
      readonly from: Source
    }
  | { readonly op: 'cmov'; readonly condition: Condition; readonly to: RegisterOperand; readonly from: Location }
  /** Takes the address of code. */
  | { readonly op: 'lea'; readonly to: RegisterOperand; readonly from: Label }
  | { readonly op: 'jmp'; readonly condition: Condition | null; readonly to: Place }
  | { readonly op: 'call'; readonly to: Place }
  | { readonly op: 'ret' }
)

export interface AsmBlock {
  readonly id: NodeId
  readonly label: SymbolId
  readonly body: readonly Instruction[]
}

export interface AsmFunction {
  readonly id: NodeId
  readonly name: SymbolId
  /** Control falls from the end of one block into the next. */
  readonly blocks: readonly AsmBlock[]
}

export interface Asm {
  readonly functions: readonly AsmFunction[]
}

export const register = (name: Register, holds?: SymbolId): RegisterOperand =>
  (holds === undefined ? { kind: 'register', register: name } : { kind: 'register', register: name, holds })
export const immediate = (value: bigint): Immediate => ({ kind: 'immediate', value })

export function sameLocation(a: Source, b: Source): boolean {
  if (a.kind === 'register') return b.kind === 'register' && a.register === b.register
  if (a.kind === 'immediate') return b.kind === 'immediate' && a.value === b.value
  return b.kind === 'memory' && a.base.register === b.base.register && a.offset === b.offset
    && a.index?.register === b.index?.register
}

// --- Writing -------------------------------------------------------------------------------------------------------

const showRegister = ({ register: name, holds }: RegisterOperand): Doc => token('register', name, holds)

function showSource(source: Source): Doc {
  switch (source.kind) {
    case 'register': return showRegister(source)
    case 'immediate': return constant(String(source.value))
    case 'memory': {
      const { base, index, offset, holds } = source
      const parts: DocLike[] = [showRegister(base)]
      if (index) parts.push(' + ', showRegister(index), operator('*'), constant('4'))
      if (offset !== 0) parts.push(offset < 0 ? ' - ' : ' + ', constant(String(Math.abs(offset))))
      // A stack slot stands for its variable, so its address is colored like one.
      return holds === undefined ? doc('[', parts, ']') : doc(token('register', '[', holds), parts, token('register', ']', holds))
    }
  }
}

function showPlace(place: Place): Doc {
  switch (place.kind) {
    case 'label': return token('label', place.name, place.name)
    case 'runtime': return token('label', place.name)
    case 'memory': return showSource(place)
  }
}

const mnemonic = (name: string, ...operands: readonly Doc[]): Doc =>
  operands.length === 0
    ? token('instruction', name)
    : doc(token('instruction', name), ' '.repeat(Math.max(1, 6 - name.length)), join(', ', operands))

function showInstruction(instruction: Instruction): Doc {
  switch (instruction.op) {
    case 'cmov': return mnemonic(`cmov${instruction.condition}`, showRegister(instruction.to), showSource(instruction.from))
    case 'lea': return mnemonic('lea', showRegister(instruction.to), doc('[', showPlace(instruction.from), ']'))
    case 'jmp': return mnemonic(instruction.condition ? `j${instruction.condition}` : 'jmp', showPlace(instruction.to))
    case 'call': return mnemonic('call', showPlace(instruction.to))
    case 'ret': return mnemonic('ret')
    default: return mnemonic(instruction.op, showSource(instruction.to), showSource(instruction.from))
  }
}

export const showAsm = ({ functions }: Asm): Doc =>
  join([newline, newline], functions.map((fn) =>
    at(fn.id, join(newline, fn.blocks.map((block) =>
      at(block.id, token('label', block.label, block.label), ':',
        nest(block.body.map((item) => doc(newline, at(item.id, showInstruction(item)))))))))))

export const sizeOfAsm = ({ functions }: Asm): number =>
  functions.flatMap((fn) => fn.blocks).reduce((sum, block) => sum + block.body.length, 0)
