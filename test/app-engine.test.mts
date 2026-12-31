import assert from 'node:assert/strict'
import { test } from 'node:test'
import { machineSubject } from '../src/app/engine/machine.ts'
import { PageEngine, type WorkerLike } from '../src/app/engine/page.ts'
import { createResponder, type Request } from '../src/app/engine/responder.ts'
import { reveal } from '../src/app/motion.ts'
import { restoreDraft, startDraft, taskOf, toSave, withExample, withFile } from '../src/app/session.ts'
import { anyExternal, defineExternal, type Output } from '../src/adapters/index.ts'
import calc from '../examples/calculator/index.ts'
import { anyCompiler, record } from '../src/kit/index.ts'
import letrec from '../examples/letrec/index.ts'

const CALC = anyCompiler(calc)
const compile = (ticket: number, source: string): Request => ({ kind: 'compile', ticket, compiler: 'calc', source, settings: {} })

test('a responder runs only the program that it compiled last', () => {
  const respond = createResponder([CALC])
  assert.equal(respond(compile(1, '1 + 2')).kind, 'compiled')
  const evaluated = respond({ kind: 'evaluate', ticket: 2, of: 1, input: '' })
  assert.deepEqual(evaluated.kind === 'evaluated' && evaluated.evaluations[0]![1].result, { kind: 'value', text: '3' })
  respond(compile(3, '4'))
  assert.match(JSON.stringify(respond({ kind: 'evaluate', ticket: 4, of: 1, input: '' })), /"crashed".*no longer the latest/)
  assert.match(JSON.stringify(respond({ ...compile(5, ''), compiler: 'none' } as Request)), /"crashed".*no compiler called \\"none\\"/)
})

/** Workers that answer when they are told to, and the requests that reached them. */
function fakeWorkers() {
  const workers: (WorkerLike & { readonly received: Request[]; ended: boolean; answer: () => void })[] = []
  const start = (): WorkerLike => {
    const respond = createResponder([CALC])
    const worker: (typeof workers)[number] = {
      received: [], ended: false, onmessage: null,
      postMessage: (request) => { worker.received.push(request) },
      terminate: () => { worker.ended = true },
      answer: () => worker.onmessage?.({ data: respond(worker.received.at(-1)!) }),
    }
    workers.push(worker)
    return worker
  }
  return { workers, start }
}
const sources = (requests: readonly Request[]) => requests.flatMap((request) => (request.kind === 'compile' ? [request.source] : []))
const settled = () => new Promise<void>((resolve) => { setImmediate(resolve) })

test('requests wait for each other, and those given up in the meantime are never sent', async () => {
  const { workers, start } = fakeWorkers()
  const subject = new PageEngine(start).subject(CALC)
  const signal = new AbortController().signal
  const first = subject.observe({ source: '1', settings: {} }, signal)
  const given = new AbortController()
  const second = subject.observe({ source: '2', settings: {} }, given.signal)
  const third = subject.observe({ source: '3', settings: {} }, signal)
  await settled()
  assert.deepEqual(sources(workers[0]!.received), ['1'])
  given.abort()
  workers[0]!.answer()
  assert.equal((await first).source, '1')
  await assert.rejects(second, { name: 'AbortError' })
  await settled()
  assert.deepEqual(sources(workers[0]!.received), ['1', '3'])
  workers[0]!.answer()
  const evaluations = (await third).evaluate!('', signal)
  await settled()
  workers[0]!.answer()
  assert.deepEqual([...(await evaluations).values()][0]!.result, { kind: 'value', text: '3' })
  assert.equal(workers.length, 1)
})

test('a worker that does not answer is replaced', async () => {
  const { workers, start } = fakeWorkers()
  const subject = new PageEngine(start, 20).subject(CALC)
  const signal = new AbortController().signal
  await assert.rejects(subject.observe({ source: '1', settings: {} }, signal), /Stopped after 0.02 seconds/)
  assert.ok(workers[0]!.ended)
  const next = subject.observe({ source: '2', settings: {} }, signal)
  await settled()
  workers[1]!.answer()
  assert.equal((await next).source, '2')
})

test('a saved draft is taken over as far as it still makes sense', () => {
  const start = startDraft(letrec)
  assert.deepEqual(restoreDraft(letrec, null), start)
  assert.deepEqual(restoreDraft(letrec, { source: 7, input: null, settings: { registers: 99, plan: ['gone'] } }), start)
  const restored = restoreDraft(letrec, { source: 'main', settings: { registers: 3, plan: ['dead'], rounds: 'two' } })
  assert.deepEqual([restored.source, restored.input, restored.settings], ['main', start.input, { ...start.settings, registers: 3, plan: ['dead'] }])
  assert.deepEqual(restored.plans.plan!.filter(({ on }) => on), [{ id: 'dead', on: true }])
})

test('a draft belongs to the file that it was opened from until another program takes its place', () => {
  const opened = withFile(startDraft(letrec), 'lib/a.txt', 'main')
  assert.deepEqual(taskOf(opened), { source: 'main', path: 'lib/a.txt', settings: opened.settings })
  assert.deepEqual(restoreDraft(letrec, JSON.parse(JSON.stringify(toSave(opened)))), opened)
  assert.equal(restoreDraft(letrec, { file: { path: 7, text: '' } }).file, null)
  assert.deepEqual(taskOf(withExample(letrec, opened, letrec.examples[1]!)), { source: letrec.examples[1]!.source, settings: opened.settings })
})

test('what was typed over a file is still there when it is opened again', () => {
  const type = (draft: ReturnType<typeof startDraft>, source: string) => ({ ...draft, source })
  const typed = type(withFile(startDraft(letrec), 'a', 'A'), 'typed')
  assert.equal(withFile(withFile(typed, 'b', 'B'), 'a', 'A').source, 'typed')
  assert.equal(withFile(withExample(letrec, typed, letrec.examples[1]!), 'a', 'A').source, 'typed')
  // A second click on the open file shows what it says by now, and a third one is the way back.
  const anew = withFile(typed, 'a', 'A2')
  assert.deepEqual([anew.source, withFile(anew, 'a', 'A2').source], ['A2', 'typed'])
  // The way back is still there after another file and after a reload.
  assert.equal(withFile(withFile(anew, 'b', 'B'), 'a', 'A3').source, 'typed')
  const reloaded = restoreDraft(letrec, JSON.parse(JSON.stringify(toSave(anew))))
  assert.deepEqual([reloaded.source, withFile(reloaded, 'a', 'A2').source], ['A2', 'typed'])
  // What nobody changed follows the file.
  assert.equal(withFile(withFile(withFile(startDraft(letrec), 'a', 'A'), 'b', 'B'), 'a', 'A3').source, 'A3')
})

test('a compiler of this machine gets the whole task, and its answer is read or refused', async () => {
  const { trace } = record(calc, '1', { plan: [] })
  const evaluations = new Map([[trace.artifacts[0]!.id, { result: { kind: 'value', text: '1' }, printed: '', steps: 1, cells: 0 } as const]])
  const compiler = anyExternal(defineExternal({
    ...calc, controls: {}, program: 'calc', takes: { kind: 'stdin', name: 'main', files: { folder: '.', endings: ['.txt'] } }, command: () => [],
    read: (source, { stdout }) => ({ trace, evaluations: source === stdout ? evaluations : new Map(), problem: null }),
  }))
  const asked: [path: string, body: unknown][] = []
  let left: Pick<Output, 'end' | 'stderr'> = { end: { kind: 'exit', code: 0 }, stderr: '' }
  const answer = (path: string, body: { readonly source?: string }) => (path.endsWith('&path=a.txt') ? Response.json({ source: '1\r\n+ 2\r' })
    : path !== '/api/compile' ? Response.json({ message: 'There is no such file.' }, { status: 404 })
    : Response.json({ ...left, stdout: body.source }))
  Object.assign(globalThis, { fetch: async (path: string, init?: { readonly body: string }) => {
    const body = JSON.parse(init?.body ?? '{}')
    asked.push([path, body])
    return answer(path, body)
  } })
  const { signal } = new AbortController()
  const subject = machineSubject(compiler)
  assert.equal(machineSubject({ ...compiler, takes: { kind: 'stdin', name: 'main' } }).files, null)
  const task = { source: 'x', path: 'a.txt', settings: { level: 1 } }
  const { evaluate } = await subject.observe(task, signal)
  assert.deepEqual(asked.at(-1), ['/api/compile', { ...task, compiler: 'calc' }])
  assert.equal(await evaluate!('', signal), evaluations)
  // What a module does not say about the end of its compiler, the page finds out.
  const problem = async (end: Output['end'], stderr = '', failed = false) => {
    const runs = failed ? [{ ...trace.runs[0]!, result: { kind: 'failed', diagnostics: [] } as const }] : trace.runs
    const quiet = machineSubject({ ...compiler, read: () => ({ trace: { ...trace, runs } }) })
    left = { end, stderr }
    return (await quiet.observe(task, signal)).problem
  }
  assert.deepEqual([await problem({ kind: 'exit', code: 0 }, 'a warning'), await problem({ kind: 'exit', code: 1 }, 'no\n', true)], [null, null])
  assert.deepEqual([await problem({ kind: 'exit', code: 1 }, 'no\n'), await problem({ kind: 'exit', code: 2 })], ['no', 'The compiler ended with code 2.'])
  assert.equal(await problem({ kind: 'stopped', reason: 'Stopped.' }), 'Stopped.')
  // The editor would count every line end as one character.
  assert.equal(await subject.files!.read('a.txt', signal), '1\n+ 2\n')
  await assert.rejects(subject.files!.read('b.txt', signal), /There is no such file/)
  assert.equal(asked.at(-1)![0], '/api/files?compiler=calc&path=b.txt')
})

test('revealing pans no further than it has to', () => {
  const [view, insets] = [{ width: 100, height: 100 }, { left: 10, right: 10, top: 10, bottom: 10 }]
  const camera = { x: 0, y: 0, zoom: 2 }
  const box = (x: number, width: number) => ({ x, y: 10, width, height: 10 })
  assert.deepEqual(reveal(box(10, 10), camera, view, insets), camera)
  assert.equal(reveal(box(50, 10), camera, view, insets).x, 90 - 120)
  assert.equal(reveal(box(-20, 10), camera, view, insets).x, 50)
  // Too wide to fit: the beginning matters most.
  assert.equal(reveal(box(50, 80), camera, view, insets).x, 10 - 100)
})
