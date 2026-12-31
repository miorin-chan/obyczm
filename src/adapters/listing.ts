/**
 * Reads programs back from the text that another compiler printed.
 *
 * Such a text says nothing about where its pieces came from, but good compilers print a unique name for every
 * variable. Two occurrences of a name are the same variable, and two lines that say the same are the same node.
 */

import { highlight, type Lexicon } from '../kit/index.ts'
import {
  artifactId, nodeId, symbolId,
  type Artifact, type ArtifactId, type LanguageInfo, type NodeId, type PassInfo, type PassRun,
  type Region, type Remark, type SymbolId, type TextView, type Token, type Trace, type View,
} from '../trace/model.ts'

/** Finds the variable that a printed name stands for, or `null` if the name is not a variable's. */
export type Naming = (printed: string) => SymbolId | null

const widthOf = (tokens: readonly Token[]): number => tokens.reduce((sum, { text }) => sum + text.length, 0)
export const textOf = (tokens: readonly Token[]): string => tokens.map(({ text }) => text).join('')
const isBlank = (tokens: readonly Token[]): boolean => textOf(tokens).trim() === ''
const indentOf = (tokens: readonly Token[]): number => /^ */.exec(textOf(tokens))![0].length

/** A line's text with the canonical name of every variable, so that renumbering does not matter. */
const meaningOf = (tokens: readonly Token[]): string => tokens.map(({ text, symbol }) => symbol ?? text).join('').trim()

/** Colors a listing and finds its variables. The first occurrence of a variable counts as its definition. */
export function readLines(text: string, lexicon: Lexicon, naming: Naming): readonly (readonly Token[])[] {
  const defined = new Set<SymbolId>()
  return highlight(text, lexicon).map((tokens) => tokens.map((token): Token => {
    const symbol = token.role === 'name' || token.role === 'label' ? naming(token.text) : null
    if (!symbol) return token
    const first = !defined.has(symbol)
    defined.add(symbol)
    return { ...token, symbol, role: token.role === 'name' && first ? 'definition' : token.role }
  }))
}

/** Gives lines that say the same the same node, also in different listings. */
export function nodeNames(): (tokens: readonly Token[]) => NodeId {
  const seen = new Map<string, number>()
  return (tokens) => {
    const meaning = meaningOf(tokens)
    const nth = seen.get(meaning) ?? 0
    seen.set(meaning, nth + 1)
    return nodeId(nth === 0 ? meaning : `${meaning} (${nth + 1})`)
  }
}

/** Every line is a node, together with the lines below it that are indented further. */
export function readNodes(lines: readonly (readonly Token[])[]): TextView {
  const nameOf = nodeNames()
  const regions = lines.flatMap((tokens, line): readonly Region[] => {
    if (isBlank(tokens)) return []
    const indent = indentOf(tokens)
    let last = line
    for (let next = line + 1; next < lines.length; next++) {
      const below = lines[next]!
      if (isBlank(below)) continue
      if (indentOf(below) <= indent) break
      last = next
    }
    return [{
      node: nameOf(tokens),
      from: { line, column: indent },
      to: { line: last, column: textOf(lines[last]!).trimEnd().length },
    }]
  })
  return { kind: 'text', lines, regions }
}

/** Sets remarks to the right of the lines that have one, aligned with each other. */
export function withMargin(lines: readonly (readonly Token[])[], notes: ReadonlyMap<number, readonly Token[]>): readonly (readonly Token[])[] {
  const start = 3 + Math.min(52, Math.max(0, ...[...notes.keys()].map((line) => widthOf(lines[line]!))))
  return lines.map((tokens, line) => {
    const note = notes.get(line)
    if (!note) return tokens
    return [...tokens, { text: ' '.repeat(Math.max(3, start - widthOf(tokens))), role: 'plain' }, ...note]
  })
}

/** How a compiler prints its variables: a pattern for the unique names, and how to get the name in the source back. */
export interface UniqueNames {
  readonly pattern: RegExp
  readonly base: (printed: string) => string
}

/**
 * Follows variables through a sequence of listings. Some passes print a variable under a new number; then the first
 * new `x` is taken to be the first `x` that went away, as long as there are equally many of both.
 */
export class Variables {
  readonly #names: UniqueNames
  #current: ReadonlyMap<string, SymbolId> = new Map()

  constructor(names: UniqueNames) {
    this.#names = names
  }

  /** Moves on to the next listing. */
  next(text: string): Naming {
    const { pattern, base } = this.#names
    const before = this.#current
    const printed = [...new Set(text.match(new RegExp(pattern, `${pattern.flags.replace(/[gy]/g, '')}g`)) ?? [])]
    const isKept = (name: string) => before.has(name)
    const symbolsOf = (names: Iterable<string>) =>
      new Map([...Map.groupBy(names, base)].map(([name, items]) => [name, [...new Set(items.map((item) => before.get(item)!))]]))
    const gone = symbolsOf([...before.keys()].filter((name) => !printed.includes(name)))
    const all = symbolsOf(before.keys())
    const taken = new Set(printed.filter(isKept).map((name) => before.get(name)!))
    const followed = [...Map.groupBy(printed.filter((name) => !isKept(name)), base)].flatMap(([name, fresh]) => {
      // If nothing of that name went away, these are copies of what is still there.
      const partners = gone.get(name) ?? all.get(name)
      const paired = partners?.length === fresh.length ? partners : null
      return fresh.map((item, index) => [item, paired ? paired[index]! : this.#unused(item, taken)] as const)
    })
    this.#current = new Map([...printed.filter(isKept).map((name) => [name, before.get(name)!] as const), ...followed])
    const current = this.#current
    return (name) => current.get(name) ?? null
  }

  /** Variables of the current listing. */
  get symbols(): Iterable<SymbolId> {
    return new Set(this.#current.values())
  }

  #unused(name: string, taken: Set<SymbolId>): SymbolId {
    let symbol = symbolId(name)
    for (let nth = 2; taken.has(symbol); nth++) symbol = symbolId(`${name} (${nth})`)
    taken.add(symbol)
    return symbol
  }
}

/** Links a name in the source text if only one variable of the program is called that. */
export function linkSource(
  lines: readonly (readonly Token[])[], variables: Iterable<SymbolId>, base: (printed: string) => string,
): readonly (readonly Token[])[] {
  const byBase = Map.groupBy(new Set(variables), base)
  return lines.map((tokens) => tokens.map((token) => {
    const candidates = token.role === 'name' ? byBase.get(token.text) : undefined
    return candidates?.length === 1 ? { ...token, symbol: candidates[0]! } : token
  }))
}

/** Collects the steps of a compilation in the order in which they were printed. */
export class Listing {
  readonly #compiler: string
  readonly #artifacts: Artifact[] = []
  readonly #runs: PassRun[] = []

  constructor(compiler: string, source: readonly (readonly Token[])[]) {
    this.#compiler = compiler
    this.add({ id: 'source', title: 'Source' }, { kind: 'text', lines: source, regions: [] }, source.length)
  }

  add(language: LanguageInfo, view: View, size: number, facts: Artifact['facts'] = {}): ArtifactId {
    const id = artifactId(`${language.id}@${this.#artifacts.length}`)
    this.#artifacts.push({ id, language, view, size, facts })
    return id
  }

  /** The source text, which comes first. */
  get source(): ArtifactId {
    return this.#artifacts[0]!.id
  }

  run(pass: PassInfo, inputs: readonly ArtifactId[], result: PassRun['result'], remarks: readonly Remark[] = []): void {
    const occurrence = this.#runs.filter((run) => run.pass.id === pass.id).length + 1
    this.#runs.push({ pass, occurrence, inputs, result, remarks, millis: 0 })
  }

  get trace(): Trace {
    return { compiler: this.#compiler, artifacts: this.#artifacts, runs: this.#runs, parents: {}, provenance: 'by-name' }
  }
}
