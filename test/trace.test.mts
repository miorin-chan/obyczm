import assert from 'node:assert/strict'
import { test } from 'node:test'
import calc from '../examples/calculator/index.ts'
import { at, layout, newline, token } from '../src/kit/index.ts'
import {
  agrees, diffLines, familyOf, nodeAt, nodeId, nodesInside, stagesOf, symbolId, type Evaluation, type TextView,
} from '../src/trace/index.ts'
import { compile } from './support/compile.mts'
import { randomFrom } from './support/random.mts'

const lines = (...texts: readonly string[]): TextView =>
  ({ kind: 'text', lines: texts.map((text) => [{ text, role: 'plain' }]), regions: [] })

test('an optimizer adds versions to a stage, and a lowering starts the next one', () => {
  const { trace } = compile(calc, '2 * 3 + 4')
  assert.deepEqual(
    stagesOf(trace).map(({ id, versions, from }) => [id, versions.map(({ run }) => run?.pass.id ?? null), from]),
    [['source', [null], []], ['expression', ['parse', 'fold'], ['source']], ['code', ['emit'], ['expression']]],
  )
})

test('a family runs from ancestors to descendants and leaves siblings out', () => {
  const [root, left, right, leaf] = ['root', 'left', 'right', 'leaf'].map(nodeId) as [ReturnType<typeof nodeId>, ...ReturnType<typeof nodeId>[]]
  const family = familyOf({
    compiler: 'test', artifacts: [], runs: [], provenance: 'recorded', parents: { [left!]: [root], [right!]: [root], [leaf!]: [left!] },
  })
  assert.deepEqual([...family(left!)].sort(), ['leaf', 'left', 'root'])
  assert.deepEqual([...family(root)].sort(), ['leaf', 'left', 'right', 'root'])
})

test('a position belongs to the innermost node around it, up to but not including its end', () => {
  const [outer, inner] = [nodeId('outer'), nodeId('inner')]
  const view = layout(at(outer, token('plain', 'ab'), at(inner, token('plain', 'cd')), newline, token('plain', 'ef')))
  const found = (line: number, column: number) => nodeAt(view, { line, column })
  assert.deepEqual([found(0, 1), found(0, 2), found(0, 3), found(0, 4), found(1, 1), found(1, 2)], [outer, inner, inner, outer, outer, null])
  assert.deepEqual([...nodesInside(view, outer)], [inner])
  assert.deepEqual([...nodesInside(view, inner)], [])
})

test('a difference shows removals above additions and ignores indentation', () => {
  const show = (before: TextView, after: TextView) => diffLines(before, after).map((line) => line.kind[0]).join('')
  assert.equal(show(lines('a', 'b', 'c'), lines('a', 'x', 'c')), 'sras')
  assert.equal(show(lines('a', '  b'), lines('a', 'b')), 'ss')
  assert.equal(show(lines(), lines('a')), 'a')
})

test('a line in which a variable only got another number is still the same', () => {
  const mention = (text: string, symbol: string): TextView =>
    ({ kind: 'text', lines: [[{ text: 'ret ', role: 'keyword' }, { text, role: 'name', symbol: symbolId(symbol) }]], regions: [] })
  const kinds = (before: TextView, after: TextView) => diffLines(before, after).map(({ kind }) => kind)
  for (const [before, after] of [['x%1', 'x%2'], ['x[#1]', 'x[#22]'], ['x', 'x[#1]']] as const) assert.deepEqual(kinds(mention(before, 'x7'), mention(after, 'x7')), ['same'])
  assert.deepEqual(kinds(mention('x', 'x'), mention('x', 'y')), ['removed', 'added'])
  // A copy of a procedure still is that procedure, but it goes by another name.
  assert.deepEqual(kinds(mention('loop[#1]', 'loop'), mention('loop_local[#2]', 'loop')), ['removed', 'added'])
  assert.deepEqual(kinds(lines('ret x'), mention('x', 'x')), ['same'], 'a source text has no symbols yet')
})

test('a difference rebuilds both versions with as few edits as possible', () => {
  const random = randomFrom(7)
  /** The length of the longest common subsequence, computed the slow way. */
  const common = (a: readonly string[], b: readonly string[]): number => {
    const rows = Array.from({ length: a.length + 1 }, () => Array<number>(b.length + 1).fill(0))
    a.forEach((left, i) => b.forEach((right, j) => {
      rows[i + 1]![j + 1] = left === right ? rows[i]![j]! + 1 : Math.max(rows[i]![j + 1]!, rows[i + 1]![j]!)
    }))
    return rows[a.length]![b.length]!
  }
  for (let round = 0; round < 300; round++) {
    const [a, b] = [0, 1].map(() => Array.from({ length: random.below(9) }, () => random.pick(['p', 'q', 'r']))) as [string[], string[]]
    const result = diffLines(lines(...a), lines(...b))
    assert.deepEqual(result.flatMap((line) => (line.kind === 'added' ? [] : [line.before])), a.map((_, index) => index))
    assert.deepEqual(result.flatMap((line) => (line.kind === 'removed' ? [] : [line.after])), b.map((_, index) => index))
    assert.equal(result.filter((line) => line.kind === 'same').length, common(a, b))
  }
})

test('a run that was cut short agrees with every run that prints the same up to there', () => {
  const value = (text: string, printed = ''): Evaluation => ({ result: { kind: 'value', text }, printed, steps: 1, cells: 0 })
  const cut = (printed: string): Evaluation => ({ result: { kind: 'exhausted', resource: 'steps' }, printed, steps: 1, cells: 0 })
  assert.ok(agrees(value('1', 'a'), { ...value('1', 'a'), steps: 99 }))
  assert.ok(!agrees(value('1'), value('2')))
  for (const [a, b] of [[value('1'), value('1', 'a')], [value('1', 'a'), value('1')]] as const) assert.ok(!agrees(a, b))
  for (const [a, b] of [[value('1', 'ab'), cut('a')], [cut('a'), value('1', 'ab')], [cut('a'), cut('ab')], [cut('ab'), cut('a')]] as const) assert.ok(agrees(a, b))
  // It has already printed something else, or more than the other one ever does.
  for (const printed of ['b', 'ab']) assert.ok(!agrees(value('1', 'a'), cut(printed)) && !agrees(cut(printed), value('1', 'a')))
})

test('texts that differ too much are shown as replaced, without a long search', () => {
  const kinds = (limit: number) => diffLines(lines('a', 'b', 'c', 'd'), lines('x', 'b', 'y', 'd'), limit).map(({ kind }) => kind)
  assert.deepEqual(kinds(4), ['removed', 'added', 'same', 'removed', 'added', 'same'])
  assert.deepEqual(kinds(3), ['removed', 'removed', 'removed', 'added', 'added', 'added', 'same'])
})
