import { execute, type Evaluation, type Machine, type SymbolId } from '@miorin/obyczm'
import { callOf, type Block, type Call, type Fn, type Instr, type Op, type Operand, type Ssa, type Target } from './ssa.ts'
import {
  allocate, allocateClosure, allocateItems, applyInfix, checkArity, checkBounds, checkKind, checkLength, isKindDemand, kindOf,
  readInput, showValue, type FunctionValue, type Value,
} from './value.ts'

interface Closure extends FunctionValue {
  readonly callee: SymbolId
  readonly kept: readonly Value[]
}

interface Frame {
  readonly fn: Fn
  readonly values: Map<SymbolId, Value>
  block: Block
  index: number
  /** Where the caller wants the result of the call it is waiting for. */
  awaiting: SymbolId | null
}

export const runSsa = (program: Ssa, input: string, fuel: number): Evaluation =>
  execute(fuel, (machine) => {
    const functions = new Map(program.functions.map((fn) => [fn.name, fn]))
    const enter = (name: SymbolId, args: readonly Value[]): Frame => {
      const fn = functions.get(name)
      if (fn?.params.length !== args.length) throw new Error(`"${name}" cannot be called with ${args.length} arguments`)
      return {
        fn, block: fn.blocks[0], index: 0, awaiting: null,
        values: new Map(fn.params.map((item, index) => [item.name, args[index]!])),
      }
    }
    const call = (frame: Frame, target: Call): Frame => {
      const args = target.args.map((arg) => read(frame, arg))
      if (target.kind === 'call') return enter(target.callee, args)
      const { callee, kept } = args[0] as Closure
      return enter(callee, [...kept, ...args.slice(1)])
    }
    const jump = (frame: Frame, target: Target) => {
      const block = frame.fn.blocks.find((item) => item.label === target.label)
      if (!block) throw new Error(`there is no block "${target.label}"`)
      const args = target.args.map((arg) => read(frame, arg))
      block.params.forEach((item, index) => frame.values.set(item.name, args[index]!))
      frame.block = block
      frame.index = 0
    }

    const main = program.functions[0]
    const stack = [enter(main.name, [readInput(machine, input)])]
    for (;;) {
      const frame = stack.at(-1)!
      machine.step()
      const instr = frame.block.body[frame.index]
      if (instr) {
        frame.index++
        const made = callOf(instr)
        if (made && instr.kind === 'let') {
          frame.awaiting = instr.name
          stack.push(call(frame, made))
        } else perform(machine, frame, instr)
        continue
      }
      const { end } = frame.block
      switch (end.kind) {
        case 'jump': jump(frame, end.to); break
        case 'branch': jump(frame, read(frame, end.test) ? end.then : end.else); break
        case 'tail': stack[stack.length - 1] = call(frame, end.call); break
        case 'return': {
          const value = read(frame, end.args[0])
          stack.pop()
          const caller = stack.at(-1)
          if (!caller) return showValue(value)
          caller.values.set(caller.awaiting!, value)
        }
      }
    }
  })

function read(frame: Frame, operand: Operand): Value {
  if (operand.kind === 'const') return operand.value
  const value = frame.values.get(operand.name)
  if (value === undefined) throw new Error(`"${operand.name}" has no value`)
  return value
}

function perform(machine: Machine, frame: Frame, instr: Instr): void {
  const values = (instr.kind === 'let' ? instr.op.args : instr.args).map((arg) => read(frame, arg))
  const [first, second, third] = values as [Value, Value, Value]
  switch (instr.kind) {
    case 'let': frame.values.set(instr.name, compute(machine, instr.op, values)); return
    case 'set': (first as Value[])[Number(second)] = third; return
    case 'check':
      if (isKindDemand(instr.demand)) checkKind(machine, instr.demand, first)
      else if (instr.demand === 'length') checkLength(machine, first)
      else if (instr.demand === 'arity') checkArity(machine, first, Number(second))
      else checkBounds(machine, first, second)
  }
}

function compute(machine: Machine, op: Op, values: readonly Value[]): Value {
  const [first, second] = values as readonly [Value, Value]
  switch (op.kind) {
    case 'copy': return first
    case 'not': return !first
    case 'infix': return applyInfix(op.symbol, first, second)
    case 'is': return kindOf(first) === op.type
    case 'length': return BigInt((first as Value[]).length)
    case 'alloc': return allocate(machine, first)
    case 'array': return allocateItems(machine, values)
    case 'get': return (first as Value[])[Number(second)]!
    case 'print': machine.print(showValue(first)); return first
    case 'closure': {
      allocateClosure(machine, values.length)
      const closure: Closure = { callee: op.callee, arity: op.arity, kept: values }
      return closure
    }
    case 'call': case 'apply': throw new Error('calls are handled by the caller')
  }
}
