/** A pretty printer in the style of Wadler and Leijen that also records where each node ended up. */

import type { NodeId, Position, Region, SymbolId, TextView, Token, TokenRole } from '../trace/model.ts'

export type Doc =
  | { readonly kind: 'token'; readonly token: Token }
  | { readonly kind: 'cat'; readonly docs: readonly Doc[] }
  /** A line break, or `flat` when the enclosing group fits on one line. */
  | { readonly kind: 'break'; readonly flat: string }
  | { readonly kind: 'newline' }
  | { readonly kind: 'nest'; readonly doc: Doc }
  | { readonly kind: 'group'; readonly doc: Doc }
  | { readonly kind: 'node'; readonly node: NodeId; readonly doc: Doc }
  /** A remark set to the right of the current line, aligned with the others. */
  | { readonly kind: 'margin'; readonly doc: Doc }

/** Anything {@link doc} accepts: a document, plain punctuation or spacing, or nothing. */
export type DocLike = Doc | string | null | readonly DocLike[]

const INDENT = 2

export const token = (role: TokenRole, text: string, symbol?: SymbolId): Doc =>
  ({ kind: 'token', token: symbol === undefined ? { text, role } : { text, role, symbol } })

export function doc(...parts: readonly DocLike[]): Doc {
  const docs = parts.flatMap((part): readonly Doc[] => {
    if (part === null || part === '') return []
    if (typeof part === 'string') return [token('punctuation', part)]
    if (Array.isArray(part)) return [doc(...part as readonly DocLike[])]
    return [part as Doc]
  })
  return docs.length === 1 ? docs[0]! : { kind: 'cat', docs }
}

export const keyword = (text: string): Doc => token('keyword', text)
export const operator = (text: string): Doc => token('operator', text)
export const constant = (text: string): Doc => token('constant', text)
export const comment = (text: string): Doc => token('comment', text)

/** A space, or a line break when the group is too wide. */
export const line: Doc = { kind: 'break', flat: ' ' }
/** Nothing, or a line break when the group is too wide. */
export const softline: Doc = { kind: 'break', flat: '' }
export const newline: Doc = { kind: 'newline' }

export const nest = (...parts: readonly DocLike[]): Doc => ({ kind: 'nest', doc: doc(...parts) })
export const group = (...parts: readonly DocLike[]): Doc => ({ kind: 'group', doc: doc(...parts) })
export const at = (node: NodeId, ...parts: readonly DocLike[]): Doc => ({ kind: 'node', node, doc: doc(...parts) })
export const margin = (...parts: readonly DocLike[]): Doc => ({ kind: 'margin', doc: doc(...parts) })

export const join = (separator: DocLike, docs: readonly DocLike[]): Doc =>
  doc(...docs.flatMap((item, index) => (index === 0 ? [item] : [separator, item])))

/** `open a, b, c close`, one item per line when they do not fit on one. */
export const list = (open: string, items: readonly DocLike[], close: string): Doc =>
  items.length === 0
    ? doc(open, close)
    : group(open, nest(softline, join([',', line], items)), softline, close)

// --- Layout --------------------------------------------------------------------------------------------------------

type Mode = 'flat' | 'broken'
type Work =
  | { readonly kind: 'doc'; readonly indent: number; readonly mode: Mode; readonly doc: Doc }
  | { readonly kind: 'close'; readonly node: NodeId; readonly from: Position; readonly slot: number }

/** Whether `next` and what follows it on the same line fit in `room` columns. */
function fits(room: number, next: Doc, rest: readonly Work[]): boolean {
  let left = room
  let restIndex = rest.length
  const stack: { readonly mode: Mode; readonly doc: Doc }[] = [{ mode: 'flat', doc: next }]
  while (left >= 0) {
    const item = stack.pop()
    if (!item) {
      if (restIndex === 0) return true
      const work = rest[--restIndex]!
      if (work.kind === 'doc') stack.push({ mode: work.mode, doc: work.doc })
      continue
    }
    const { mode, doc: current } = item
    switch (current.kind) {
      case 'token': left -= current.token.text.length; break
      case 'cat': for (let i = current.docs.length - 1; i >= 0; i--) stack.push({ mode, doc: current.docs[i]! }); break
      case 'break':
        if (mode === 'broken') return true
        left -= current.flat.length
        break
      // A newline inside the group itself means that the group cannot be flat.
      case 'newline': return mode === 'broken'
      case 'nest': case 'node': stack.push({ mode, doc: current.doc }); break
      case 'group': stack.push({ mode: mode === 'flat' ? 'flat' : 'broken', doc: current.doc }); break
      case 'margin': break
    }
  }
  return false
}

const MARGIN_GAP = 3
const MARGIN_COLUMN_MAX = 52

/** Lays a document out in `width` columns. */
export function layout(root: Doc, width = 72): TextView {
  const lines: Token[][] = [[]]
  const margins = new Map<number, readonly Token[]>()
  const regions: (Region | null)[] = []
  let column = 0
  const position = (): Position => ({ line: lines.length - 1, column })
  const write = (item: Token) => {
    if (item.text === '') return
    lines.at(-1)!.push(item)
    column += item.text.length
  }
  const breakLine = (indent: number) => {
    lines.push([])
    column = 0
    if (indent > 0) write({ text: ' '.repeat(indent), role: 'plain' })
  }

  const stack: Work[] = [{ kind: 'doc', indent: 0, mode: 'broken', doc: root }]
  for (let work = stack.pop(); work; work = stack.pop()) {
    if (work.kind === 'close') {
      regions[work.slot] = { node: work.node, from: work.from, to: position() }
      continue
    }
    const { indent, mode, doc: current } = work
    switch (current.kind) {
      case 'token': write(current.token); break
      case 'cat':
        for (let i = current.docs.length - 1; i >= 0; i--) stack.push({ kind: 'doc', indent, mode, doc: current.docs[i]! })
        break
      case 'break':
        if (mode === 'flat') write({ text: current.flat, role: 'plain' })
        else breakLine(indent)
        break
      case 'newline': breakLine(indent); break
      case 'nest': stack.push({ kind: 'doc', indent: indent + INDENT, mode, doc: current.doc }); break
      case 'group':
        stack.push({
          kind: 'doc', indent, doc: current.doc,
          mode: mode === 'flat' || fits(width - column, current.doc, stack) ? 'flat' : 'broken',
        })
        break
      case 'node':
        // The slot is taken on the way in, so that outer regions come first.
        stack.push({ kind: 'close', node: current.node, from: position(), slot: regions.length })
        regions.push(null)
        stack.push({ kind: 'doc', indent, mode, doc: current.doc })
        break
      case 'margin':
        margins.set(lines.length - 1, layout(current.doc, Number.POSITIVE_INFINITY).lines.flat())
        break
    }
  }

  if (margins.size > 0) {
    const widthOf = (tokens: readonly Token[]) => tokens.reduce((sum, item) => sum + item.text.length, 0)
    const widest = Math.max(...[...margins.keys()].map((index) => widthOf(lines[index]!)))
    const start = Math.min(MARGIN_COLUMN_MAX, widest + MARGIN_GAP)
    for (const [index, note] of margins) {
      const gap = Math.max(MARGIN_GAP, start - widthOf(lines[index]!))
      lines[index]!.push({ text: ' '.repeat(gap), role: 'plain' }, ...note)
    }
  }
  return { kind: 'text', lines, regions: regions.filter((region) => region !== null) }
}
