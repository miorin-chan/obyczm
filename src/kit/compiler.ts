/**
 * How to write a compiler that can be watched.
 *
 * A compiler is ordinary code: it calls passes on values and does what it likes in between. The only difference is
 * that passes run through a {@link Recorder}, which notices what went in and what came out. The pipeline needs no
 * separate description, so loops, options, and early exits show up exactly as they ran.
 */

import {
  artifactId, nodeId, symbolId,
  type Artifact, type ArtifactId, type Diagnostic, type Evaluation, type Fact, type LanguageInfo, type NodeId,
  type PassInfo, type PassRun, type Position, type Region, type Remark, type SymbolId, type TextView, type Token,
  type Trace, type View,
} from '../trace/model.ts'

// --- Languages and passes ------------------------------------------------------------------------------------------

export interface Shown {
  readonly view: View
  readonly facts?: ReadonlyMap<NodeId | SymbolId, readonly Fact[]>
}

/** One intermediate representation: how to look at its programs, measure them, and run them. */
export interface Language<Program extends object> extends LanguageInfo {
  readonly show: (program: Program) => Shown
  readonly size: (program: Program) => number
  /** Runs a program on the text in the input box. Leave it out for artifacts that are not programs. */
  readonly run?: (program: Program, input: string, fuel: number) => Evaluation
}

export interface PassContext {
  /** Names a node that this pass creates out of `parents`. */
  readonly fresh: (...parents: readonly NodeId[]) => NodeId
  /** A name nothing else in this compilation has: `x`, then `x.1`, `x.2`, and so on. */
  readonly name: (base: string) => SymbolId
  /** Says where a node stands in the source text; only a parser knows. */
  readonly locate: (node: NodeId, from: Position, to: Position) => void
  /** Says which symbol the first name written inside a node stands for; only a resolver knows. */
  readonly refer: (node: NodeId, symbol: SymbolId) => void
  /** Reports a rewrite that happened. */
  readonly applied: (rule: string, message: string, ...nodes: readonly NodeId[]) => void
  /** Reports a rewrite that could not happen, and why. */
  readonly missed: (rule: string, message: string, ...nodes: readonly NodeId[]) => void
  readonly note: (rule: string, message: string, ...nodes: readonly NodeId[]) => void
  /** Rejects the program. The trace keeps everything up to here. */
  readonly fail: (...problems: readonly Problem[]) => never
}

/** What is wrong with a program, at a node or at a place in the text. */
export interface Problem {
  readonly message: string
  readonly where: NodeId | { readonly from: Position; readonly to: Position }
}

export interface Pass<Inputs extends readonly object[], Output extends object> extends PassInfo {
  readonly output: Language<Output>
  readonly run: (context: PassContext, ...inputs: Inputs) => Output
}

/** Declares a pass; it exists so that the input and output types are inferred from `run` and `output`. */
export const pass = <const Inputs extends readonly object[], Output extends object>(
  definition: Pass<Inputs, Output>,
): Pass<Inputs, Output> => definition

export interface SourceText {
  readonly text: string
}

export interface Recorder {
  /** Runs a pass. If its output is no different from one of its inputs, the answer is that very input. */
  readonly run: <Inputs extends readonly object[], Output extends object>(
    pass: Pass<Inputs, Output>,
    ...inputs: Inputs
  ) => Output
}

// --- Controls ------------------------------------------------------------------------------------------------------

/** Something the user can turn. The compiler receives its value; the interface decides how to draw it. */
export type Control<Value> = {
  readonly title: string
  readonly initial: Value
  readonly accept: (value: unknown) => value is Value
} & ControlShape

export type ControlShape =
  | {
      readonly kind: 'plan'
      readonly passes: readonly PassInfo[]
      /** With a `free` order, a plan may also repeat passes. With a `fixed` one, it only says which of them run. */
      readonly order: 'free' | 'fixed'
      readonly presets: readonly { readonly title: string; readonly plan: readonly string[] }[]
    }
  | { readonly kind: 'range'; readonly min: number; readonly max: number }
  | { readonly kind: 'choice'; readonly options: readonly { readonly id: string; readonly title: string }[] }

/** A compiler's controls. Each value has its own type, which this position cannot know. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Controls = Readonly<Record<string, Control<any>>>

export type Settings<C extends Controls> = { readonly [Key in keyof C]: C[Key]['initial'] }

export function plan<const Passes extends Readonly<Record<string, PassInfo>>>(
  title: string,
  passes: Passes,
  presets: readonly { readonly title: string; readonly plan: readonly (keyof Passes & string)[] }[],
  order: 'free' | 'fixed' = 'free',
): Control<readonly (keyof Passes & string)[]> {
  const ids = Object.keys(passes)
  return {
    kind: 'plan', title, order, passes: Object.entries(passes).map(([id, info]) => ({ ...info, id })), presets,
    initial: presets[0]?.plan ?? [],
    accept: (value): value is readonly (keyof Passes & string)[] => Array.isArray(value)
      && value.every((id, index) => typeof id === 'string' && ids.includes(id)
        && (order === 'free' || index === 0 || ids.indexOf(value[index - 1] as string) < ids.indexOf(id))),
  }
}

export const range = (title: string, min: number, max: number, initial: number): Control<number> => ({
  kind: 'range', title, min, max, initial,
  accept: (value): value is number => Number.isInteger(value) && (value as number) >= min && (value as number) <= max,
})

export function choice<const Options extends Readonly<Record<string, string>>>(
  title: string, options: Options, initial: keyof Options & string,
): Control<keyof Options & string> {
  return {
    kind: 'choice', title, initial, options: Object.entries(options).map(([id, name]) => ({ id, title: name })),
    accept: (value): value is keyof Options & string => typeof value === 'string' && Object.hasOwn(options, value),
  }
}

/** Keeps the settings a compiler accepts and falls back to the initial value for the rest. */
export function acceptSettings<C extends Controls>(controls: C, candidate: Readonly<Record<string, unknown>>): Settings<C> {
  return Object.fromEntries(Object.entries(controls).map(([key, control]) => [
    key, control.accept(candidate[key]) ? candidate[key] : control.initial,
  ])) as Settings<C>
}

export interface Example {
  readonly title: string
  readonly source: string
  readonly input?: string
}

/** Everything about a compiler except how it compiles. */
export interface CompilerInfo<C extends Controls = Controls> {
  readonly id: string
  readonly title: string
  readonly summary: string
  readonly controls: C
  readonly examples: readonly [Example, ...Example[]]
  /** What the program reads, when it reads anything. */
  readonly input?: { readonly title: string; readonly hint: string }
  /** Colors source text that may not parse, so that the editor never waits for a valid program. */
  readonly highlight: (text: string) => readonly (readonly Token[])[]
}

export interface Compiler<C extends Controls = Controls> extends CompilerInfo<C> {
  readonly compile: (recorder: Recorder, source: SourceText, settings: Settings<C>) => void
}

export const defineCompiler = <C extends Controls>(compiler: Compiler<C>): Compiler<C> => compiler

/** Forgets which controls a compiler has, so that different ones fit in a list. Settings are checked on the way in. */
export const anyCompiler = <C extends Controls>(compiler: Compiler<C>): Compiler => ({
  ...compiler,
  compile: (recorder, source, settings) => compiler.compile(recorder, source, acceptSettings(compiler.controls, settings)),
})

/** Applies `step` up to `times` times, and stops early once it changes nothing. */
export function repeat<Program extends object>(times: number, start: Program, step: (program: Program) => Program): Program {
  let current = start
  for (let round = 0; round < times; round++) {
    const next = step(current)
    if (next === current) break
    current = next
  }
  return current
}

// --- Recording -----------------------------------------------------------------------------------------------------

export interface Recording {
  readonly trace: Trace
  /** Runs every artifact that is a program. Artifacts of languages without `run` are left out. */
  readonly evaluate: (input: string, fuel?: number) => ReadonlyMap<ArtifactId, Evaluation>
}

/** Unwinds a compiler after a pass rejected its input. {@link record} is the only place that catches it. */
class Rejected extends Error {
  readonly diagnostics: readonly Diagnostic[]
  constructor(diagnostics: readonly Diagnostic[]) {
    super(diagnostics.map((item) => item.message).join('\n'))
    this.diagnostics = diagnostics
  }
}

export const SOURCE: LanguageInfo = { id: 'source', title: 'Source' }

const DEFAULT_FUEL = 200_000

/** The text of a view, with a mark for what each name stands for. */
const meaning = (view: TextView): string =>
  view.lines.map((tokens) => tokens.map((item) => `${item.text}\t${item.symbol ?? ''}`).join('\t')).join('\n')

/** Whether two views show the same nodes in the same way. */
function sameView(a: View, b: View): boolean {
  if (a.kind === 'graph' || b.kind === 'graph') return JSON.stringify(a) === JSON.stringify(b)
  return a.regions.length === b.regions.length
    && a.regions.every((region, index) => region.node === b.regions[index]!.node)
    && meaning(a) === meaning(b)
}

/** Compiles `source` and writes down every step. A program the compiler rejects still yields the steps before that. */
export function record<C extends Controls>(compiler: Compiler<C>, source: string, settings: Settings<C>): Recording {
  const artifacts: Artifact[] = []
  const runs: PassRun[] = []
  const parents: Record<NodeId, readonly NodeId[]> = {}
  const located = new Map<NodeId, Region>()
  const referred = new Map<NodeId, SymbolId>()
  const known = new Map<object, ArtifactId>()
  const evaluators: { readonly id: ArtifactId; readonly run: (input: string, fuel: number) => Evaluation }[] = []
  const nameCounts = new Map<string, number>()
  let nodeCount = 0

  const add = <Program extends object>(language: Language<Program>, program: Program, shown: Shown): ArtifactId => {
    const id = artifactId(`${language.id}@${artifacts.length}`)
    artifacts.push({
      id,
      language: { id: language.id, title: language.title },
      view: shown.view,
      size: language.size(program),
      facts: Object.fromEntries(shown.facts ?? []) as Artifact['facts'],
    })
    known.set(program, id)
    const { run } = language
    if (run) evaluators.push({ id, run: (input, fuel) => run(program, input, fuel) })
    return id
  }

  const text: SourceText = { text: source }
  add(
    { ...SOURCE, show: () => { throw new Error('unreachable') }, size: ({ text: value }) => value.split('\n').length },
    text,
    { view: { kind: 'text', lines: compiler.highlight(source), regions: [] } },
  )

  const recorder: Recorder = {
    run: (current, ...inputs) => {
      const { id, title, role, summary, output: language } = current
      const inputIds = inputs.map((input) => {
        const found = known.get(input)
        if (!found) throw new Error(`Pass "${id}" was given a value that no recorded pass produced.`)
        return found
      })
      const remarks: Remark[] = []
      const remark = (tone: Remark['tone']) => (rule: string, message: string, ...nodes: readonly NodeId[]) => {
        remarks.push({ rule, tone, message, nodes })
      }
      const context: PassContext = {
        fresh: (...from) => {
          const created = nodeId(`n${++nodeCount}`)
          if (from.length > 0) parents[created] = [...new Set(from)]
          return created
        },
        name: (base) => {
          const stem = base.replace(/\.\d+$/, '')
          const count = nameCounts.get(stem) ?? 0
          nameCounts.set(stem, count + 1)
          return symbolId(count === 0 ? stem : `${stem}.${count}`)
        },
        locate: (node, from, to) => { located.set(node, { node, from, to }) },
        refer: (node, symbol) => { referred.set(node, symbol) },
        applied: remark('applied'),
        missed: remark('missed'),
        note: remark('note'),
        fail: (...problems) => {
          throw new Rejected(problems.map(({ message, where }) => {
            const place = typeof where === 'string' ? located.get(where) : where
            return place ? { message, at: { from: place.from, to: place.to } } : { message }
          }))
        },
      }
      const started = performance.now()
      const finish = (result: PassRun['result']) => {
        runs.push({
          pass: { id, title, role, summary },
          occurrence: runs.filter((earlier) => earlier.pass.id === id).length + 1,
          inputs: inputIds, result, remarks, millis: performance.now() - started,
        })
      }
      let value
      try {
        value = current.run(context, ...inputs)
      } catch (error) {
        if (error instanceof Rejected) finish({ kind: 'failed', diagnostics: error.diagnostics })
        throw error
      }
      const shown = language.show(value)
      const same = inputIds.findIndex((input) => {
        const artifact = artifacts.find((item) => item.id === input)!
        return artifact.language.id === language.id && sameView(artifact.view, shown.view)
      })
      if (same >= 0) {
        finish({ kind: 'unchanged', output: inputIds[same]! })
        // The input has the output's language, and with that its type.
        return inputs[same] as object as typeof value
      }
      finish({ kind: 'done', output: add(language, value, shown) })
      return value
    },
  }

  try {
    compiler.compile(recorder, text, settings)
  } catch (error) {
    if (!(error instanceof Rejected)) throw error
  }

  const first = artifacts[0]!
  artifacts[0] = { ...first, view: annotate(first.view as TextView, located, referred) }

  return {
    trace: { compiler: compiler.id, artifacts, runs, parents, provenance: 'recorded' },
    evaluate: (input, fuel = DEFAULT_FUEL) =>
      new Map(evaluators.map(({ id, run }) => [id, run(input, fuel)])),
  }
}

/** Adds to the source text what the parser and the resolver found out about it. */
function annotate(
  view: TextView,
  located: ReadonlyMap<NodeId, Region>,
  referred: ReadonlyMap<NodeId, SymbolId>,
): TextView {
  const symbols = new Map<string, SymbolId>()
  for (const [node, symbol] of referred) {
    const region = located.get(node)
    const at = region && firstName(view, region.from)
    if (at) symbols.set(`${at.line}:${at.column}`, symbol)
  }
  return {
    kind: 'text',
    lines: view.lines.map((tokens, line) => {
      let column = 0
      return tokens.map((token) => {
        const symbol = symbols.get(`${line}:${column}`)
        column += token.text.length
        return symbol ? { ...token, symbol } : token
      })
    }),
    regions: [...located.values()].sort((a, b) =>
      a.from.line - b.from.line || a.from.column - b.from.column || b.to.line - a.to.line || b.to.column - a.to.column),
  }
}

const isName = (token: Token): boolean => token.role === 'name' || token.role === 'definition'

function firstName(view: TextView, from: Position): Position | null {
  for (let line = from.line; line < view.lines.length; line++) {
    let column = 0
    for (const token of view.lines[line]!) {
      if (isName(token) && (line > from.line || column >= from.column)) return { line, column }
      column += token.text.length
    }
  }
  return null
}
