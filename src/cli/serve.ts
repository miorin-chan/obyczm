/** Serves the page on this machine, built anew for every visit, and runs the compilers that are programs of their own. */

import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { Readable } from 'node:stream'
import type { ReadableStream } from 'node:stream/web'
import { createBridge, isUsable, isVisit } from '../bridge/bridge.ts'
import type { Loaded } from './load.ts'
import { buildPage } from './page.ts'

type Answer = (request: Request) => Promise<Response>

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error))

/** Answers with the page, and with what the page asks for. A visit loads the compilers again, so a change in one only needs a reload. */
export function createSite(first: Loaded, load: () => Promise<Loaded>): Answer {
  let latest = first
  const bridge = createBridge({ find: (id) => latest.installations.get(id) })

  /** The page, or what is wrong with a compiler that somebody is working on. */
  const visit = async (): Promise<Response> => {
    try {
      latest = await load()
      return new Response(await buildPage(latest.paths, { minify: false, hasServer: true }), { headers: {
        'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'content-security-policy': "frame-ancestors 'none'",
      } })
    } catch (error) {
      return new Response(messageOf(error), { status: 500, headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' } })
    }
  }

  return async (request) => {
    const { pathname } = new URL(request.url)
    if (pathname.startsWith('/api/')) return bridge(request)
    // Another site may link to the page, but it cannot have it built over and over by asking for it as a picture.
    const isPage = pathname === '/' && isVisit(request) && (request.headers.get('sec-fetch-dest') ?? 'document') === 'document'
    return isPage ? visit() : new Response('There is nothing here.', { status: 404 })
  }
}

function toRequest(incoming: IncomingMessage, port: number, signal: AbortSignal): Request {
  const headers = Object.entries(incoming.headers).flatMap(([name, value]): [string, string][] => (typeof value === 'string' ? [[name, value]] : []))
  const { method = 'GET' } = incoming
  return new Request(new URL(incoming.url ?? '/', `http://127.0.0.1:${port}`), {
    method, headers, signal,
    ...(method === 'GET' || method === 'HEAD' ? {} : { body: Readable.toWeb(incoming) as ReadableStream<Uint8Array>, duplex: 'half' }),
  } as RequestInit)
}

/** Connects answers with a server of Node. Any site can send requests that cannot even be read, and they get an answer as well. */
export const listenerFor = (port: number, answer: Answer) => async (incoming: IncomingMessage, outgoing: ServerResponse): Promise<void> => {
  // A page that moved on does not need its answer, so the compiler behind it can stop.
  const left = new AbortController()
  outgoing.on('close', () => left.abort())
  const attempt = async () => answer(toRequest(incoming, port, left.signal))
  const response = await attempt().catch((error: unknown) => Response.json({ message: messageOf(error) }, { status: 500 }))
  outgoing.writeHead(response.status, Object.fromEntries(response.headers))
  outgoing.end(Buffer.from(await response.arrayBuffer()))
}

/** Starts the server. */
export async function serve(port: number, load: () => Promise<Loaded>): Promise<void> {
  const first = await load()
  for (const { compiler, program } of first.installations.values()) {
    if (program.includes('/') && !(await isUsable(program))) console.warn(`${compiler.title}: there is no program ${program} yet.`)
  }

  // The compilers that are still running end with it.
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) process.on(signal, () => process.exit())

  const listener = listenerFor(port, createSite(first, load))
  const server = createServer((incoming, outgoing) => { listener(incoming, outgoing).catch(() => outgoing.destroy()) })
  await new Promise<void>((resolve, reject) => { server.on('error', reject).listen(port, '127.0.0.1', resolve) })
  console.log(`http://127.0.0.1:${port}`)
}
