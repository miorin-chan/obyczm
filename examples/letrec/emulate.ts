/** Runs machine code: registers, a flat memory with a heap and a stack, and the runtime functions. */

import { execute, MEMORY_BUDGET, type Evaluation, type Machine, type SymbolId } from '@miorin/obyczm'
import { PRESERVED, REGISTERS, type Register } from './registers.ts'
import {
  ARITY_OFFSET, CODE_OFFSET, encode, FALSE, ITEMS_OFFSET, LENGTH_OFFSET, TAG_BITS, TAGS, TRUE,
} from './select.ts'
import { allocateClosure, FAILURES, readInput, showValue, type Failure, type Value } from './value.ts'
import type { Asm, Condition, Instruction, Label, MemoryOperand, Runtime, Source } from './x86.ts'

const STACK_WORDS = 1 << 18
/** Addresses start here, so that small numbers used as addresses are caught. */
const BASE = 0x10000n
const WORD = 8n
/** What a call leaves behind in registers that it need not preserve. */
const GARBAGE = 0x5a5a_5a5a_5a5an
const RETURN_TO_HOST = -1n

/** What the last comparison saw. Any other arithmetic makes the flags meaningless for this compiler. */
type Flags = null | { readonly kind: 'cmp' | 'test'; readonly left: bigint; readonly right: bigint }

export const runAsm = (asm: Asm, input: string, fuel: number): Evaluation =>
  execute(fuel, (machine) => new Processor(machine, asm).run(input))

class Processor {
  readonly #machine: Machine
  readonly #code: readonly Instruction[]
  readonly #entries: ReadonlyMap<SymbolId, number>
  readonly #positions: ReadonlySet<number>
  readonly #registers = new Map<Register, bigint>(REGISTERS.map((name) => [name, GARBAGE]))
  readonly #memory = new BigInt64Array(MEMORY_BUDGET + STACK_WORDS)
  #free = 0
  #flags: Flags = null
  #next = 0

  constructor(machine: Machine, asm: Asm) {
    this.#machine = machine
    const blocks = asm.functions.flatMap((fn) => fn.blocks)
    this.#code = blocks.flatMap((block) => block.body)
    let position = 0
    this.#entries = new Map(blocks.map((block) => {
      const entry = [block.label, position] as const
      position += block.body.length
      return entry
    }))
    this.#positions = new Set(this.#entries.values())
  }

  run(input: string): string {
    const items = readInput(this.#machine, input)
    const array = this.#allocate(BigInt(items.length))
    const first = this.#index(array + BigInt(ITEMS_OFFSET))
    items.forEach((item, index) => { this.#memory[first + index] = encode(item) })
    this.#registers.set('rdi', array)
    this.#setStack(BASE + BigInt(this.#memory.length) * WORD)
    this.#push(RETURN_TO_HOST)
    for (;;) {
      this.#machine.step()
      const instruction = this.#code[this.#next++]
      if (!instruction) throw new Error('execution ran past the end of the code')
      const finished = this.#perform(instruction)
      if (finished) return showValue(this.#decode(this.#registers.get('rax')!, new Map()))
    }
  }

  /** Performs one instruction. The answer is whether the program returned to its host. */
  #perform(instruction: Instruction): boolean {
    switch (instruction.op) {
      case 'mov': this.#write(instruction.to, this.#read(instruction.from)); return false
      case 'cmp': case 'test':
        this.#flags = { kind: instruction.op, left: this.#read(instruction.to), right: this.#read(instruction.from) }
        return false
      case 'cmov':
        if (this.#holds(instruction.condition)) this.#write(instruction.to, this.#read(instruction.from))
        return false
      case 'lea': this.#write(instruction.to, BigInt(this.#target(instruction.from))); return false
      case 'jmp':
        if (instruction.condition && !this.#holds(instruction.condition)) return false
        if (instruction.to.kind === 'runtime') this.#call(instruction.to.name)
        else this.#next = this.#target(instruction.to)
        return false
      case 'call':
        if (this.#registers.get('rsp')! % 16n !== 0n) throw new Error('the stack is not aligned at a call')
        if (instruction.to.kind === 'runtime') this.#call(instruction.to.name)
        else {
          const target = this.#target(instruction.to)
          this.#push(BigInt(this.#next))
          this.#next = target
        }
        return false
      case 'ret': {
        const stack = this.#registers.get('rsp')!
        const target = this.#memory[this.#index(stack)]!
        this.#setStack(stack + WORD)
        if (target === RETURN_TO_HOST) return true
        this.#next = Number(target)
        return false
      }
      default: {
        const [left, right] = [this.#read(instruction.to), this.#read(instruction.from)]
        this.#write(instruction.to, compute(instruction.op, left, right))
        this.#flags = null
        return false
      }
    }
  }

  #call(name: Runtime): void {
    const argument = this.#registers.get('rdi')!
    let result: bigint
    switch (name) {
      case 'print':
        this.#machine.print(showValue(this.#decode(argument, new Map())))
        result = argument
        break
      case 'new_array': result = this.#allocate(argument >> 1n); break
      case 'new_closure':
        allocateClosure(this.#machine, Number(argument >> 1n))
        result = this.#reserve(Number(argument >> 1n) + 2) - BigInt(CODE_OFFSET)
        break
      default: this.#machine.fail(FAILURES[name.slice('fail_'.length) as Failure])
    }
    for (const register of REGISTERS) {
      if (register !== 'rsp' && !PRESERVED.has(register)) this.#registers.set(register, GARBAGE)
    }
    this.#registers.set('rax', result)
    this.#flags = null
  }

  #allocate(length: bigint): bigint {
    this.#machine.allocate(Number(length) + 1)
    const address = this.#reserve(Number(length) + 1)
    this.#memory[this.#index(address)] = length << 1n
    return address - BigInt(LENGTH_OFFSET)
  }

  /** Takes words from the heap. The answer is the address of the first one. */
  #reserve(words: number): bigint {
    const address = BASE + BigInt(this.#free) * WORD
    this.#free += words
    return address
  }

  /** The position of the code that a label names, or whose address stands in memory. */
  #target(place: Label | MemoryOperand): number {
    if (place.kind === 'memory') {
      const position = Number(this.#read(place))
      if (!this.#positions.has(position)) throw new Error(`${position} is not the address of code to call`)
      return position
    }
    const entry = this.#entries.get(place.name)
    if (entry === undefined) throw new Error(`there is no label "${place.name}"`)
    return entry
  }

  #push(value: bigint): void {
    const stack = this.#registers.get('rsp')! - WORD
    this.#setStack(stack)
    this.#memory[this.#index(stack)] = value
  }

  /** The stack grows towards the heap. Reaching it means that the recursion is too deep. */
  #setStack(address: bigint): void {
    if (address < BASE + BigInt(MEMORY_BUDGET) * WORD) this.#machine.exhaust('memory')
    this.#registers.set('rsp', address)
  }

  #index(address: bigint): number {
    const offset = address - BASE
    if (offset % WORD !== 0n || offset < 0n || offset >= BigInt(this.#memory.length) * WORD) {
      throw new Error(`${address} is not the address of a word`)
    }
    return Number(offset / WORD)
  }

  #address({ base, index, offset }: MemoryOperand): bigint {
    const scaled = index ? this.#registers.get(index.register)! * 4n : 0n
    return BigInt.asIntN(64, this.#registers.get(base.register)! + scaled + BigInt(offset))
  }

  #read(source: Source): bigint {
    switch (source.kind) {
      case 'register': return this.#registers.get(source.register)!
      case 'immediate': return source.value
      case 'memory': return this.#memory[this.#index(this.#address(source))]!
    }
  }

  #write(to: Exclude<Source, { readonly kind: 'immediate' }>, value: bigint): void {
    if (to.kind === 'memory') this.#memory[this.#index(this.#address(to))] = value
    else if (to.register === 'rsp') this.#setStack(value)
    else this.#registers.set(to.register, value)
  }

  #holds(condition: Condition): boolean {
    const flags = this.#flags
    if (!flags) throw new Error('a condition was read that no comparison had set')
    const { kind, left, right } = flags
    const [a, b] = kind === 'cmp' ? [left, right] : [left & right, 0n]
    switch (condition) {
      case 'e': return a === b
      case 'ne': return a !== b
      case 'l': return a < b
      case 'le': return a <= b
      case 'g': return a > b
      case 'ge': return a >= b
      case 'be': return BigInt.asUintN(64, a) <= BigInt.asUintN(64, b)
      case 'ae': return BigInt.asUintN(64, a) >= BigInt.asUintN(64, b)
    }
  }

  /** Reads a value back. Arrays that were seen before stay the same array, so that loops can be shown. */
  #decode(word: bigint, seen: Map<bigint, Value[]>): Value {
    if ((word & 1n) === 0n) return word >> 1n
    if (word === TRUE || word === FALSE) return word === TRUE
    if ((word & TAG_BITS) === TAGS.function) return { arity: Number(this.#memory[this.#index(word + BigInt(ARITY_OFFSET))]! >> 1n) }
    const known = seen.get(word)
    if (known) return known
    const start = this.#index(word + BigInt(LENGTH_OFFSET))
    const items: Value[] = []
    seen.set(word, items)
    const length = Number(this.#memory[start]! >> 1n)
    for (let index = 0; index < length; index++) items.push(this.#decode(this.#memory[start + 1 + index]!, seen))
    return items
  }
}

function compute(op: 'add' | 'sub' | 'imul' | 'and' | 'or' | 'xor' | 'sar', left: bigint, right: bigint): bigint {
  switch (op) {
    case 'add': return BigInt.asIntN(64, left + right)
    case 'sub': return BigInt.asIntN(64, left - right)
    case 'imul': return BigInt.asIntN(64, left * right)
    case 'and': return left & right
    case 'or': return left | right
    case 'xor': return left ^ right
    case 'sar': return left >> right
  }
}
