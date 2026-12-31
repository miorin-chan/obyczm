/** What a card shows, as rows and columns of one character grid, so that every highlight is simple arithmetic. */

import {
  diffLines, nodeAt, occurrences,
  type DiffLine, type GraphNode, type GraphView, type NodeId, type Position, type Region, type SymbolId, type TextView, type Token,
} from '../../trace/index.ts'

// --- Following lines -----------------------------------------------------------------------------------------------

/** A version of a text whose lines know which lines of the version before they were. */
export interface TrackedText {
  readonly view: TextView
  /** One name per line. A line keeps its name for as long as it stays in the text. */
  readonly keys: readonly string[]
  /** What changed since the version before. */
  readonly diff: readonly DiffLine[] | null
  readonly before: TrackedText | null
}

export function trackLines(views: readonly TextView[]): readonly TrackedText[] {
  const tracked: TrackedText[] = []
  for (const [version, view] of views.entries()) {
    const before = tracked.at(-1) ?? null
    const diff = before && diffLines(before.view, view)
    const kept = new Map(diff?.flatMap((line): [number, string][] =>
      (line.kind === 'same' ? [[line.after, before!.keys[line.before]!]] : [])))
    tracked.push({ view, diff, before, keys: view.lines.map((_, line) => kept.get(line) ?? `${version}:${line}`) })
  }
  return tracked
}

// --- Bodies --------------------------------------------------------------------------------------------------------

export interface TextRow {
  /** Keeps an element on screen with its line while versions change around it. */
  readonly key: string
  readonly kind: 'kept' | 'added' | 'removed'
  readonly tokens: readonly Token[]
  /** Line number in the version that the row comes from. */
  readonly line: number
}

export interface TextBody {
  readonly kind: 'text'
  readonly rows: readonly TextRow[]
  readonly view: TextView
  /** The version before, when its removed lines are among the rows. */
  readonly before: TextView | null
}

export type GraphRow =
  | { readonly kind: 'title'; readonly key: string; readonly text: string }
  | { readonly kind: 'node'; readonly key: string; readonly node: GraphNode }

export interface GraphBody {
  readonly kind: 'graph'
  readonly rows: readonly GraphRow[]
  /** Pairs of rows that an edge connects, upper row first. */
  readonly arcs: readonly (readonly [number, number])[]
}

export type Body = TextBody | GraphBody

export function textBody({ view, keys, diff, before }: TrackedText, showChanges: boolean): TextBody {
  const kept = (line: number, kind: 'kept' | 'added'): TextRow =>
    ({ key: keys[line]!, kind, tokens: view.lines[line]!, line })
  if (!showChanges || !diff || !before) {
    return { kind: 'text', view, before: null, rows: view.lines.map((_, line) => kept(line, 'kept')) }
  }
  return {
    kind: 'text', view, before: before.view,
    rows: diff.map((item): TextRow => {
      switch (item.kind) {
        case 'same': return kept(item.after, 'kept')
        case 'added': return kept(item.after, 'added')
        case 'removed': return { key: before.keys[item.before]!, kind: 'removed', tokens: before.view.lines[item.before]!, line: item.before }
      }
    }),
  }
}

export function graphBody({ groups }: GraphView): GraphBody {
  const titled = groups.length > 1
  const rows = groups.flatMap(({ title, nodes }): GraphRow[] => [
    ...(titled ? [{ kind: 'title' as const, key: `title ${title}`, text: title }] : []),
    ...nodes.map((node) => ({ kind: 'node' as const, key: node.node, node })),
  ])
  const rowOf = new Map(rows.flatMap((row, index): [NodeId, number][] => (row.kind === 'node' ? [[row.node.node, index]] : [])))
  return {
    kind: 'graph', rows,
    arcs: groups.flatMap(({ edges }) => edges.map(([a, b]): readonly [number, number] => {
      const [from, to] = [rowOf.get(a)!, rowOf.get(b)!]
      return from < to ? [from, to] : [to, from]
    })),
  }
}

const textOf = (tokens: readonly Token[]): string => tokens.map(({ text }) => text).join('')
const lengthOf = (tokens: readonly Token[]): number => tokens.reduce((sum, { text }) => sum + text.length, 0)
const indentOf = (tokens: readonly Token[]): number => /^\s*/.exec(textOf(tokens))![0].length
/** Room for a text. Chinese, Japanese, and Korean characters and emoji need up to two columns. */
export const roomFor = (text: string): number => [...text].reduce((sum, character) => sum + (character.codePointAt(0)! >= 0x1100 ? 2 : 1), 0)

/** A name, and behind it what the node got. */
const nameLength = ({ label, mark }: GraphNode): number => label.length + (mark ? mark.name.length + 2 : 0)

export const textColumns = (view: TextView): number => Math.max(0, ...view.lines.map((tokens) => roomFor(textOf(tokens))))
export const graphColumns = ({ groups }: GraphView): number => Math.max(0, ...groups.flatMap(({ nodes }) => nodes.map(nameLength)))

/** Where the text of a row ends. */
export function rowEnd(body: Body, index: number): number {
  const row = body.rows[index]
  if (!row) return 0
  switch (row.kind) {
    case 'title': return row.text.length
    case 'node': return nameLength(row.node)
    default: return roomFor(textOf(row.tokens))
  }
}

// --- Marks ---------------------------------------------------------------------------------------------------------

/** Some columns of one row. */
export interface Span {
  readonly row: number
  readonly from: number
  readonly to: number
}

export interface Mark {
  readonly node: NodeId
  readonly spans: readonly Span[]
}

/** A view that a text body is made of, and where its lines went. */
interface Layer {
  readonly view: TextView
  readonly rowOf: ReadonlyMap<number, number>
}

const layersOf = (body: TextBody): readonly [Layer, ...Layer[]] => {
  const rowsOf = (removed: boolean) =>
    new Map(body.rows.flatMap((row, index): [number, number][] => ((row.kind === 'removed') === removed ? [[row.line, index]] : [])))
  return [
    { view: body.view, rowOf: rowsOf(false) },
    ...(body.before ? [{ view: body.before, rowOf: rowsOf(true) }] : []),
  ]
}

const spansOf = ({ from, to }: Region, view: TextView, rowOf: ReadonlyMap<number, number>): readonly Span[] =>
  Array.from({ length: to.line - from.line + 1 }, (_, index) => from.line + index).flatMap((line) => {
    const row = rowOf.get(line)
    const tokens = view.lines[line]!
    if (row === undefined) return []
    const span = {
      row,
      from: line === from.line ? from.column : indentOf(tokens),
      to: line === to.line ? to.column : lengthOf(tokens),
    }
    return span.from < span.to ? [span] : []
  })

/** Where nodes stand. A node inside another one that is wanted too gets no mark of its own. */
export function marksOf(body: Body, nodes: ReadonlySet<NodeId>): readonly Mark[] {
  if (nodes.size === 0) return []
  if (body.kind === 'graph') {
    return body.rows.flatMap((row, index) =>
      (row.kind === 'node' && nodes.has(row.node.node) ? [{ node: row.node.node, spans: [wholeRow(index)] }] : []))
  }
  return layersOf(body).flatMap(({ view, rowOf }) => {
    const marks: Mark[] = []
    let end = { line: 0, column: 0 }
    for (const region of view.regions) {
      const { from, to } = region
      const covered = from.line < end.line || (from.line === end.line && from.column < end.column)
      if (covered || !nodes.has(region.node)) continue
      end = to
      const spans = spansOf(region, view, rowOf)
      if (spans.length > 0) marks.push({ node: region.node, spans })
    }
    return marks
  }).sort((a, b) => a.spans[0]!.row - b.spans[0]!.row)
}

/** The topmost row of every node that is on screen. */
export function firstRows(body: Body): ReadonlyMap<NodeId, number> {
  if (body.kind === 'graph') {
    return new Map(body.rows.flatMap((row, index): [NodeId, number][] => (row.kind === 'node' ? [[row.node.node, index]] : [])))
  }
  const found = new Map<NodeId, number>()
  for (const { view, rowOf } of layersOf(body)) {
    // From each line on, the next one that is on screen.
    const next = view.lines.map((_, line) => line)
    for (let line = next.length - 1; line >= 0; line--) if (!rowOf.has(line)) next[line] = next[line + 1] ?? Infinity
    for (const { node, from, to } of view.regions) {
      const line = next[from.line]!
      if (line <= to.line) found.set(node, Math.min(found.get(node) ?? Infinity, rowOf.get(line)!))
    }
  }
  return found
}

const isBefore = (a: Position, b: Position): boolean => a.line < b.line || (a.line === b.line && a.column < b.column)

/** Text that belongs to these nodes themselves and not to another node inside them. */
export function ownSpans(body: Body, nodes: ReadonlySet<NodeId>): readonly Span[] {
  if (body.kind === 'graph' || nodes.size === 0) return []
  const parts: Region[] = []
  const open: Region[] = []
  let at: Position = { line: 0, column: 0 }
  const advance = (to: Position) => {
    const around = open.at(-1)
    if (around && nodes.has(around.node) && isBefore(at, to)) parts.push({ node: around.node, from: at, to })
    at = to
  }
  const close = () => {
    advance(open.at(-1)!.to)
    open.pop()
  }
  for (const region of body.view.regions) {
    while (open.length > 0 && !isBefore(region.from, open.at(-1)!.to)) close()
    advance(region.from)
    open.push(region)
  }
  while (open.length > 0) close()

  const [{ view, rowOf }] = layersOf(body)
  return parts.flatMap((part) => spansOf(part, view, rowOf)).flatMap(({ row, from, to }) => {
    const found = body.rows[row]!
    const text = textOf(found.tokens).slice(from, to)
    return text.trim() === '' ? [] : [{ row, from: from + text.search(/\S/), to: from + text.trimEnd().length }]
  })
}

const wholeRow = (row: number): Span => ({ row, from: 0, to: Infinity })

/** Every place that names a symbol. */
export function symbolSpans(body: Body, symbol: SymbolId | null): readonly Span[] {
  if (symbol === null) return []
  if (body.kind === 'graph') {
    return body.rows.flatMap((row, index) => (row.kind === 'node' && row.node.symbol === symbol ? [wholeRow(index)] : []))
  }
  return layersOf(body).flatMap(({ view, rowOf }) => occurrences(view, symbol).flatMap(({ at, text }) => {
    const row = rowOf.get(at.line)
    return row === undefined ? [] : [{ row, from: at.column, to: at.column + text.length }]
  }))
}

export interface Hit {
  readonly node: NodeId | null
  readonly symbol: SymbolId | null
}

/** What stands at a place, or `null` before and after the text of a row. */
export function hitTest(body: Body, row: number, column: number): Hit | null {
  if (body.kind === 'graph') {
    const found = body.rows[row]
    return found?.kind === 'node' ? { node: found.node.node, symbol: found.node.symbol ?? null } : null
  }
  const found = body.rows[row]
  if (!found || column < indentOf(found.tokens)) return null
  let end = 0
  const token = found.tokens.find(({ text }) => { end += text.length; return column < end })
  if (!token) return null
  const view = found.kind === 'removed' ? body.before! : body.view
  const node = nodeAt(view, { line: found.line, column })
  const symbol = token.symbol ?? null
  return node === null && symbol === null ? null : { node, symbol }
}
