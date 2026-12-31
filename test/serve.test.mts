import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import type { Loaded } from '../src/cli/load.ts'
import { createSite, listenerFor } from '../src/cli/serve.ts'

const loaded = (...paths: readonly string[]): Loaded => ({ paths, compilers: [], installations: new Map() })

test('a request that cannot be read gets an answer, like any other, and does not end the server', async () => {
  const listener = listenerFor(80, async ({ url }) => new Response(url))
  /** What Node would send back. No port is opened, because not every sandbox allows that. */
  const ask = async (url: string, method = 'GET') => {
    const sent: unknown[] = []
    const outgoing = Object.assign(new EventEmitter(), { writeHead: (status: number) => { sent.push(status) }, end: (body: Buffer) => { sent.push(String(body)) } })
    await listener({ url, method, headers: {} } as IncomingMessage, outgoing as unknown as ServerResponse)
    return sent
  }
  assert.deepEqual(await ask('/a'), [200, 'http://127.0.0.1/a'])
  assert.deepEqual(await ask('//'), [500, '{"message":"Invalid URL"}'])
  assert.equal((await ask('/a', 'TRACE'))[0], 500)
})

test('a visit takes in what has changed, and says what is wrong with it', async () => {
  const answers = [() => loaded(fileURLToPath(new URL('../examples/calculator/index.ts', import.meta.url))), () => { throw new Error('a.ts: broken') }]
  const site = createSite(loaded(), async () => answers.shift()!())
  const visit = (headers: Readonly<Record<string, string>> = {}) => site(new Request('http://127.0.0.1/', { headers: { host: '127.0.0.1', ...headers } }))
  // Neither a picture nor another site's guess about the next visit is one.
  assert.deepEqual([(await visit({ 'sec-fetch-dest': 'image' })).status, (await visit({ 'sec-purpose': 'prefetch' })).status], [404, 404])
  assert.match(await (await visit()).text(), /Arithmetic for a stack machine/)
  const broken = await visit()
  assert.deepEqual([broken.status, broken.headers.get('content-type'), await broken.text()], [500, 'text/plain; charset=utf-8', 'a.ts: broken'])
})
