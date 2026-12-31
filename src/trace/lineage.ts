import type { NodeId, Position, SymbolId, TextView, Token, Trace, View } from './model.ts'

/** Everything a node came from, everything it became, and the node itself, across the whole compilation. */
export type Family = (node: NodeId) => ReadonlySet<NodeId>

export function familyOf(trace: Trace): Family {
  const children = new Map<NodeId, NodeId[]>()
  for (const [child, parents] of Object.entries(trace.parents) as [NodeId, readonly NodeId[]][]) {
    for (const parent of parents) {
      const siblings = children.get(parent)
      if (siblings) siblings.push(child)
      else children.set(parent, [child])
    }
  }
  const cache = new Map<NodeId, ReadonlySet<NodeId>>()
  const reach = (start: NodeId, next: (node: NodeId) => readonly NodeId[], into: Set<NodeId>) => {
    const pending = [start]
    for (let node = pending.pop(); node !== undefined; node = pending.pop()) {
      for (const neighbor of next(node)) {
        if (into.has(neighbor)) continue
        into.add(neighbor)
        pending.push(neighbor)
      }
    }
  }
  return (node) => {
    const cached = cache.get(node)
    if (cached) return cached
    // Up and down are walked apart: a sibling made from the same parent is not family.
    const above = new Set([node])
    const below = new Set([node])
    reach(node, (item) => trace.parents[item] ?? [], above)
    reach(node, (item) => children.get(item) ?? [], below)
    const family = above.union(below)
    cache.set(node, family)
    return family
  }
}

export function nodesOf(view: View): ReadonlySet<NodeId> {
  return new Set(view.kind === 'text'
    ? view.regions.map((region) => region.node)
    : view.groups.flatMap((group) => group.nodes.map((item) => item.node)))
}

const before = (a: Position, b: Position): boolean => a.line < b.line || (a.line === b.line && a.column < b.column)

/** The innermost node around a position, or `null` between nodes. */
export function nodeAt(view: TextView, position: Position): NodeId | null {
  let found: NodeId | null = null
  for (const region of view.regions) {
    if (before(position, region.from)) break
    if (before(position, region.to)) found = region.node
  }
  return found
}

/** Nodes whose text lies inside the text of `node`, without `node` itself. */
export function nodesInside(view: View, node: NodeId): ReadonlySet<NodeId> {
  if (view.kind === 'graph') return new Set()
  const outer = view.regions.filter((region) => region.node === node)
  return new Set(view.regions
    .filter((region) => region.node !== node
      && outer.some(({ from, to }) => !before(region.from, from) && !before(to, region.to)))
    .map((region) => region.node))
}

export interface PlacedToken extends Token {
  readonly at: Position
}

/** Every occurrence of a symbol in a text. */
export function occurrences(view: TextView, symbol: SymbolId): readonly PlacedToken[] {
  return view.lines.flatMap((tokens, line) => {
    let column = 0
    return tokens.flatMap((token) => {
      const at = { line, column }
      column += token.text.length
      return token.symbol === symbol ? [{ ...token, at }] : []
    })
  })
}
