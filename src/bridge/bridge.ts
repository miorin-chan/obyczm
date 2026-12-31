/**
 * Runs external compilers for a page in the browser. The page says which compiler to run on what text, and which file
 * the text belongs to; everything else about the command comes from here.
 */

import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { access, constants, readdir, readFile, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ExternalCompiler, Order, Output, SourceFiles } from '../adapters/external.ts'

/** A compiler, and where it is on this machine. */
export interface Installation {
  readonly compiler: ExternalCompiler
  /** An absolute path, or the name of a command. */
  readonly program: string
  /** The source files that the page can open, and with them the folder where the compiler runs. Both paths are absolute. */
  readonly files: SourceFiles | null
}

export interface BridgeOptions {
  /** Finds a compiler by its id. */
  readonly find: (id: string) => Installation | undefined
  readonly limits?: Partial<Limits>
}

export interface Limits {
  readonly sourceBytes: number
  readonly outputBytes: number
  readonly millis: number
}

const LIMITS: Limits = { sourceBytes: 1 << 20, outputBytes: 1 << 24, millis: 10_000 }

/** Whether a program can be started, or a folder be entered. */
export const isUsable = (path: string): Promise<boolean> => access(path, constants.X_OK).then(() => true, () => false)

const json = (value: unknown, status = 200): Response => Response.json(value, { status, headers: { 'cache-control': 'no-store' } })
const refuse = (status: number, message: string): Response => json({ message }, status)
const unknown = (id: string): string => `There is no compiler "${id}" here.`
const unreadable = (folder: string): string => `The folder ${folder} cannot be read.`

export function createBridge({ find, limits: changed }: BridgeOptions): (request: Request) => Promise<Response> {
  const limits = { ...LIMITS, ...changed }

  const compile = async (request: Request): Promise<Response> => {
    if (request.headers.get('content-type') !== 'application/json') return refuse(415, 'Expected JSON.')
    const body = await readBody(request, limits.sourceBytes)
    if (body === null) return refuse(413, 'The program is too long.')
    if (!isOrder(body)) return refuse(400, 'Expected a compiler, a source text, and settings.')
    const installation = find(body.compiler)
    if (!installation) return refuse(404, unknown(body.compiler))
    return json(await run(installation, body, limits, request.signal))
  }

  /** The source files in the folder of a compiler, or the text of one of them. Nothing else can be read. */
  const files = async (asked: URLSearchParams, signal: AbortSignal): Promise<Response> => {
    const [id, path] = [asked.get('compiler') ?? '', asked.get('path')]
    const installation = find(id)
    if (!installation) return refuse(404, unknown(id))
    if (!installation.files) return refuse(404, 'This compiler has no source files to open.')
    const { folder, endings } = installation.files
    const found = await sourcesIn(folder, endings, signal).catch(() => null)
    if (found === null) return refuse(404, unreadable(folder))
    if (path === null) return json(found)
    if (!found.includes(path)) return refuse(404, `There is no source file "${path}" in ${folder}.`)
    if ((await stat(join(folder, path))).size > limits.sourceBytes) return refuse(413, 'The program is too long.')
    return json({ source: await readFile(join(folder, path), 'utf8') })
  }

  return async (request) => {
    const { pathname, searchParams } = new URL(request.url)
    if (!isVisit(request)) return refuse(403, 'Only this machine can use this server.')
    if (!isOwn(request)) return refuse(403, 'Only pages from this server can use it.')
    if (pathname === '/api/files' && request.method === 'GET') return files(searchParams, request.signal)
    if (pathname === '/api/compile' && request.method === 'POST') return compile(request)
    return refuse(404, 'There is nothing here.')
  }
}

/**
 * Whether the request names this machine and somebody waits for the answer. Another site can point a name of its own
 * here, but cannot hide that name. It can also have a browser fetch something ahead, which looks like a visit otherwise.
 */
export const isVisit = ({ headers }: Request): boolean =>
  /^(?:127\.0\.0\.1|localhost)(?::\d+)?$/.test(headers.get('host') ?? '') && !headers.has('sec-purpose')

/** Whether no other site is behind the request. It could not read the answer, but it could keep this machine busy. */
function isOwn({ method, headers }: Request): boolean {
  // Older browsers say where a request comes from only if it is a POST.
  const site = headers.get('sec-fetch-site') ?? 'none'
  return ['none', 'same-origin'].includes(site) && (method === 'GET' || headers.get('origin') === `http://${headers.get('host')}`)
}

const SKIPPED = /^\.|^(?:build|node_modules|target)$/

/** Source files below a folder, by their paths from there. Links are not followed, so all of them really are there. */
async function sourcesIn(folder: string, endings: readonly string[], signal: AbortSignal): Promise<readonly string[]> {
  signal.throwIfAborted()
  const entries = (await readdir(folder, { withFileTypes: true })).filter(({ name }) => !SKIPPED.test(name))
  const found = await Promise.all(entries.map(async (entry): Promise<readonly string[]> => {
    // A folder in there can be closed to the server, which is no reason to hide the others.
    if (entry.isDirectory()) return (await sourcesIn(join(folder, entry.name), endings, signal).catch(() => [])).map((path) => `${entry.name}/${path}`)
    return entry.isFile() && endings.some((ending) => entry.name.endsWith(ending)) ? [entry.name] : []
  }))
  return found.flat().sort()
}

const isOrder = (value: unknown): value is Order => {
  if (typeof value !== 'object' || value === null) return false
  const { compiler, source, path, settings } = value as Record<string, unknown>
  return typeof compiler === 'string' && typeof source === 'string' && typeof settings === 'object' && settings !== null
    && (path === undefined || typeof path === 'string')
}

async function readBody(request: Request, limit: number): Promise<unknown> {
  const text = await request.text()
  if (text.length > limit) return null
  try { return JSON.parse(text) as unknown } catch { return undefined }
}

async function run(
  { compiler: { prepare, takes, command }, program, files }: Installation, { source, path = takes.name, settings }: Order,
  limits: Limits, signal: AbortSignal,
): Promise<Output> {
  const text = prepare?.(source) ?? source
  // An absolute path cannot be mistaken for an option.
  const readsInput = (cwd: string) => execute(program, command(join(cwd, path), settings), cwd, text, limits, signal)
  if (files) {
    // The system would blame the compiler for a folder that it cannot start in.
    return await isUsable(files.folder) ? readsInput(files.folder) : { end: { kind: 'stopped', reason: unreadable(files.folder) }, stdout: '', stderr: '' }
  }
  const own = mkdtempSync(join(tmpdir(), 'obyczm-'))
  // A process that was just killed can still finish a file in there.
  const remove = () => rmSync(own, { recursive: true, force: true, maxRetries: 9 })
  process.on('exit', remove)
  try {
    if (takes.kind === 'stdin') return await readsInput(own)
    await writeFile(join(own, takes.name), text)
    return await execute(program, command(takes.name, settings), own, '', limits, signal)
  } finally {
    process.off('exit', remove)
    remove()
  }
}

const execute = (
  program: string, args: readonly string[], cwd: string, input: string, limits: Limits, signal: AbortSignal,
): Promise<Output> => new Promise((resolve) => {
  // In a group of its own, it can be stopped together with everything that it starts.
  const child = spawn(program, args, { cwd, detached: true })
  const kill = () => { try { process.kill(-child.pid!, 'SIGKILL') } catch { /* It is gone, or never started. */ } }
  const texts = { stdout: [] as Buffer[], stderr: [] as Buffer[] }
  let bytes = 0
  const finish = (end: Output['end']) => {
    // Even a compiler that ends by itself can leave something running.
    kill()
    clearTimeout(timer)
    signal.removeEventListener('abort', cancel)
    process.off('exit', kill)
    resolve({ end, stdout: Buffer.concat(texts.stdout).toString(), stderr: Buffer.concat(texts.stderr).toString() })
  }
  /** Answers at once, because a process that left the group could keep the output open. */
  const stop = (reason: string) => {
    child.stdout.destroy()
    child.stderr.destroy()
    finish({ kind: 'stopped', reason })
  }
  const cancel = () => stop('Cancelled.')
  const timer = setTimeout(() => stop(`Stopped after ${limits.millis / 1000} seconds.`), limits.millis)
  signal.addEventListener('abort', cancel)
  // Before anyone removes the folder, because nothing may still write to it.
  process.prependListener('exit', kill)
  for (const name of ['stdout', 'stderr'] as const) {
    child[name].on('data', (chunk: Buffer) => {
      texts[name].push(chunk)
      bytes += chunk.length
      if (bytes > limits.outputBytes) stop('Stopped, because the compiler printed too much. Smaller imports help.')
    })
  }
  child.on('error', ({ code, message }: NodeJS.ErrnoException) =>
    finish({ kind: 'stopped', reason: code === 'ENOENT' ? `There is no program ${program}. Perhaps it has to be built first.` : message }))
  child.on('close', (code, cause) => finish(code === null ? { kind: 'stopped', reason: `The compiler crashed (${cause}).` } : { kind: 'exit', code }))
  // A compiler may end before it has read everything. Its exit code says why.
  child.stdin.on('error', () => {})
  child.stdin.end(input)
  if (signal.aborted) cancel()
})
