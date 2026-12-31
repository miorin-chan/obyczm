/** A tokenizer and a token cursor: enough to write a recursive-descent parser that also colors its source. */

import type { Position, SymbolId, Token, TokenRole } from '../trace/model.ts'
import type { PassContext } from './compiler.ts'

export interface Lexeme extends Token {
  /** Where the lexeme starts in the text. */
  readonly offset: number
  readonly from: Position
  readonly to: Position
}

export interface Lexicon {
  /** Tried in order at every position. Whitespace and anything unmatched need no rule. */
  readonly rules: readonly (readonly [pattern: RegExp, role: TokenRole])[]
  /** Words that a `name` rule matches but that mean something else. */
  readonly words: Readonly<Record<string, TokenRole>>
}

/** Variables that are known before the text is split, by the offset where they start. */
export type Names = ReadonlyMap<number, { readonly length: number; readonly symbol: SymbolId; readonly role?: TokenRole }>

/**
 * Splits text into lexemes. A character that no rule knows becomes a `plain` lexeme for the parser to reject. A known
 * name goes before the rules, which only say how it looks if nothing else does.
 */
export function tokenize(text: string, lexicon: Lexicon, names: Names = new Map()): readonly Lexeme[] {
  const rules = lexicon.rules.map(([pattern, role]) => [new RegExp(pattern, `${pattern.flags.replace(/[gy]/g, '')}y`), role] as const)
  const lexemes: Lexeme[] = []
  let offset = 0
  let line = 0
  let lineStart = 0
  while (offset < text.length) {
    const character = text[offset]!
    if (character === '\n') { offset++; line++; lineStart = offset; continue }
    if (/\s/.test(character)) { offset++; continue }
    const name = names.get(offset)
    const match = rules.flatMap(([pattern, role]) => {
      pattern.lastIndex = offset
      const found = pattern.exec(text)?.[0]
      return found && (!name || found.length === name.length) ? [{ text: found, role }] : []
    })[0] ?? { text: text.slice(offset, offset + (name?.length ?? 1)), role: name ? 'name' as const : 'plain' as const }
    const role = name?.role ?? (match.role === 'name' && Object.hasOwn(lexicon.words, match.text) ? lexicon.words[match.text]! : match.role)
    const from = { line, column: offset - lineStart }
    // A lexeme can span lines, as some comments do.
    const last = match.text.lastIndexOf('\n')
    if (last >= 0) { line += match.text.split('\n').length - 1; lineStart = offset + last + 1 }
    const to = { line, column: offset + match.text.length - lineStart }
    lexemes.push({ text: match.text, role, offset, from, to, ...(name && { symbol: name.symbol }) })
    offset += match.text.length
  }
  return lexemes
}

/** The lines of a text with its lexemes colored and everything between them left alone. */
export function highlight(text: string, lexicon: Lexicon, names?: Names): readonly (readonly Token[])[] {
  const lines: Token[][] = [[]]
  const add = (piece: string, look: Omit<Token, 'text'>) => piece.split('\n').forEach((part, index) => {
    if (index > 0) lines.push([])
    if (part !== '') lines.at(-1)!.push({ text: part, ...look })
  })
  let done = 0
  for (const { text: found, role, symbol, offset } of tokenize(text, lexicon, names)) {
    add(text.slice(done, offset), { role: 'plain' })
    add(found, symbol === undefined ? { role } : { role, symbol })
    done = offset + found.length
  }
  add(text.slice(done), { role: 'plain' })
  return lines
}

export class Cursor {
  readonly #lexemes: readonly Lexeme[]
  readonly #context: PassContext
  readonly #end: Lexeme
  #index = 0

  constructor(text: string, lexicon: Lexicon, context: PassContext) {
    this.#lexemes = tokenize(text, lexicon).filter((lexeme) => lexeme.role !== 'comment')
    this.#context = context
    const lines = text.split('\n')
    const end = { line: lines.length - 1, column: lines.at(-1)!.length }
    this.#end = { text: '', role: 'plain', offset: text.length, from: end, to: end }
  }

  peek(ahead = 0): Lexeme {
    return this.#lexemes[this.#index + ahead] ?? this.#end
  }

  /** Where the last lexeme taken ended. */
  get behind(): Position {
    return this.#lexemes[this.#index - 1]?.to ?? { line: 0, column: 0 }
  }

  get done(): boolean {
    return this.#index >= this.#lexemes.length
  }

  next(): Lexeme {
    const lexeme = this.peek()
    this.#index++
    return lexeme
  }

  is(...texts: readonly string[]): boolean {
    return !this.done && texts.includes(this.peek().text)
  }

  accept(...texts: readonly string[]): Lexeme | null {
    return this.is(...texts) ? this.next() : null
  }

  expect(text: string): Lexeme {
    return this.accept(text) ?? this.reject(`Expected "${text}"`)
  }

  expectRole(role: TokenRole, what: string): Lexeme {
    return !this.done && this.peek().role === role ? this.next() : this.reject(`Expected ${what}`)
  }

  reject(expectation: string): never {
    const found = this.peek()
    return this.#context.fail({
      message: this.done ? `${expectation}, but the program ends here.` : `${expectation}, but found "${found.text}".`,
      where: found,
    })
  }

  /** Items between separators, up to but excluding `close`. A trailing separator is allowed. */
  list<Item>(separator: string, close: string, item: () => Item): readonly Item[] {
    const items: Item[] = []
    while (!this.is(close)) {
      items.push(item())
      if (!this.accept(separator)) break
    }
    return items
  }
}
