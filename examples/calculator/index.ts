/** The smallest complete example: arithmetic, compiled to a stack machine. Start here to write a compiler. */

import {
  at, constant, Cursor, defineCompiler, doc, execute, highlight, join, layout, newline, operator, pass, plan, token,
  type Doc, type Language, type Lexicon, type NodeId, type SourceText,
} from '@miorin/obyczm'

// 1. The languages. Every node has an id, and `show` wraps the text of a node in `at(id, …)`.

type Op = '+' | '*'
type Exp = { readonly id: NodeId } & (
  | { readonly kind: 'number'; readonly value: number }
  | { readonly kind: 'binary'; readonly op: Op; readonly left: Exp; readonly right: Exp }
)

const showExp = (exp: Exp, inProduct = false): Doc => {
  if (exp.kind === 'number') return at(exp.id, constant(String(exp.value)))
  const { op, left, right } = exp
  const text = at(exp.id, showExp(left, op === '*'), ' ', operator(op), ' ', showExp(right, op === '*'))
  return inProduct && op === '+' ? doc('(', text, ')') : text
}
const sizeOf = (exp: Exp): number => (exp.kind === 'number' ? 1 : 1 + sizeOf(exp.left) + sizeOf(exp.right))
const compute = (op: Op, left: number, right: number): number => (op === '+' ? left + right : left * right)
const evaluate = (exp: Exp): number =>
  (exp.kind === 'number' ? exp.value : compute(exp.op, evaluate(exp.left), evaluate(exp.right)))

const EXPRESSION: Language<Exp> = {
  id: 'expression', title: 'Expression', size: sizeOf,
  show: (exp) => ({ view: layout(showExp(exp)) }),
  run: (exp, _, fuel) => execute(fuel, () => String(evaluate(exp))),
}

type Instruction = { readonly id: NodeId } & ({ readonly kind: 'push'; readonly value: number } | { readonly kind: 'apply'; readonly op: Op })
interface Code { readonly instructions: readonly Instruction[] }

const CODE: Language<Code> = {
  id: 'code', title: 'Stack machine',
  size: ({ instructions }) => instructions.length,
  show: ({ instructions }) => ({
    view: layout(join(newline, instructions.map((item) => at(item.id, item.kind === 'push'
      ? doc(token('instruction', 'push'), ' ', constant(String(item.value)))
      : token('instruction', item.op === '+' ? 'add' : 'mul'))))),
  }),
  run: ({ instructions }, _, fuel) => execute(fuel, (machine) => {
    const stack: number[] = []
    for (const item of instructions) {
      machine.step()
      stack.push(item.kind === 'push' ? item.value : compute(item.op, stack.pop()!, stack.pop()!))
    }
    return String(stack.pop())
  }),
}

// 2. The passes. `fresh(parent)` names a new node and remembers what it was made from.

const LEXICON: Lexicon = { rules: [[/[0-9]+/, 'constant'], [/[+*]/, 'operator'], [/[()]/, 'punctuation']], words: {} }

const PARSE = pass({
  id: 'parse', title: 'Parse', role: 'parse', output: EXPRESSION, summary: 'Reads sums and products.',
  run: (context, { text }: SourceText): Exp => {
    const cursor = new Cursor(text, LEXICON, context)
    const binary = (op: Op, operand: () => Exp) => (): Exp => {
      const { from } = cursor.peek()
      let left = operand()
      while (cursor.accept(op)) {
        const right = operand()
        const id = context.fresh()
        context.locate(id, from, cursor.behind)
        left = { id, kind: 'binary', op, left, right }
      }
      return left
    }
    const atom = (): Exp => {
      if (cursor.accept('(')) {
        const inner = sum()
        cursor.expect(')')
        return inner
      }
      const { text: digits, from, to } = cursor.expectRole('constant', 'a number')
      const id = context.fresh()
      context.locate(id, from, to)
      return { id, kind: 'number', value: Number(digits) }
    }
    const sum = binary('+', binary('*', atom))
    const exp = sum()
    if (!cursor.done) cursor.reject('Expected the end')
    return exp
  },
})

const FOLD = pass({
  id: 'fold', title: 'Fold constants', role: 'optimize', output: EXPRESSION, summary: 'Computes products ahead of time.',
  run: (context, exp: Exp): Exp => {
    const fold = (item: Exp): Exp => {
      if (item.kind === 'number') return item
      const [left, right] = [fold(item.left), fold(item.right)]
      if (item.op === '+' || left.kind !== 'number' || right.kind !== 'number') return { ...item, left, right }
      const id = context.fresh(item.id, left.id, right.id)
      context.applied('product', `${left.value} times ${right.value} is ${left.value * right.value}.`, item.id, id)
      return { id, kind: 'number', value: left.value * right.value }
    }
    return fold(exp)
  },
})

const EMIT = pass({
  id: 'emit', title: 'Emit', role: 'emit', output: CODE, summary: 'Writes operands before operators.',
  run: (context, exp: Exp): Code => {
    const emit = (item: Exp): readonly Instruction[] => (item.kind === 'number'
      ? [{ id: context.fresh(item.id), kind: 'push', value: item.value }]
      : [...emit(item.left), ...emit(item.right), { id: context.fresh(item.id), kind: 'apply', op: item.op }])
    return { instructions: emit(exp) }
  },
})

// 3. The compiler is ordinary code that runs passes through the recorder.

export default defineCompiler({
  id: 'calc', title: 'Calculator',
  summary: 'Arithmetic for a stack machine. The whole compiler is one short file.',
  examples: [{ title: 'Sum of products', source: '2 * 3 + 4 * (5 + 6)\n' }],
  controls: { plan: plan('Optimizations', { fold: FOLD }, [{ title: 'All', plan: ['fold'] }, { title: 'None', plan: [] }]) },
  highlight: (text) => highlight(text, LEXICON),
  compile: (recorder, source, settings) => {
    const parsed = recorder.run(PARSE, source)
    recorder.run(EMIT, settings.plan.length > 0 ? recorder.run(FOLD, parsed) : parsed)
  },
})
