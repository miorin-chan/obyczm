/** What belongs to the thing that the pointer is on. */

import type { Family, NodeId, SymbolId } from '../../trace/index.ts'
import { marksOf, symbolSpans, type Body, type Mark, type Span } from './body.ts'
import type { Anchor } from './layout.ts'

/** What the user points at: places in one card, and the name that stands there. */
export interface Focus {
  readonly card: string
  readonly nodes: readonly NodeId[]
  readonly symbol: SymbolId | null
  /** Everything written inside of those places. */
  readonly inside: ReadonlySet<NodeId>
}

export interface Related {
  /** What the places came from and what they became. */
  readonly strong: ReadonlySet<NodeId>
  /** The same for everything inside of them. */
  readonly soft: ReadonlySet<NodeId>
  readonly symbol: SymbolId | null
}

export const NOTHING: Related = { strong: new Set(), soft: new Set(), symbol: null }

export function relate({ nodes, inside, symbol }: Focus, family: Family): Related {
  const strong = new Set(nodes.flatMap((node) => [...family(node)]))
  const soft = new Set([...inside].flatMap((node) => [...family(node)]))
  return { strong, soft: soft.difference(strong), symbol }
}

/** What lights up in one card. */
export interface Lights {
  readonly strong: readonly Mark[]
  readonly soft: readonly Mark[]
  readonly symbol: readonly Span[]
}

export const NO_LIGHTS: Lights = { strong: [], soft: [], symbol: [] }

export const lightsIn = (body: Body, { strong, soft, symbol }: Related): Lights =>
  ({ strong: marksOf(body, strong), soft: marksOf(body, soft), symbol: symbolSpans(body, symbol) })

/** The row that a card lines up with others. Where a text has no nodes, the first mention of the name has to do. */
export const levelOf = ({ strong, soft, symbol }: Lights): number | null =>
  ((strong[0] ?? soft[0])?.spans[0] ?? symbol[0])?.row ?? null

/** Where threads are tied: at the places that belong together, or if only a name is known, at its first mention. */
export const anchorsOf = ({ strong, symbol }: Lights, { nodes }: Focus): readonly Anchor[] =>
  (nodes.length > 0 ? strong.map(({ node, spans }) => ({ node, row: spans[0]!.row }))
    : symbol.slice(0, 1).map(({ row }) => ({ node: null, row })))

export const sameFocus = (a: Focus, b: Focus): boolean =>
  a.card === b.card && a.symbol === b.symbol
    && a.nodes.length === b.nodes.length && a.nodes.every((node, index) => node === b.nodes[index])
