/** Where everything stands on the canvas, in world pixels. */

import type { Box, CanvasEdge, CubicEdgeGeometry, Point } from '@miorin/spatial-canvas'
import type { Diagnostic, Family, NodeId, PassRun, Remark } from '../../trace/index.ts'
import { firstRows, roomFor, type Body } from './body.ts'

/** Sizes that the stylesheet and the arithmetic share; {@link cardVariables} hands them to CSS. */
export const LINE = 20
export const CARD = {
  gap: 84,
  head: 40,
  /** Space above and below the lines. */
  pad: 10,
  /** Left of the code, where changed lines get their sign. */
  gutter: 26,
  /** Right of the code. */
  margin: 22,
  /** The line under a program that says how it ran, or takes its input. */
  foot: 34,
  notes: 272,
  /** What a collapsed card shrinks to. */
  spine: 40,
  spineHeight: 200,
  /** Left of a graph's names, where its edges arch. */
  arches: 92,
} as const

export const cardVariables: Readonly<Record<`--${string}`, string>> = {
  '--line': `${LINE}px`,
  ...Object.fromEntries(Object.entries(CARD).map(([name, value]) => [`--card-${name}`, `${value}px`])),
}

// --- Notes ---------------------------------------------------------------------------------------------------------

/** Remarks that say the same thing, as one note next to the first line that they are about. */
export interface Note {
  readonly key: string
  readonly tone: Remark['tone']
  readonly message: string
  readonly count: number
  readonly nodes: readonly NodeId[]
  /** The row it belongs to; `null` if what it is about is not on screen. */
  readonly row: number | null
  readonly y: number
  readonly height: number
}

const NOTE = { line: 17, gap: 5, pad: 4, characters: 39 } as const

/** How many characters of prose fit where one column of code would stand. */
const PROSE = 1.15

/** Something wrong with the program, with the room that it needs below code of a certain width. */
export interface Problem {
  readonly diagnostic: Diagnostic
  readonly height: number
}

export function placeProblem(diagnostic: Diagnostic, columns: number): Problem {
  const { message, at } = diagnostic
  const prefix = at ? roomFor('Line 100 ') : 0
  const lines = message.split('\n').map((line, index) => Math.ceil((roomFor(line) + (index === 0 ? prefix : 0)) / (columns * PROSE)))
  return { diagnostic, height: lines.reduce((sum, count) => sum + Math.max(1, count), 0) * NOTE.line + 10 }
}

export function placeNotes(run: PassRun | null, body: Body): readonly Note[] {
  if (!run || run.remarks.length === 0) return []
  const rowOf = firstRows(body)
  const groups = [...Map.groupBy(run.remarks, ({ tone, message }) => `${tone} ${message}`)]
  const notes = groups.map(([key, remarks]) => {
    const nodes = [...new Set(remarks.flatMap((remark) => remark.nodes))]
    const { tone, message } = remarks[0]!
    const rows = nodes.flatMap((node) => rowOf.get(node) ?? [])
    return { key, tone, message, count: remarks.length, nodes, row: rows.length > 0 ? Math.min(...rows) : null }
  })
  const rank = (row: number | null) => row ?? Infinity
  let free = 0
  return notes
    .sort((a, b) => (rank(a.row) === rank(b.row) ? 0 : rank(a.row) - rank(b.row)))
    .map((note) => {
      const lines = Math.ceil((roomFor(note.message) + (note.count > 1 ? 4 : 0)) / NOTE.characters)
      const height = lines * NOTE.line + NOTE.pad
      const y = Math.max(free, note.row === null ? 0 : note.row * LINE)
      free = y + height + NOTE.gap
      return { ...note, y, height }
    })
}

// --- Cards ---------------------------------------------------------------------------------------------------------

export interface CardShape {
  readonly id: string
  readonly width: number
  readonly height: number
  /** Width without the notes. */
  readonly codeWidth: number
  /** Height of the lines and the notes. */
  readonly bodyHeight: number
}

/** Where the first column starts, measured from the left of the card. */
export const originOf = (kind: Body['kind']): number => (kind === 'graph' ? CARD.arches : CARD.gutter)

export function cardShape(
  id: string, collapsed: boolean, columnWidth: number,
  { columns, kind, rows, notes, noteSpace, foot }: {
    readonly columns: number
    readonly kind: Body['kind']
    readonly rows: number
    readonly notes: readonly Note[]
    /** Whether some version of the stage has notes. The card keeps their space, so that it stays where it is. */
    readonly noteSpace: boolean
    /** Height of everything below the lines. */
    readonly foot: number
  },
): CardShape {
  if (collapsed) return { id, width: CARD.spine, height: CARD.spineHeight, codeWidth: 0, bodyHeight: 0 }
  const codeWidth = originOf(kind) + Math.ceil(columns * columnWidth) + CARD.margin
  const bodyHeight = Math.max(rows * LINE, ...notes.map(({ y, height }) => y + height))
  return {
    id, codeWidth, bodyHeight,
    width: codeWidth + (noteSpace ? CARD.notes : 0),
    height: CARD.head + 2 * CARD.pad + bodyHeight + foot,
  }
}

/** One row of cards in the order of the pipeline. A shift moves a card up or down to meet the others. */
export function placeCards(shapes: readonly Pick<CardShape, 'id' | 'width' | 'height'>[], shifts: ReadonlyMap<string, number>): ReadonlyMap<string, Box> {
  let x = 0
  return new Map(shapes.map(({ id, width, height }) => {
    const box = { x, y: shifts.get(id) ?? 0, width, height }
    x += width + CARD.gap
    return [id, box]
  }))
}

/** The middle of a row, measured from the top of its card. */
export const rowCenter = (row: number): number => CARD.head + CARD.pad + (row + 0.5) * LINE

/** Moves every card so that what belongs to a pinned place stands on the same line as the place itself. */
export function alignCards(
  pinned: { readonly card: string; readonly row: number },
  firstRows: ReadonlyMap<string, number>,
  shifts: ReadonlyMap<string, number>,
): ReadonlyMap<string, number> {
  const level = (shifts.get(pinned.card) ?? 0) + rowCenter(pinned.row)
  return new Map([
    ...shifts,
    ...[...firstRows].map(([card, row]): [string, number] => [card, level - rowCenter(row)]),
    [pinned.card, shifts.get(pinned.card) ?? 0],
  ])
}

// --- Edges ---------------------------------------------------------------------------------------------------------

function curve(from: Point, c1: Point, c2: Point, to: Point): CubicEdgeGeometry {
  const points = [from, c1, c2, to]
  const [xs, ys] = [points.map(({ x }) => x), points.map(({ y }) => y)]
  const [x, y] = [Math.min(...xs), Math.min(...ys)]
  return {
    from, c1, c2, to,
    bounds: { x, y, width: Math.max(1, Math.max(...xs) - x), height: Math.max(1, Math.max(...ys) - y) },
    d: `M ${from.x} ${from.y} C ${c1.x} ${c1.y}, ${c2.x} ${c2.y}, ${to.x} ${to.y}`,
  }
}

/** Leaves one side to the right and arrives at the other from the left. */
function across(from: Point, to: Point): CubicEdgeGeometry {
  const reach = Math.max(28, (to.x - from.x) * 0.45)
  return curve(from, { x: from.x + reach, y: from.y }, { x: to.x - reach, y: to.y }, to)
}

/** Arrows from every stage to those made from it: straight to a neighbor, and in an arch over anything between. */
export function pipelineEdges(
  stages: readonly { readonly id: string; readonly from: readonly string[] }[],
  boxes: ReadonlyMap<string, Box>,
  dimmed: boolean,
): readonly CanvasEdge[] {
  const order = stages.map(({ id }) => id)
  const state = dimmed ? 'dimmed' : 'normal'
  return stages.flatMap(({ id, from }) => from.map((source): CanvasEdge => {
    const [a, b] = [boxes.get(source)!, boxes.get(id)!]
    if (order.indexOf(id) === order.indexOf(source) + 1) {
      return { state, geometry: across({ x: a.x + a.width, y: a.y + CARD.head / 2 }, { x: b.x, y: b.y + CARD.head / 2 }) }
    }
    const top = Math.min(a.y, b.y, ...order.slice(order.indexOf(source) + 1, order.indexOf(id)).map((other) => boxes.get(other)!.y)) - 34
    const [start, end] = [{ x: a.x + a.width - 36, y: a.y }, { x: b.x + 36, y: b.y }]
    return { state, geometry: curve(start, { x: start.x + 60, y: top }, { x: end.x - 60, y: top }, end) }
  }))
}

/** A place where a thread can be tied. */
export interface Anchor {
  readonly row: number
  /** What stands there; `null` for a mention of the name that everything is about. */
  readonly node: NodeId | null
}

const THREAD_LIMIT = 60

/** Threads between places that belong together, from each card to the next one that has any. */
export function threadEdges(
  cards: readonly { readonly id: string; readonly anchors: readonly Anchor[] }[],
  boxes: ReadonlyMap<string, Box>,
  family: Family,
): readonly CanvasEdge[] {
  const belong = (a: Anchor, b: Anchor) => (a.node === null || b.node === null ? a.node === b.node : family(a.node).has(b.node))
  const tied = cards.filter(({ anchors }) => anchors.length > 0)
  return tied.slice(1).flatMap((right, index) => {
    const left = tied[index]!
    const [a, b] = [boxes.get(left.id)!, boxes.get(right.id)!]
    return left.anchors.flatMap((source) => right.anchors
      .filter((target) => belong(source, target))
      .map((target): CanvasEdge => {
        const from = { x: a.x + a.width, y: a.y + rowCenter(source.row) }
        const to = { x: b.x, y: b.y + rowCenter(target.row) }
        return { state: 'active', shape: 'thread', geometry: across(from, to) }
      }))
  }).slice(0, THREAD_LIMIT)
}
