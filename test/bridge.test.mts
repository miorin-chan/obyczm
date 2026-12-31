import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, realpath, rm, rmdir, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'
import { anyExternal, defineExternal, type Output } from '../src/adapters/index.ts'
import { createBridge, type Installation } from '../src/bridge/bridge.ts'
import { range } from '../src/kit/index.ts'

interface Script {
  readonly script: string
  /** Whether it reads the text from its input instead of a file. */
  readonly reads?: boolean
  readonly folder?: string
  readonly program?: string
}

/** A "compiler" that is a script for Node. */
const scripted = (id: string, { script, reads = false, folder, program = process.execPath }: Script): Installation => ({
  compiler: anyExternal(defineExternal({
    id, title: id, summary: '', program, takes: { kind: reads ? 'stdin' : 'file', name: 'main.txt' }, controls: { level: range('', 0, 3, 1) },
    examples: [{ title: '', source: '' }], highlight: () => [], prepare: (source) => source.toUpperCase(),
    command: (file, { level }) => ['-e', script, file, String(level)],
    read: () => { throw new Error('not used') },
  })),
  program, files: folder ? { folder, endings: ['.txt', '.lib.core'] } : null,
})
const ECHO = `const fs = require('fs'); const [file, level] = process.argv.slice(1)
process.stdout.write(fs.readFileSync(file, 'utf8') + level); process.stderr.write(process.cwd()); process.exit(3)`
const READER = `const [file] = process.argv.slice(1); let text = ''
process.stdin.on('data', (part) => { text += part }).on('end', () => console.log(JSON.stringify([text, file, process.cwd()])))`

const folder = await realpath(await mkdtemp(join(tmpdir(), 'obyczm-test-')))
after(() => rm(folder, { recursive: true }))
// Each goes far beyond its limit below, and still ends by itself in case that limit is broken.
const FLOOD = 'for (let n = 0; n < 1000; n++) process.stdout.write("x".repeat(1000))'
/** Starts a child that holds on to the output, and ends only when that does. */
const parent = (options: string, then = '') => `const child = require('child_process').spawn(process.execPath, ['-e', 'setTimeout(() => {}, 5000)'], ${options}); console.log(child.pid); ${then}`
const PARENT = parent("{ stdio: 'inherit' }")
/** Its child leaves the group, so nobody can stop it. */
const RUNAWAY = parent("{ stdio: 'inherit', detached: true }")
/** Ends before its child, which holds on to nothing. */
const LEAVER = parent("{ stdio: 'ignore' }", 'process.exit(0)')
const HASTY = 'process.exit(2)'
const CRASH = "process.kill(process.pid, 'SIGSEGV'); setTimeout(() => {}, 5000)"
const nowhere = join(folder, 'nowhere')
const scripts: Readonly<Record<string, Script>> = {
  echo: { script: ECHO }, flood: { script: FLOOD }, parent: { script: PARENT }, runaway: { script: RUNAWAY }, leaver: { script: LEAVER },
  crash: { script: CRASH }, missing: { script: '', program: nowhere }, hasty: { script: HASTY, reads: true },
  reader: { script: READER, reads: true, folder }, homeless: { script: READER, reads: true, folder: nowhere },
}
const installations = new Map(Object.entries(scripts).map(([id, script]) => [id, scripted(id, script)]))
const bridge = createBridge({ find: (id) => installations.get(id), limits: { sourceBytes: 200_000, outputBytes: 10_000, millis: 400 } })

const HOST = { host: '127.0.0.1:8080' }
const get = (path: string, headers: Readonly<Record<string, string>> = {}, signal?: AbortSignal) =>
  bridge(new Request(`http://127.0.0.1:8080${path}`, { headers: { ...HOST, ...headers }, ...(signal && { signal }) }))
const post = (body: unknown, headers: Readonly<Record<string, string>> = {}, signal?: AbortSignal) => bridge(new Request('http://127.0.0.1:8080/api/compile', {
  method: 'POST', headers: { ...HOST, origin: 'http://127.0.0.1:8080', 'content-type': 'application/json', ...headers }, body: typeof body === 'string' ? body : JSON.stringify(body),
  ...(signal && { signal }),
}))
const compile = async (compiler: string, order: object = {}, signal?: AbortSignal) =>
  (await (await post({ compiler, source: 'abc', settings: {}, ...order }, {}, signal)).json()) as Output
/** Whether a process is gone. One that was killed takes a moment to go. */
const ended = async (pid: number) => {
  for (let n = 0; n < 50; n++) {
    try { process.kill(pid, 0) } catch { return true }
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
  return false
}

test('a compiler runs on a file in a folder of its own, which is gone afterwards', async () => {
  const { end, stdout, stderr } = await compile('echo', { settings: { level: 2 } })
  assert.deepEqual([end, stdout], [{ kind: 'exit', code: 3 }, 'ABC2'])
  assert.equal(existsSync(stderr), false)
  // Settings that the compiler does not know fall back, so none of them can become an option.
  assert.equal((await compile('echo', { settings: { level: '--help' } })).stdout, 'ABC1')
})

test('a compiler can also read the text of any file below its folder from its input', async () => {
  const read = async (order: object) => JSON.parse((await compile('reader', order)).stdout)
  assert.deepEqual(await read({ path: 'lib/new.txt' }), ['ABC', join(folder, 'lib/new.txt'), folder])
  assert.deepEqual(await read({ path: '--help' }), ['ABC', join(folder, '--help'), folder])
  assert.deepEqual(await read({}), ['ABC', join(folder, 'main.txt'), folder])
})

test('a compiler that ends before it has read everything only ends', async () => {
  assert.deepEqual((await compile('hasty', { source: 'x'.repeat(150_000) })).end, { kind: 'exit', code: 2 })
})

test('a compiler that breaks down or cannot start says why', async () => {
  assert.deepEqual((await compile('crash')).end, { kind: 'stopped', reason: 'The compiler crashed (SIGSEGV).' })
  assert.deepEqual((await compile('homeless')).end, { kind: 'stopped', reason: `The folder ${nowhere} cannot be read.` })
  assert.deepEqual((await compile('missing')).end, { kind: 'stopped', reason: `There is no program ${nowhere}. Perhaps it has to be built first.` })
})

test('a compiler that prints or runs without end is stopped with everything it started, and what it said is kept', async () => {
  const flood = await compile('flood')
  assert.match(JSON.stringify(flood.end), /printed too much/)
  assert.match(flood.stdout, /^x+$/)
  const parent = await compile('parent')
  assert.deepEqual(parent.end, { kind: 'stopped', reason: 'Stopped after 0.4 seconds.' })
  assert.ok(await ended(Number(parent.stdout)))
  // One that ends by itself does not leave its child behind either.
  const leaver = await compile('leaver')
  assert.deepEqual(leaver.end, { kind: 'exit', code: 0 })
  assert.ok(await ended(Number(leaver.stdout)))
})

test('nothing waits for a process that nobody can stop', async () => {
  const start = performance.now()
  const { stdout } = await compile('runaway')
  assert.ok(performance.now() - start < 2000)
  process.kill(Number(stdout))
})

test('a compiler is stopped as soon as the page does not wait for it anymore', async () => {
  const cancelled = { kind: 'stopped', reason: 'Cancelled.' }
  assert.deepEqual((await compile('parent', {}, AbortSignal.abort())).end, cancelled)
  assert.deepEqual((await compile('parent', {}, AbortSignal.timeout(200))).end, cancelled)
})

test('neither a compiler nor its folder outlives the server', async () => {
  const note = join(folder, 'pid')
  // Files that appear in the meantime keep the folder from being removed.
  const busy = `const fs = require('fs'); fs.writeFileSync(process.argv[1], JSON.stringify([process.pid, process.cwd()]))
    for (let n = 0; n < 20000; n++) fs.writeFileSync('f' + n, ''); setTimeout(() => {}, 5000)`
  const script = `import { createBridge } from ${JSON.stringify(import.meta.resolve('../src/bridge/bridge.ts'))}
    const compiler = { takes: { kind: 'file', name: 'a' }, command: () => ['-e', ${JSON.stringify(busy)}, ${JSON.stringify(note)}] }
    const bridge = createBridge({ find: () => ({ compiler, program: process.execPath, files: null }) })
    const headers = { host: 'localhost', origin: 'http://localhost', 'content-type': 'application/json' }
    void bridge(new Request('http://localhost/api/compile', { method: 'POST', headers, body: '{"compiler":"a","source":"","settings":{}}' }))
    // The file is there a moment before its text.
    setInterval(() => { if (statSync(${JSON.stringify(note)}, { throwIfNoEntry: false })?.size) process.exit() }, 20)
    import { statSync } from 'node:fs'`
  const server = spawn(process.execPath, ['--input-type=module', '-e', script], { stdio: ['ignore', 'ignore', 'inherit'] })
  await new Promise((resolve) => server.on('exit', resolve))
  const [pid, own] = JSON.parse(await readFile(note, 'utf8')) as [number, string]
  assert.ok(await ended(pid))
  assert.equal(existsSync(own), false)
})

test('the page can open source files below the folder of a compiler, and nothing else', async () => {
  const outside = await mkdtemp(join(tmpdir(), 'obyczm-out-'))
  await Promise.all(['lib/deep', '.git', 'target'].map((path) => mkdir(join(folder, path), { recursive: true })))
  await Promise.all(['b.txt', 'lib/a.txt', 'lib/deep/c.txt', 'lib/key.pem', 'lib/x.core', 'lib/y.lib.core', '.git/d.txt', 'target/e.txt'].map((path) => writeFile(join(folder, path), path)))
  await writeFile(join(outside, 'f.txt'), 'secret')
  await mkdir(join(folder, 'closed'), { mode: 0 })
  await Promise.all([symlink(outside, join(folder, 'away')), symlink(join(outside, 'f.txt'), join(folder, 'f.txt')), symlink('../lib', join(folder, 'lib/loop')), symlink('lib/key.pem', join(folder, 'g.txt'))])
  const open = async (path: string) => { const answer = await get(`/api/files?compiler=reader&path=${encodeURIComponent(path)}`); return answer.ok ? (await answer.json()).source : answer.status }
  assert.deepEqual(await (await get('/api/files?compiler=reader')).json(), ['b.txt', 'lib/a.txt', 'lib/deep/c.txt', 'lib/y.lib.core'])
  assert.deepEqual(await Promise.all(['b.txt', 'lib/deep/c.txt'].map(open)), ['b.txt', 'lib/deep/c.txt'])
  const refused = ['lib/key.pem', '.git/d.txt', 'f.txt', 'away/f.txt', 'g.txt', `../${outside.split('/').at(-1)}/f.txt`, join(outside, 'f.txt'), 'lib', '']
  assert.deepEqual(await Promise.all(refused.map(open)), refused.map(() => 404))
  await writeFile(join(folder, 'b.txt'), 'x'.repeat(200_001))
  assert.equal(await open('b.txt'), 413)
  assert.equal((await get('/api/files?compiler=reader', {}, AbortSignal.abort())).ok, false, 'nobody waits for the list')
  // Without a folder, or with one that is not there, an empty list would be a riddle.
  const refusal = async (compiler: string) => { const answer = await get(`/api/files?compiler=${compiler}`); return [answer.status, (await answer.json()).message] }
  assert.deepEqual(await refusal('echo'), [404, 'This compiler has no source files to open.'])
  assert.deepEqual(await refusal('other'), [404, 'There is no compiler "other" here.'])
  assert.deepEqual(await refusal('homeless'), [404, `The folder ${nowhere} cannot be read.`])
  await Promise.all([rm(outside, { recursive: true }), rmdir(join(folder, 'closed'))])
})

test('other web sites and malformed orders are turned away', async () => {
  const order = { compiler: 'echo', source: '', settings: {} }
  assert.equal((await post(order)).status, 200)
  for (const origin of ['https://example.com', 'http://localhost:3000', 'null', '']) assert.equal((await post(order, { origin })).status, 403)
  const silent = new Request('http://127.0.0.1:8080/api/compile', { method: 'POST', headers: { ...HOST, 'content-type': 'application/json' }, body: JSON.stringify(order) })
  assert.equal((await bridge(silent)).status, 403)
  assert.equal((await post(order, { host: 'example.com:8080', origin: 'http://example.com:8080' })).status, 403)
  assert.equal((await get('/api/files?compiler=reader', { host: 'example.com' })).status, 403)
  const asks = async (site: string) => (await get('/api/files?compiler=reader', { 'sec-fetch-site': site })).status
  assert.deepEqual(await Promise.all(['same-origin', 'none', 'same-site', 'cross-site'].map(asks)), [200, 200, 403, 403])
  // Another site can have a browser fetch this ahead, as if it were a visit.
  assert.equal((await get('/api/files?compiler=reader', { 'sec-fetch-site': 'none', 'sec-purpose': 'prefetch' })).status, 403)
  assert.equal((await post(order, { 'content-type': 'text/plain' })).status, 415)
  assert.equal((await post({ compiler: 'echo' })).status, 400)
  assert.equal((await post({ ...order, compiler: 'other' })).status, 404)
  assert.equal((await post('{')).status, 400)
  assert.equal((await post({ ...order, source: 'x'.repeat(200_001) })).status, 413)
})
