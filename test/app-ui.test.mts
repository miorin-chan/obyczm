import assert from 'node:assert/strict'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { graphBody, rowEnd, textBody, trackLines } from '../src/app/model/body.ts'
import { startDraft } from '../src/app/session.ts'
import calc from '../examples/calculator/index.ts'
import { anyCompiler, layout, record, token } from '../src/kit/index.ts'
import { nodeId, symbolId } from '../src/trace/index.ts'

/** Node does not run `.tsx`, so the parts are bundled, together with a React. Its server for browsers would keep Node from ending, and the one for Node needs `require`. */
const { outputFiles } = await build({
  stdin: {
    contents: `export { CardView } from './CardView.tsx'; export { BodyView, Notes } from './Body.tsx'; export { FileList, findFiles, Plan } from './Hud.tsx'
      export { Workspace } from '../Workspace.tsx'; export { useGlidingCamera } from '../motion.ts'; export { useObservation } from '../use-observation.ts'
      export { createElement } from 'react'; export { flushSync } from 'react-dom'; export { createRoot } from 'react-dom/client'; export { renderToStaticMarkup } from 'react-dom/server.edge'`,
    resolveDir: fileURLToPath(new URL('../src/app/ui', import.meta.url)),
  },
  bundle: true, write: false, format: 'esm', platform: 'browser', define: { 'process.env.NODE_ENV': '"production"' },
  // The canvas package is linked and brings a React of its own, as `src/cli/page.ts` explains.
  alias: { react: fileURLToPath(new URL('../node_modules/react', import.meta.url)) },
})
const {
  BodyView, CardView, FileList, findFiles, Notes, Plan, Workspace, useGlidingCamera, useObservation, createElement, createRoot, flushSync, renderToStaticMarkup,
} = await import(`data:text/javascript;base64,${Buffer.from(outputFiles[0]!.contents).toString('base64')}`)

type Props = Record<string, any>
/** The properties of the first element of this type or class. */
const find = (node: any, name: string): Props | undefined => (Array.isArray(node) ? node.map((child) => find(child, name)).find(Boolean)
  : node?.props ? (node.type === name || node.props.className === name ? node.props : find(node.props.children, name)) : undefined)

const body = textBody(trackLines([layout(token('name', 'x', symbolId('s')))])[0]!, true)

/** A root in a page that has nothing else. Unlike static markup, it runs effects. */
const rootWithEffects = () => createRoot(Object.assign(new EventTarget(), { nodeType: 1, tagName: 'DIV', ownerDocument: Object.assign(new EventTarget(), { nodeType: 9 }) }))

/** Waits until effects and answers have led to this. */
const until = async (isDone: () => boolean) => {
  for (let n = 0; n < 500 && !isDone(); n++) await new Promise((resolve) => setTimeout(resolve, 10))
  assert.ok(isDone())
}

test('a tap or a click pins code, and a key that presses a note next to it does not', () => {
  const pins: unknown[] = []
  let card: unknown
  renderToStaticMarkup(createElement(() => {
    card = CardView.type({
      card: { collapsed: false, stage: { lane: 'l', language: { title: 'Source' } }, body, notes: [], shape: { bodyHeight: 20, codeWidth: 100 }, problems: [], outcome: null },
      highlights: [], litNotes: new Set(), columnWidth: 8, registers: null, editor: null, facts: null, actions: { point() {}, pin: (_card: unknown, place: { symbol: string } | null) => pins.push(place?.symbol) },
    })
    return null
  }))
  const code = find(card, 'code')!
  /** A press on the code, or on a note, and the click that follows `drift` pixels away. */
  const click = (pointerType: string | null, { drift = 0, note = false } = {}) => {
    if (pointerType) code.onPointerDown({ button: 0, clientX: 26.75, clientY: 0.75, pointerType, target: { closest: () => (note ? {} : null) } })
    code.onClick({ detail: pointerType ? 1 : 0, clientX: 26 + drift, clientY: 0, currentTarget: { offsetWidth: 100, getBoundingClientRect: () => ({ left: 0.5, top: 0.5, width: 100 }) } })
    return pins.splice(0)
  }
  assert.deepEqual([click('mouse'), click('mouse', { drift: 5 })], [['s'], []], 'a mouse pins what it is on, although a click only knows whole pixels, and one that drags selects text')
  assert.deepEqual([click('touch', { drift: 14 }), click(null)], [['s'], []], 'the click of a key comes without a press')
  assert.deepEqual(click('touch', { note: true }), [], 'a note answers for itself')
})

test('a name and its register are two words, as far apart as the model has them', () => {
  const graph = graphBody({ kind: 'graph', groups: [{ title: 'main', nodes: [{ node: nodeId('n'), label: 'x', mark: { kind: 'color', index: 0, name: 'rdi' } }], edges: [] }] })
  const text = renderToStaticMarkup(createElement(BodyView, { body: graph, highlights: [], columnWidth: 8, width: 100, registers: null })).replace(/<[^>]*>/g, '')
  assert.deepEqual([text, text.length], ['x  rdi', rowEnd(graph, 0)])
})

test('a file is found by parts of its path in any order', () => {
  const files = ['lib/std/int.zy', 'lib/tests/std/int.zy', 'lib/tests/std/float.zy']
  assert.deepEqual(findFiles(files, 'INT tests'), ['lib/tests/std/int.zy'])
  assert.deepEqual(findFiles(files, ' '), files)
  // The first is how macOS stores the name, and the second how a keyboard writes it.
  assert.deepEqual(findFiles(['cafe\u0301.zy'], 'CAF\u00c9'), ['cafe\u0301.zy'])
})

test('only the file that was asked for last is opened, and none once the menu is closed', async () => {
  Object.assign(globalThis, { window: Object.assign(new EventTarget(), { HTMLIFrameElement: class {} }), document: {} })
  const arrivals: Readonly<Record<string, PromiseWithResolvers<string>>> = Object.fromEntries(['a', 'b', 'c'].map((path) => [path, Promise.withResolvers<string>()]))
  const files = { list: async () => Object.keys(arrivals), read: (path: string) => arrivals[path]!.promise }
  const opened: string[] = []
  let list: any
  const root = rootWithEffects()
  flushSync(() => root.render(createElement(() => { list = FileList({ files, onFile: (path: string) => opened.push(path) }); return null })))
  await until(() => list?.props.children[1].length === 3)
  const choose = (path: string) => list.props.children[1].find(({ key }: { readonly key: string }) => key === path).props.onChoose()
  const arrive = async (path: string) => { arrivals[path]!.resolve(''); await new Promise((resolve) => setTimeout(resolve)); return opened.splice(0) }
  choose('a')
  choose('b')
  assert.deepEqual([await arrive('a'), await arrive('b')], [[], ['b']])
  choose('c')
  flushSync(() => root.unmount())
  assert.deepEqual(await arrive('c'), [])
})

test('a note lights up under a mouse, and not under a finger that passes', () => {
  let lit: unknown = null
  const note = { key: 'n', row: 0, y: 0, height: 20, tone: 'note', message: 'A note', count: 1 }
  const button = find(Notes.type({ notes: [note], body, columnWidth: 8, left: 100, lit: new Set(), onPoint: (at: unknown) => { lit = at }, onPin() {} }), 'button')!
  button.onPointerEnter({ pointerType: 'touch' })
  assert.equal(lit, null)
  button.onPointerEnter({ pointerType: 'mouse' })
  assert.equal(lit, note)
})

test('the camera does not ride off while a pointer holds the canvas', () => {
  Object.assign(globalThis, { matchMedia: () => ({ matches: true }) })
  const rides: unknown[] = []
  let [held, glide] = [true, (_target: object) => {}]
  renderToStaticMarkup(createElement(() => {
    const cameraRef = { current: { x: 0, y: 0, zoom: 1 } }
    glide = useGlidingCamera({ isPanning: () => held, cameraRef, viewportRef: { current: null }, updateCamera: (next: unknown) => rides.push(next) })
    return null
  }))
  const target = { x: 10, y: 0, zoom: 1 }
  glide(target)
  assert.deepEqual(rides, [])
  held = false
  glide(target)
  assert.deepEqual(rides, [target])
})

test('a finger pans the canvas from code and buttons, and a mouse only from what is around them', () => {
  const window = Object.assign(new EventTarget(), { setTimeout() {}, clearTimeout() {}, requestAnimationFrame: (run: () => void) => { run(); return 0 } })
  Object.assign(globalThis, { window })
  const info = anyCompiler(calc)
  const swipe = (pointerType: string, on: string) => {
    let viewport: Props = {}
    renderToStaticMarkup(createElement(() => {
      viewport = find(Workspace({ subject: { info, place: 'page', patience: 0 }, draft: startDraft(info), showChanges: true, columnWidth: 8, onDraft() {}, children: () => null }), 'viewport')!
      return null
    }))
    const world = { style: { transform: '' } }
    find(viewport.children, 'world')!.ref.current = world
    const target = { closest: (selector: string) => (selector.split(', ').includes(on) ? {} : null) }
    viewport.onPointerDown({ pointerType, pointerId: 1, button: 0, clientX: 100, clientY: 100, target, preventDefault() {} })
    for (const clientY of [110, 130]) window.dispatchEvent(Object.assign(new Event('pointermove'), { pointerId: 1, clientX: 100, clientY }))
    return world.style.transform
  }
  assert.deepEqual(['.code', 'button', '.grid'].map((on) => swipe('touch', on)), Array(3).fill('translate3d(24px, 116px, 0) scale(1)'))
  assert.deepEqual(['.code', 'button', '.grid'].map((on) => swipe('mouse', on)), ['', '', 'translate3d(24px, 126px, 0) scale(1)'])
})

test('a tap switches a pass off, and a second finger lets go of it', () => {
  const page = Object.assign(new EventTarget(), { HTMLIFrameElement: class {} })
  Object.assign(globalThis, { window: page, document: { elementFromPoint: () => null } })
  const plan = {
    title: 'Passes', control: { kind: 'plan', title: 'Passes', order: 'free', presets: [], passes: [{ id: 'fold', title: 'Fold' }] }, items: [{ id: 'fold', on: true }],
    onItems: (items: unknown) => { plans.push(items) },
  }
  const plans: unknown[] = []
  let chip: Props = {}
  // Its listener on the window is an effect.
  const root = rootWithEffects()
  flushSync(() => root.render(createElement(() => { chip = find(Plan(plan), 'chip')!; return null })))
  const down = (pointerType: string, isPrimary: boolean) => {
    page.dispatchEvent(Object.assign(new Event('pointerdown'), { isPrimary }))
    return { pointerType, isPrimary, button: 0, clientX: 0, clientY: 0, currentTarget: { setPointerCapture() {} } }
  }
  const press = (pointerType: string, isPrimary = true) => { chip.onPointerDown(down(pointerType, isPrimary)) }
  const lift = () => { flushSync(() => chip.onPointerUp()); return plans.splice(0) }
  press('touch')
  assert.deepEqual(lift(), [[{ id: 'fold', on: false }]])
  const roll = (pointerType: string, clientX: number) => { press(pointerType); flushSync(() => chip.onPointerMove({ clientX, clientY: 0 })); return lift().length }
  assert.deepEqual([roll('touch', 7), roll('touch', 8), roll('mouse', 4), roll('mouse', 5)], [1, 0, 1, 0], 'a finger rolls a little even in a tap')
  press('touch')
  down('touch', false)
  assert.deepEqual(lift(), [])
  press('touch', false)
  assert.deepEqual(lift(), [], 'nor does that finger take a pass')
  press('mouse')
  down('touch', false)
  assert.equal(lift().length, 1, 'a mouse holds on')
  flushSync(() => root.unmount())
})

test('an answer that cannot be shown ends the wait with a message, and so does one that ends early', async () => {
  Object.assign(globalThis, { window: Object.assign(new EventTarget(), { HTMLIFrameElement: class {} }), document: {} })
  const tasks: object[] = []
  /** Shows one program after the other. The compiler answers with these observations, or not at all. */
  const watch = async (...answers: readonly (object | Error)[]) => {
    const subject = { info: anyCompiler(calc), patience: 0, observe: async (task: { readonly source: string }) => {
      tasks.push(task)
      const { source } = task
      const answer = answers[Number(source)]!
      if (answer instanceof Error) throw answer
      return { source, problem: null, evaluate: null, ...answer }
    } }
    let watched: Props = {}
    const root = rootWithEffects()
    const Watch = ({ source }: { readonly source: string }) => { watched = useObservation(subject, { source, path: 'a.txt', settings }); return null }
    for (const source of answers.keys()) {
      flushSync(() => root.render(createElement(Watch, { source: String(source) })))
      await until(() => !watched.busy && watched.observation.source === String(source))
    }
    flushSync(() => root.unmount())
    return watched
  }
  const settings = {}
  const { trace } = record(calc, '1', { plan: [] })
  const [broken, cut, whole] = [await watch({ trace: {} }), await watch({ trace, problem: 'Stopped.' }), await watch({ trace })]
  assert.deepEqual([broken.busy, cut.busy, whole.busy], [false, false, false])
  assert.deepEqual(tasks.at(-1), { source: '0', path: 'a.txt', settings })
  assert.match(broken.crash, /undefined/)
  // What ends early is no program to come back to.
  assert.deepEqual([cut.crash, cut.good, cut.picture.stages.length], ['Stopped.', null, 3])
  assert.deepEqual([whole.crash, whole.good], [null, whole.picture])
  // Without any answer there is only the text, and nothing of the program before passes for it.
  const lost = await watch({ trace }, new Error('Stopped.'))
  assert.deepEqual([lost.crash, lost.busy, lost.picture.source, lost.picture.stages.length, lost.good.stages.length], ['Stopped.', false, '1', 1, 3])
})
