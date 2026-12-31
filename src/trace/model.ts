/**
 * What one compilation did, as plain serializable data.
 *
 * A trace is a graph: artifacts are the programs a compiler had in hand, and pass runs lead from one to the next.
 * Everything the interface shows is read from here, so a compiler written in another language only has to emit this.
 */

declare const nodeBrand: unique symbol
declare const symbolBrand: unique symbol
declare const artifactBrand: unique symbol

/**
 * One piece of program syntax. Identity carries the history: an id that appears on both sides of a pass was left
 * alone, an id that appears only afterwards was created, and its entry in {@link Trace.parents} says from what.
 */
export type NodeId = string & { readonly [nodeBrand]: true }

/** One bound name. Every occurrence of a variable shares it, in every artifact that still has the variable. */
export type SymbolId = string & { readonly [symbolBrand]: true }

export type ArtifactId = string & { readonly [artifactBrand]: true }

export const nodeId = (text: string): NodeId => text as NodeId
export const symbolId = (text: string): SymbolId => text as SymbolId
export const artifactId = (text: string): ArtifactId => text as ArtifactId

// --- Views ---------------------------------------------------------------------------------------------------------

export type TokenRole =
  | 'keyword' | 'definition' | 'name' | 'label' | 'type' | 'constant'
  | 'operator' | 'instruction' | 'register' | 'punctuation' | 'comment' | 'plain'

export interface Token {
  readonly text: string
  readonly role: TokenRole
  readonly symbol?: SymbolId
}

export interface Position {
  readonly line: number
  readonly column: number
}

/** The text of one node, from `from` up to but excluding `to`. Regions of one view nest and never cross. */
export interface Region {
  readonly node: NodeId
  readonly from: Position
  readonly to: Position
}

export interface TextView {
  readonly kind: 'text'
  readonly lines: readonly (readonly Token[])[]
  /** Outer regions come before the regions inside them. */
  readonly regions: readonly Region[]
}

export interface GraphNode {
  readonly node: NodeId
  readonly symbol?: SymbolId
  readonly label: string
  /** What the analysis gave this node; absent while it has not decided. */
  readonly mark?: GraphMark
}

export type GraphMark =
  | { readonly kind: 'color'; readonly index: number; readonly name: string }
  | { readonly kind: 'spill'; readonly name: string }

export interface GraphView {
  readonly kind: 'graph'
  readonly groups: readonly {
    readonly title: string
    readonly nodes: readonly GraphNode[]
    readonly edges: readonly (readonly [NodeId, NodeId])[]
  }[]
}

export type View = TextView | GraphView

/** Something an analysis knows about a node or a symbol, such as its type or its register. */
export interface Fact {
  readonly label: string
  readonly value: string
}

// --- Artifacts and pass runs ---------------------------------------------------------------------------------------

export interface LanguageInfo {
  readonly id: string
  readonly title: string
}

export interface Artifact {
  readonly id: ArtifactId
  readonly language: LanguageInfo
  readonly view: View
  /** How much program is left, in whatever unit the language counts. Optimizers try to lower it. */
  readonly size: number
  readonly facts: Readonly<Record<NodeId | SymbolId, readonly Fact[]>>
}

export type PassRole = 'parse' | 'elaborate' | 'lower' | 'optimize' | 'analyze' | 'emit'

export interface PassInfo {
  readonly id: string
  readonly title: string
  readonly role: PassRole
  readonly summary: string
}

/** Why a pass did something, or why it could not. */
export interface Remark {
  readonly rule: string
  readonly tone: 'applied' | 'missed' | 'note'
  readonly message: string
  /** Nodes the remark is about, in the pass's input or output. */
  readonly nodes: readonly NodeId[]
}

export interface Diagnostic {
  readonly message: string
  /** Where in the source text, when the pass knows. */
  readonly at?: { readonly from: Position; readonly to: Position }
}

export type PassResult =
  | { readonly kind: 'done'; readonly output: ArtifactId }
  /** The pass ran, but its output is its input. */
  | { readonly kind: 'unchanged'; readonly output: ArtifactId }
  /** The program is fine, but nothing of it is left to look at, as in a file that only declares types. */
  | { readonly kind: 'accepted' }
  | { readonly kind: 'failed'; readonly diagnostics: readonly Diagnostic[] }

export interface PassRun {
  readonly pass: PassInfo
  /** Which run of this pass this is, counted from 1. */
  readonly occurrence: number
  readonly inputs: readonly ArtifactId[]
  readonly result: PassResult
  readonly remarks: readonly Remark[]
  readonly millis: number
}

export interface Trace {
  readonly compiler: string
  readonly artifacts: readonly Artifact[]
  readonly runs: readonly PassRun[]
  /** For every node that a pass created from others: those others. */
  readonly parents: Readonly<Record<NodeId, readonly NodeId[]>>
  /**
   * `recorded` parents come from the passes themselves. `by-name` traces were read back from printed output, where
   * two nodes are related because they print the same name.
   */
  readonly provenance: 'recorded' | 'by-name'
}

// --- Evaluation ----------------------------------------------------------------------------------------------------

export type EvalResult =
  | { readonly kind: 'value'; readonly text: string }
  | { readonly kind: 'error'; readonly text: string }
  /** The program was stopped at an operation that it cannot have here. */
  | { readonly kind: 'refused'; readonly text: string }
  /** The run took too much, so nobody knows how it would have ended. */
  | { readonly kind: 'exhausted'; readonly resource: 'steps' | 'memory' }

export interface Evaluation {
  readonly result: EvalResult
  /** Everything that the program printed. */
  readonly printed: string
  /** How many steps the run took, and how many cells of memory it allocated. */
  readonly steps: number
  readonly cells: number
}

/** Whether a run was stopped on the way to where the other one got. */
const isStartOf = (a: Evaluation, b: Evaluation): boolean => a.result.kind === 'exhausted' && b.printed.startsWith(a.printed)

/** Whether two runs are indistinguishable from outside, as far as they got. */
export function agrees(a: Evaluation, b: Evaluation): boolean {
  if (a.result.kind === 'exhausted' || b.result.kind === 'exhausted') return isStartOf(a, b) || isStartOf(b, a)
  return a.result.kind === b.result.kind && a.result.text === b.result.text && a.printed === b.printed
}
