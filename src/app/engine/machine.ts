import type { ExternalCompiler, Order, Output, Reading } from '../../adapters/index.ts'
import type { Files, Subject } from './subject.ts'

/** Asks the local server. If it refuses, it says why. */
async function ask<Answer>(path: string, init?: RequestInit): Promise<Answer> {
  const response = await fetch(path, init)
  const answer: unknown = await response.json()
  if (!response.ok) throw new Error((answer as { readonly message: string }).message)
  return answer as Answer
}

const filesOf = (compiler: string): Files => ({
  list: (signal) => ask(`/api/files?${new URLSearchParams({ compiler })}`, { signal }),
  read: async (path, signal) => {
    const { source } = await ask<{ readonly source: string }>(`/api/files?${new URLSearchParams({ compiler, path })}`, { signal })
    // The editor knows only one kind of line end, and its offsets have to fit the text.
    return source.replace(/\r\n?/g, '\n')
  },
})

/** What kept a compiler from finishing. If it failed and the trace does not show where, its own words have to do. */
function problemOf({ trace, problem }: Reading, { end, stderr }: Output): string | null {
  if (problem !== undefined) return problem
  if (end.kind === 'stopped') return end.reason
  const isExplained = end.code === 0 || trace.runs.some(({ result }) => result.kind === 'failed')
  return isExplained ? null : stderr.trim() || `The compiler ended with code ${end.code}.`
}

/** A compiler that the local server runs. */
export const machineSubject = (info: ExternalCompiler): Subject => ({
  info, place: 'machine', patience: 350, files: info.takes.kind === 'stdin' && info.takes.files ? filesOf(info.id) : null,
  observe: async (task, signal) => {
    const order: Order = { ...task, compiler: info.id }
    const output = await ask<Output>('/api/compile', {
      method: 'POST', signal, headers: { 'content-type': 'application/json' }, body: JSON.stringify(order),
    })
    const reading = info.read(task.source, output)
    const { trace, evaluations } = reading
    return { source: task.source, trace, problem: problemOf(reading, output), evaluate: evaluations?.size ? async () => evaluations : null }
  },
})
