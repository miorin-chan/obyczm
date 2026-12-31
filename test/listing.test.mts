import assert from 'node:assert/strict'
import { test } from 'node:test'
import { linkSource, Listing, readLines, readNodes, symbolId, textOf, Variables, withMargin, type Lexicon, type Token } from '../src/index.ts'

const NAMES = { pattern: /[a-z]+%\d+/, base: (printed: string) => printed.replace(/%.*/, '') }
const LEXICON: Lexicon = { rules: [[/[a-z]+(?:%\d+)?/, 'name'], [/\d+/, 'constant']], words: { ret: 'keyword' } }
const symbolsIn = (lines: readonly (readonly Token[])[]) => lines.flat().flatMap(({ text, symbol, role }) => (symbol ? [`${text} is ${symbol}, ${role}`] : []))

test('a variable is followed under a new number if just as many of that name went away', () => {
  const names = new Variables(NAMES)
  names.next('x%1 y%2 x%3')
  const second = names.next('x%1 y%7 x%8 x%9')
  assert.deepEqual(['x%1', 'y%7', 'x%8', 'x%9'].map(second), ['x%1', 'y%2', 'x%8', 'x%9'])
  assert.equal(new Variables({ ...NAMES, pattern: /[a-z]+%\d+/i }).next('X%1')('X%1'), 'X%1')
  // Now y%7 stays, and a copy of it appears.
  const third = names.next('y%7 y%10')
  assert.deepEqual(['y%7', 'y%10', 'z%1'].map(third), ['y%2', 'y%2', null])
})

test('listings of two steps share the lines and the variables that stayed', () => {
  const names = new Variables(NAMES)
  const [before, after] = ['loop:\n  x%1 = 1\n  y%2 = x%1\n  ret y%2', 'loop:\n  x%4 = 1\n  ret x%4'].map((text) => readLines(text, LEXICON, names.next(text)))
  assert.deepEqual(symbolsIn(after!), ['x%4 is x%1, definition', 'x%4 is x%1, name'])
  const nodes = (lines: readonly (readonly Token[])[]) => readNodes(lines).regions.map(({ node, from, to }) => [node, from.line, to.line])
  assert.deepEqual(nodes(before!), [['loop:', 0, 3], ['x%1 = 1', 1, 1], ['y%2 = x%1', 2, 2], ['ret y%2', 3, 3]])
  assert.deepEqual(nodes(after!), [['loop:', 0, 2], ['x%1 = 1', 1, 1], ['ret x%1', 2, 2]])
})

test('a name in the source is linked only if one variable is called that', () => {
  const source = readLines('x + y', LEXICON, () => null)
  const names = new Variables(NAMES)
  names.next('x%1 y%2 y%3')
  assert.deepEqual(symbolsIn(linkSource(source, names.symbols, NAMES.base)), ['x is x%1, name'])
})

test('notes stand to the right of their lines, below each other', () => {
  const [short, long] = readLines('x\nx + y', LEXICON, () => null)
  const note = (text: string): readonly Token[] => [{ text, role: 'comment' }]
  assert.deepEqual(withMargin([short!, long!, []], new Map([[0, note('a')], [1, note('b')]])).map(textOf), ['x       a', 'x + y   b', ''])
})

test('a listing keeps facts, counts the runs of a pass, and does not claim that they were recorded', () => {
  const listing = new Listing('other', [])
  const pass = { id: 'fold', title: 'Fold', summary: '', role: 'optimize' } as const
  for (let round = 0; round < 2; round++) listing.run(pass, [listing.source], { kind: 'failed', diagnostics: [] })
  const facts = { [symbolId('x')]: [{ label: 'type', value: 'Int' }] }
  listing.add({ id: 'ir', title: 'IR' }, { kind: 'text', lines: [], regions: [] }, 0, facts)
  assert.deepEqual(listing.trace.artifacts.map((artifact) => artifact.facts), [{}, facts])
  assert.deepEqual(listing.trace.runs.map(({ occurrence }) => occurrence), [1, 2])
  assert.equal(listing.trace.provenance, 'by-name')
})
