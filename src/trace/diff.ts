import type { NodeId, TextView, Token } from './model.ts'
import { nodesOf } from './lineage.ts'

/** One line of the merged text of two versions, by line number in each. */
export type DiffLine =
  | { readonly kind: 'same'; readonly before: number; readonly after: number }
  | { readonly kind: 'removed'; readonly before: number }
  | { readonly kind: 'added'; readonly after: number }

/** A name without the number that a compiler prints behind it, as in `x[#7]` or `x%7`. */
export const withoutNumber = (name: string): string => name.replace(/\W+\d+\W*$/, '')

/**
 * What a line says. A variable that only has a new number is still the same. But a copy that a pass made of it goes by
 * another name, and a line that now names the copy says something else. A symbol that is the name itself adds nothing,
 * so the line also equals the one of a source text in which nobody has looked the name up yet.
 */
const textOf = (tokens: readonly Token[]): string => tokens.map(({ symbol, text }) =>
  (symbol === undefined || symbol === text ? text : `${withoutNumber(text)}\u0001${symbol}`)).join('').trim()

/**
 * The shortest edit script between the lines of two versions (Myers, 1986). Indentation does not count, because a
 * block that moves outward has not changed.
 */
export function diffLines(before: TextView, after: TextView, limit = 4000): readonly DiffLine[] {
  const a = before.lines.map(textOf)
  const b = after.lines.map(textOf)
  let head = 0
  while (head < a.length && head < b.length && a[head] === b[head]) head++
  let tail = 0
  while (tail < a.length - head && tail < b.length - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail++

  const n = a.length - head - tail
  const m = b.length - head - tail
  const same = (i: number, j: number): DiffLine => ({ kind: 'same', before: i, after: j })
  const prefix = Array.from({ length: head }, (_, i) => same(i, i))
  const suffix = Array.from({ length: tail }, (_, i) => same(a.length - tail + i, b.length - tail + i))

  // reached[most + k] is the furthest x on diagonal k = x - y after the current number of edits.
  const most = Math.min(n + m, limit) + 1
  const reached = new Int32Array(2 * most + 1).fill(-1)
  reached[most + 1] = 0
  /** What `reached` was before each number of edits, from diagonal -edits - 1 to edits + 1. */
  const history: Int32Array[] = []
  const climb = (k: number, edits: number, from: Int32Array, middle: number) =>
    k === -edits || (k !== edits && from[middle + k - 1]! < from[middle + k + 1]!)
  let found = false
  for (let edits = 0; edits < most && !found; edits++) {
    history.push(reached.slice(most - edits - 1, most + edits + 2))
    for (let k = -edits; k <= edits && !found; k += 2) {
      let x = climb(k, edits, reached, most) ? reached[most + k + 1]! : reached[most + k - 1]! + 1
      while (x < n && x - k < m && a[head + x] === b[head + x - k]) x++
      reached[most + k] = x
      found = x >= n && x - k >= m
    }
  }
  if (!found) {
    return [...prefix, ...a.slice(head, head + n).map((_, i): DiffLine => ({ kind: 'removed', before: head + i })),
      ...b.slice(head, head + m).map((_, i): DiffLine => ({ kind: 'added', after: head + i })), ...suffix]
  }

  const middle: DiffLine[] = []
  let x = n
  let y = m
  for (let edits = history.length - 1; edits >= 0; edits--) {
    const from = history[edits]!
    const k = x - y
    const previousK = climb(k, edits, from, edits + 1) ? k + 1 : k - 1
    const previousX = edits === 0 ? 0 : from[edits + 1 + previousK]!
    const previousY = edits === 0 ? 0 : previousX - previousK
    while (x > previousX && y > previousY && (edits === 0 || x > previousX) && x > 0 && y > 0
      && a[head + x - 1] === b[head + y - 1]) {
      x--; y--
      middle.push(same(head + x, head + y))
    }
    if (edits === 0) break
    if (x > previousX) middle.push({ kind: 'removed', before: head + --x })
    else if (y > previousY) middle.push({ kind: 'added', after: head + --y })
  }
  middle.reverse()
  return [...prefix, ...removalsFirst(middle), ...suffix]
}

/** Within one changed stretch, shows what went away above what replaced it. */
function removalsFirst(lines: readonly DiffLine[]): readonly DiffLine[] {
  const result: DiffLine[] = []
  let added: DiffLine[] = []
  for (const line of lines) {
    if (line.kind === 'added') added.push(line)
    else if (line.kind === 'removed') result.push(line)
    else {
      result.push(...added, line)
      added = []
    }
  }
  return [...result, ...added]
}

/** Nodes that a pass created: present afterwards, absent before. */
export const createdNodes = (before: TextView, after: TextView): ReadonlySet<NodeId> =>
  nodesOf(after).difference(nodesOf(before))
