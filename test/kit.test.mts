import assert from 'node:assert/strict'
import { test } from 'node:test'
import calc from '../examples/calculator/index.ts'
import {
  acceptSettings, at, choice, defineCompiler, doc, execute, group, highlight, layout, line, margin, nest, newline, pass, plan,
  range, record, SOURCE, token, tokenize, type Language, type SourceText,
} from '../src/kit/index.ts'
import { nodeId, symbolId, type NodeId } from '../src/trace/index.ts'
import { compile, textOf } from './support/compile.mts'

const word = (text: string) => token('plain', text)

test('a group stays on one line if what follows it on that line fits as well', () => {
  const items = group('[', nest(line, word('aaa'), line, word('bbb')), line, ']')
  assert.equal(textOf(layout(doc(items, ';'), 14)), '[ aaa bbb ];')
  assert.equal(textOf(layout(doc(items, ';;;'), 13)), '[\n  aaa\n  bbb\n];;;')
})

test('nodes keep their place through line breaks, outer ones first', () => {
  const [outer, inner] = [nodeId('outer'), nodeId('inner')]
  const { regions } = layout(at(outer, word('a'), nest(newline, at(inner, word('bc'))), word('d')))
  assert.deepEqual(regions, [
    { node: outer, from: { line: 0, column: 0 }, to: { line: 1, column: 5 } },
    { node: inner, from: { line: 1, column: 2 }, to: { line: 1, column: 4 } },
  ])
})

test('margin notes line up to the right of the widest line that has one', () => {
  assert.equal(
    textOf(layout(doc(word('a'), margin(word('x')), newline, word('long'), margin(word('y')), newline, word('the longest')))),
    'a      x\nlong   y\nthe longest',
  )
})

test('highlighting keeps every character, also those no rule knows', () => {
  const lexicon = { rules: [[/[a-z]+/, 'name'], [/--.*/, 'comment']] as const, words: { let: 'keyword' as const } }
  const text = 'let  x ? -- note\n\n  y'
  const lines = highlight(text, lexicon)
  assert.equal(lines.map((tokens) => tokens.map((item) => item.text).join('')).join('\n'), text)
  assert.deepEqual(tokenize(text, lexicon).map((item) => item.role), ['keyword', 'name', 'plain', 'comment', 'name'])
})

test('a lexeme can span lines, and what follows it is still in its place', () => {
  const lexicon = { rules: [[/\/\*[^]*?\*\//, 'comment'], [/[a-z]+/, 'name']] as const, words: {} }
  const [comment, name] = tokenize('a /* b\n\n c */ d', lexicon).slice(1)
  assert.deepEqual([comment!.from, comment!.to], [{ line: 0, column: 2 }, { line: 2, column: 5 }])
  assert.deepEqual([name!.from, name!.to], [{ line: 2, column: 6 }, { line: 2, column: 7 }])
})

test('a known variable is one lexeme, whatever the rules make of its name', () => {
  const lexicon = { rules: [[/[a-z]+/, 'name'], [/#/, 'operator'], [/\d+/, 'constant']] as const, words: { let: 'keyword' as const } }
  const [x, y] = [symbolId('x'), symbolId('y')]
  const known = new Map([[4, { length: 3, symbol: x, role: 'definition' as const }], [8, { length: 3, symbol: y }], [12, { length: 1, symbol: x }]])
  assert.deepEqual(tokenize('let let x#1 x', lexicon, known).map(({ text, role, symbol }) => [text, role, symbol]),
    [['let', 'keyword', undefined], ['let', 'definition', x], ['x#1', 'name', y], ['x', 'name', x]])
  assert.deepEqual(highlight('let let x#1 x', lexicon, known).flat().flatMap(({ symbol }) => symbol ?? []), [x, y, x])
})

test('a rule can ignore the case and name classes of characters', () => {
  const lexicon = { rules: [[/let/i, 'keyword'], [/\p{L}+/gu, 'name']], words: {} } as const
  assert.deepEqual(tokenize('LET größe', lexicon).map(({ text, role }) => `${role} ${text}`), ['keyword LET', 'name größe'])
})

test('a pass that changes nothing adds no artifact, and its caller gets the input back', () => {
  const { trace } = compile(calc, '1 + 2')
  assert.deepEqual(trace.artifacts.map(({ id }) => id), ['source@0', 'expression@1', 'code@2'])
  assert.deepEqual(trace.runs[1]!.result, { kind: 'unchanged', output: 'expression@1' })
})

test('a rejected program keeps the steps before and says where the problem is', () => {
  const { trace, diagnostics } = compile(calc, '1 +\n  * 2')
  assert.deepEqual(trace.artifacts.map(({ id }) => id), ['source@0'])
  assert.deepEqual(diagnostics, [
    { message: 'Expected a number, but found "*".', at: { from: { line: 1, column: 2 }, to: { line: 1, column: 3 } } },
  ])
})

test('a mistake in the compiler itself is not mistaken for a rejected program', () => {
  const language: Language<SourceText> = { ...SOURCE, show: () => { throw new Error('broken') }, size: () => 0 }
  const step = pass({ id: 'step', title: '', role: 'lower', summary: '', output: language, run: (_, source: SourceText) => ({ ...source }) })
  const broken = { ...calc, controls: {}, compile: defineCompiler({ ...calc, controls: {}, compile: (recorder, source) => { recorder.run(step, source) } }).compile }
  assert.throws(() => record(broken, '', {}), /broken/)
  const stranger = { ...broken, compile: defineCompiler({ ...broken, compile: (recorder) => { recorder.run(step, { text: 'elsewhere' }) } }).compile }
  assert.throws(() => record(stranger, '', {}), /no recorded pass produced/)
})

test('the source text knows the nodes that a parser located and the symbols that a resolver found', () => {
  interface Name { readonly id: NodeId }
  const names: Language<Name> = { id: 'name', title: '', size: () => 1, show: ({ id }) => ({ view: layout(at(id, word('x'))) }) }
  const parse = pass({
    id: 'parse', title: '', role: 'parse', summary: '', output: names,
    run: (context, _: SourceText): Name => {
      const id = context.fresh()
      context.locate(id, { line: 0, column: 0 }, { line: 0, column: 5 })
      context.refer(id, context.name('b'))
      return { id }
    },
  })
  const { trace } = record(defineCompiler({
    ...calc, controls: {}, compile: (recorder, source) => { recorder.run(parse, source) },
    highlight: (text) => highlight(text, { rules: [[/[a-z]+/, 'name']], words: { let: 'keyword' } }),
  }), 'let b', {})
  const [{ view }] = trace.artifacts as [(typeof trace.artifacts)[number]]
  assert.ok(view.kind === 'text')
  assert.deepEqual(view.lines[0]!.map((item) => [item.text, item.symbol]), [['let', undefined], [' ', undefined], ['b', 'b']])
  assert.equal(view.regions.length, 1)
})

test('settings are kept where a compiler accepts them and replaced where it does not', () => {
  const controls = { passes: plan('', { fold: { id: '', title: '', role: 'optimize', summary: '' } }, [{ title: 'All', plan: ['fold'] }]), count: range('', 1, 3, 2) }
  assert.deepEqual(acceptSettings(controls, { passes: ['fold', 'fold'], count: 3 }), { passes: ['fold', 'fold'], count: 3 })
  assert.deepEqual(acceptSettings(controls, { passes: ['melt'], count: 4 }), { passes: ['fold'], count: 2 })
  assert.deepEqual(acceptSettings(controls, { passes: ['toString'], count: 1.5 }), { passes: ['fold'], count: 2 })
  const info = { id: '', title: '', role: 'optimize', summary: '' } as const
  const fixed = plan('', { a: info, b: info, c: info }, [], 'fixed')
  assert.deepEqual([['a', 'c'], ['c', 'a'], ['a', 'a']].map((value) => fixed.accept(value)), [true, false, false])
  const branches = choice('', { share: '', copy: '' }, 'share')
  assert.deepEqual(['copy', 'valueOf', 1].map((value) => branches.accept(value)), [true, false, false])
})

test('a run ends with a value, an error, an empty budget, or the reason why the interpreter broke', () => {
  const outcome = (run: Parameters<typeof execute>[1]) => execute(10, run).result
  assert.deepEqual(outcome(() => '1'), { kind: 'value', text: '1' })
  assert.deepEqual(outcome((machine) => machine.fail('no')), { kind: 'error', text: 'no' })
  // These programs end by themselves, only later than the budget: if it were broken, an endless one would never return.
  const often = (work: () => void) => { for (let n = 0; n <= 1 << 11; n++) work(); return 'not stopped' }
  assert.deepEqual(outcome((machine) => often(machine.step)), { kind: 'exhausted', resource: 'steps' })
  assert.deepEqual(outcome((machine) => often(() => machine.allocate(1 << 10))), { kind: 'exhausted', resource: 'memory' })
  assert.deepEqual(outcome(() => { throw new Error('unbound') }), { kind: 'error', text: 'Stuck: unbound' })
})
