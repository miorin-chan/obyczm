import assert from 'node:assert/strict'
import { test } from 'node:test'
import { graphBody, hitTest, marksOf, ownSpans, rowEnd, symbolSpans, textBody, textColumns, trackLines } from '../src/app/model/body.ts'
import { alignCards, CARD, LINE, pipelineEdges, placeCards, placeNotes, placeProblem, rowCenter, threadEdges } from '../src/app/model/layout.ts'
import { cardsOf, pictureOf, type CardOptions, type Picture } from '../src/app/model/picture.ts'
import { appendItem, itemsOf, moveItem, planOf, toggleItem, type PlanControl } from '../src/app/model/plan.ts'
import { anchorsOf, levelOf, lightsIn, relate, type Focus } from '../src/app/model/relate.ts'
import { groupSteps, neighborStep, shownStep, stepsOf } from '../src/app/model/steps.ts'
import calc from '../examples/calculator/index.ts'
import { at, doc, join, layout, newline, token } from '../src/kit/index.ts'
import letrec from '../examples/letrec/index.ts'
import { familyOf, nodeId, stagesOf, symbolId, type Evaluation, type GraphView, type PassRun, type TextView } from '../src/trace/index.ts'
import { compile } from './support/compile.mts'

const [a, b, c, d] = ['a', 'b', 'c', 'd'].map(nodeId) as [ReturnType<typeof nodeId>, ReturnType<typeof nodeId>, ReturnType<typeof nodeId>, ReturnType<typeof nodeId>]
const x = symbolId('x')
/** `a` holds everything; `b`, `c` are its lines, and a number inside `c` is `d`. */
const FIRST: TextView = layout(at(a, 'let', newline, at(b, token('name', 'x', x), ' = 1'), newline, at(c, token('name', 'y'), ' = ', at(d, '2 * 3'))))
const SECOND: TextView = layout(join(newline, ['let', token('name', 'z'), at(nodeId('e'), 'x = 1')].map((line) => doc(line))))

test('a line keeps its key while the text around it changes, and a removed line keeps its place', () => {
  const [first, second] = trackLines([FIRST, SECOND])
  assert.deepEqual(textBody(second!, true).rows.map(({ key, kind }) => [key, kind]), [
    ['0:0', 'kept'], ['1:1', 'added'], ['0:1', 'kept'], ['0:2', 'removed'],
  ])
  assert.deepEqual(textBody(second!, false).rows.map(({ key }) => key), ['0:0', '1:1', '0:1'])
  assert.deepEqual(textBody(first!, true).rows.map(({ kind }) => kind), ['kept', 'kept', 'kept'])
})

test('marks cover whole nodes, once, and follow lines that moved', () => {
  const [first, second] = trackLines([FIRST, SECOND])
  const body = textBody(first!, true)
  assert.deepEqual(marksOf(body, new Set([c, d])), [{ node: c, spans: [{ row: 2, from: 0, to: 9 }] }])
  assert.deepEqual(marksOf(body, new Set([a]))[0]!.spans.map(({ row }) => row), [0, 1, 2])
  // `c` is gone from the second version, but its removed line is still on screen.
  assert.deepEqual(marksOf(textBody(second!, true), new Set([c])), [{ node: c, spans: [{ row: 3, from: 0, to: 9 }] }])
  assert.deepEqual(marksOf(textBody(second!, false), new Set([c])), [])
  assert.deepEqual(symbolSpans(body, x), [{ row: 1, from: 0, to: 1 }])
})

test('what a node wrote itself leaves out the nodes inside of it', () => {
  const body = textBody(trackLines([FIRST])[0]!, true)
  assert.deepEqual(ownSpans(body, new Set([c])), [{ row: 2, from: 0, to: 3 }])
  assert.deepEqual(ownSpans(body, new Set([a, d])), [{ row: 0, from: 0, to: 3 }, { row: 2, from: 4, to: 9 }])
  assert.deepEqual(ownSpans(graphBody(GRAPH), new Set([a])), [])
})

test('pointing hits the innermost node and its name, and misses beside the text', () => {
  const body = textBody(trackLines([FIRST])[0]!, true)
  assert.deepEqual(hitTest(body, 2, 5), { node: d, symbol: null })
  assert.deepEqual(hitTest(body, 1, 0), { node: b, symbol: x })
  assert.deepEqual([[2, 40], [2, -1], [9, 0]].map(([row, column]) => hitTest(body, row!, column!)), [null, null, null])
})

const GRAPH: GraphView = { kind: 'graph', groups: [
  { title: 'main', nodes: [{ node: a, symbol: x, label: 'x' }, { node: b, label: 'y' }], edges: [[b, a]] },
  { title: 'loop', nodes: [{ node: c, label: 'z' }], edges: [] },
] }

test('a graph is a list of names whose edges join two rows', () => {
  const body = graphBody(GRAPH)
  assert.deepEqual(body.rows.map(({ key }) => key), ['title main', 'a', 'b', 'title loop', 'c'])
  assert.deepEqual(body.arcs, [[1, 2]])
  assert.deepEqual(marksOf(body, new Set([c])).map(({ spans }) => spans[0]!.row), [4])
  assert.deepEqual([hitTest(body, 1, 0), hitTest(body, 0, 0)], [{ node: a, symbol: x }, null])
})

const remarks = (...all: readonly (readonly [message: string, ...nodes: (typeof a)[]])[]): PassRun =>
  ({ remarks: all.map(([message, ...nodes]) => ({ rule: '', tone: 'applied', message, nodes })) }) as unknown as PassRun
test('notes stand next to their lines, join when they say the same, and never overlap', () => {
  const body = textBody(trackLines([FIRST])[0]!, true)
  const notes = placeNotes(remarks(['gone', nodeId('elsewhere')], ['twice', d], ['twice', b], ['a long remark that takes more than one line', c]), body)
  assert.deepEqual(notes.map(({ message, count, row }) => [message.slice(0, 6), count, row]), [['twice', 2, 1], ['a long', 1, 2], ['gone', 1, null]])
  assert.equal(notes[0]!.y, LINE)
  for (const [index, note] of notes.slice(1).entries()) assert.ok(note.y >= notes[index]!.y + notes[index]!.height)
})

test('a note about removed code stands next to it for as long as it is on screen', () => {
  const tracked = trackLines([FIRST, SECOND])[1]!
  const rowsOf = (showChanges: boolean) => placeNotes(remarks(['c', c], ['a', a], ['e', nodeId('e')]), textBody(tracked, showChanges)).map(({ message, row }) => [message, row])
  assert.deepEqual(rowsOf(true), [['e', 2], ['c', 3], ['a', 3]])
  assert.deepEqual(rowsOf(false), [['e', 2], ['c', null], ['a', null]])
  assert.deepEqual(placeNotes(remarks(['c', c]), graphBody(GRAPH)).map(({ row }) => row), [4])
})

test('wide characters get twice the room, in code and in messages', () => {
  const view = layout(doc('# 求和 sum'))
  assert.equal(textColumns(view), 10)
  assert.equal(rowEnd(textBody(trackLines([view])[0]!, false), 0), 10)
  const height = (message: string) => placeProblem({ message }, 40).height
  assert.ok(height('n'.repeat(40)) < height('n'.repeat(60)))
  assert.equal(height('求'.repeat(30)), height('n'.repeat(60)))
  assert.ok(height('one\ntwo') > height('one two'))
})

test('pinning puts related rows on one level and leaves the pinned card alone', () => {
  const shifts = alignCards({ card: 'one', row: 1 }, new Map([['one', 5], ['two', 30]]), new Map([['one', 40], ['three', 7]]))
  assert.equal(shifts.get('one'), 40)
  assert.equal(shifts.get('two')! + rowCenter(30), 40 + rowCenter(1))
  assert.equal(shifts.get('three'), 7)
})

test('arrows go straight to a neighbor and over anything between', () => {
  const shapes = ['one', 'two', 'three'].map((id) => ({ id, width: 100, height: 300 }))
  const boxes = placeCards(shapes, new Map([['two', -500]]))
  assert.deepEqual([...boxes.values()].map(({ x: left }) => left), [0, 100 + CARD.gap, 2 * (100 + CARD.gap)])
  const [near, far] = pipelineEdges([{ id: 'one', from: [] }, { id: 'two', from: ['one'] }, { id: 'three', from: ['one'] }], boxes, false)
  assert.deepEqual([near!.geometry.from.x, near!.geometry.to.x], [100, 100 + CARD.gap])
  assert.ok(far!.geometry.c1.y < -500)
})

test('where a text knows only names, their first mention stands for them', () => {
  const [family, inside] = [familyOf({ compiler: '', artifacts: [], runs: [], provenance: 'by-name', parents: {} }), new Set<typeof a>()]
  const body = textBody(trackLines([FIRST])[0]!, true)
  const [name, node]: readonly Focus[] = [{ card: '', nodes: [], symbol: x, inside }, { card: '', nodes: [d], symbol: x, inside }]
  const lightsFor = (focus: Focus) => lightsIn(body, relate(focus, family))
  assert.deepEqual([levelOf(lightsFor(name!)), levelOf(lightsFor(node!))], [1, 2])
  assert.deepEqual(anchorsOf(lightsFor(name!), name!), [{ node: null, row: 1 }])
  assert.deepEqual(anchorsOf(lightsFor(node!), node!), [{ node: d, row: 2 }])
  const elsewhere: Focus = { card: '', nodes: [nodeId('elsewhere')], symbol: null, inside }
  assert.equal(levelOf(lightsFor(elsewhere)), null)
})

test('threads skip cards that have nothing to do with the matter', () => {
  const anchor = (node: typeof a | null, row: number) => ({ node, row })
  const boxes = placeCards(['one', 'two', 'three'].map((id) => ({ id, width: 100, height: 300 })), new Map())
  const family = familyOf({ compiler: '', artifacts: [], runs: [], provenance: 'recorded', parents: { [c]: [a], [d]: [b] } })
  const edges = threadEdges([{ id: 'one', anchors: [anchor(a, 0), anchor(b, 1)] }, { id: 'two', anchors: [] }, { id: 'three', anchors: [anchor(c, 2), anchor(d, 3), anchor(null, 4)] }], boxes, family)
  assert.deepEqual(edges.map(({ geometry: { from, to } }) => [from.x, from.y, to.x, to.y]), [
    [100, rowCenter(0), 2 * (100 + CARD.gap), rowCenter(2)], [100, rowCenter(1), 2 * (100 + CARD.gap), rowCenter(3)],
  ])
})

test('walking through the steps stops only where something changed', () => {
  const { trace } = compile(letrec, 'let main x = x + 0\n', { plan: ['reuse', 'fold'], rounds: 2 })
  const stages = stagesOf(trace)
  const steps = stepsOf(trace, stages)
  const walk = (from: string | null, direction: 1 | -1) => neighborStep(steps, from, direction)?.key ?? null
  assert.equal(walk('lower:1', 1), 'fold:1')
  assert.equal(walk('fold:1', -1), 'lower:1')
  assert.equal(walk('reuse:1', 1), 'fold:1')
  assert.deepEqual([walk(null, 1), walk('parse:1', -1), walk('select:1', 1)], ['parse:1', null, null])

  const ssa = stages.find(({ id }) => id === 'ssa')!
  assert.equal(shownStep(steps, ssa, undefined)!.key, 'fold:1')
  assert.equal(shownStep(steps, ssa, 'reuse:1')!.at!.version, 0)
  assert.equal(shownStep(steps, ssa, 'gone:4')!.key, 'fold:1')

  const groups = groupSteps(steps)
  assert.deepEqual(groups.map(({ stage, steps: own }) => [stage!.id, own.length]), [['ast', 3], ['ssa', 5], ['liveness', 1], ['interference', 2], ['x86', 1]])
  assert.equal(groups[1]!.peak, Math.max(...ssa.versions.map(({ artifact }) => artifact.size)))
})

test('a pass that failed is a step of its own', () => {
  const { trace } = compile(calc, '2 +', {})
  const steps = stepsOf(trace, stagesOf(trace))
  assert.deepEqual(steps.map(({ key, at: place }) => [key, place]), [['parse:1', null]])
  assert.equal(groupSteps(steps)[0]!.stage, null)
})

const OPTIONS: CardOptions = {
  chosen: {}, collapsed: new Set(), showChanges: true, columnWidth: 8, evaluations: new Map(), draft: layout(doc('')), asksInput: false,
}
const pictured = (source: string, settings = {}) => pictureOf({ source, trace: compile(calc, source, settings).trace, problem: null, evaluate: null })

test('after an error, the cards of the last good program stay and are marked as old', () => {
  const [good, broken] = [pictured('1 + 2'), pictured('1 +')]
  const cards = (now: Picture, last: Picture | null) => cardsOf(now, last, OPTIONS).map(({ id, stale }) => (stale ? `(${id})` : id)).join(' ')
  assert.equal(cards(good, good), 'source expression code')
  assert.equal(cards(broken, good), 'source (expression) (code)')
  assert.equal(cards(broken, null), 'source')
  // A compiler that broke down leaves no diagnostics.
  assert.equal(cards({ ...broken, diagnostics: [] }, good), 'source (expression) (code)')
})

test('a version that does something else than the first one says so', () => {
  const good = pictured('1 + 2')
  const evaluation = (text: string): Evaluation => ({ result: { kind: 'value', text }, printed: '', steps: 1, cells: 0 })
  const evaluations = new Map(good.stages.slice(1).map(({ versions }, index) => [versions[0].artifact.id, evaluation(index === 0 ? '3' : '4')]))
  const outcomes = cardsOf(good, good, { ...OPTIONS, evaluations }).map(({ outcome }) => outcome && outcome.differsFrom)
  assert.deepEqual(outcomes, [null, null, good.stages[1]!.language.title])
})

test('passes that are switched off keep their place, and extra runs go away', () => {
  const control = { kind: 'plan', order: 'free', presets: [], passes: ['p', 'q', 'r'].map((id) => ({ id, title: id, role: 'optimize', summary: '' })) } as const satisfies PlanControl
  const start = itemsOf(control, ['q', 'p', 'q'])
  assert.deepEqual(start.map(({ id, on }) => (on ? id.toUpperCase() : id)).join(''), 'QPQr')
  assert.deepEqual(planOf(toggleItem(start, 0)), ['p', 'q'])
  const without = toggleItem(start, 1)
  assert.deepEqual(without.map(({ id, on }) => (on ? id.toUpperCase() : id)).join(''), 'QpQr')
  assert.deepEqual(planOf(toggleItem(without, 1)), ['q', 'p', 'q'])
  assert.deepEqual(planOf(moveItem(start, 0, 1)), ['p', 'q', 'q'])
  assert.deepEqual(planOf(moveItem(start, 0, 99)), ['p', 'q', 'q'])
  assert.deepEqual(appendItem(start, 'r').map(({ id }) => id).join(''), 'qpqr')
  assert.deepEqual(itemsOf(control, ['r', 'q']).map(({ id, on }) => (on ? id.toUpperCase() : id)).join(''), 'pRQ')
  assert.deepEqual(itemsOf({ ...control, order: 'fixed' }, ['r']).map(({ on }) => on), [false, false, true])
})
