import type { Compiler, CompilerInfo } from '../../kit/index.ts'
import type { Request, Response } from './responder.ts'
import type { Subject } from './subject.ts'

/** The part of a `Worker` that is needed here. */
export interface WorkerLike {
  onmessage: ((event: { readonly data: Response }) => void) | null
  postMessage(request: Request): void
  terminate(): void
}

type Order = Request extends infer Each ? (Each extends Request ? Omit<Each, 'ticket'> : never) : never
type Answer<Kind extends Response['kind']> = Extract<Response, { readonly kind: Kind }>

/**
 * Sends one request at a time to a worker. Requests that were given up while they waited are never sent, so typing
 * faster than the compiler compiles does not pile up work. A worker that does not answer is replaced.
 */
export class PageEngine {
  readonly #start: () => WorkerLike
  readonly #millis: number
  #worker: WorkerLike | null = null
  #ticket = 0
  #turn: Promise<unknown> = Promise.resolve()

  constructor(start: () => WorkerLike, millis = 6000) {
    this.#start = start
    this.#millis = millis
  }

  subject({ id, title, summary, controls, examples, input, highlight }: Compiler): Subject {
    const info: CompilerInfo = { id, title, summary, controls, examples, highlight, ...(input && { input }) }
    return {
      info, place: 'page', patience: 90, files: null,
      observe: async ({ source, settings }, signal) => {
        const { trace, ticket: of } = await this.#ask<'compiled'>({ kind: 'compile', compiler: id, source, settings }, signal)
        return {
          source, trace, problem: null,
          evaluate: async (text, abort) =>
            new Map((await this.#ask<'evaluated'>({ kind: 'evaluate', of, input: text }, abort)).evaluations),
        }
      },
    }
  }

  #ask<Kind extends Response['kind']>(order: Order, signal: AbortSignal): Promise<Answer<Kind>> {
    const answer = this.#turn.then(() => {
      signal.throwIfAborted()
      return this.#send(order) as Promise<Answer<Kind>>
    })
    this.#turn = answer.catch(() => {})
    return answer
  }

  #send(order: Order): Promise<Response> {
    const worker = this.#worker ??= this.#start()
    const ticket = ++this.#ticket
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        worker.terminate()
        this.#worker = null
        reject(new Error(`Stopped after ${this.#millis / 1000} seconds without an answer.`))
      }, this.#millis)
      worker.onmessage = ({ data }) => {
        if (data.ticket !== ticket) return
        clearTimeout(timer)
        if (data.kind === 'crashed') reject(new Error(data.message))
        else resolve(data)
      }
      worker.postMessage({ ...order, ticket })
    })
  }
}
