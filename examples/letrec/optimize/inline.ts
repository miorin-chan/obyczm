import { nonEmpty, type PassContext, type SymbolId } from '@miorin/obyczm'
import {
  callOf, mapEnd, mapInstr, mapTargets, nodesOf, opOf, use, type Block, type Definition, type End, type Fn, type Instr,
  type Ssa,
} from '../ssa.ts'

/** Functions up to this size are copied into every caller. A function with a single caller always is. */
const SMALL = 12

const sizeOf = (fn: Fn): number => fn.blocks.reduce((sum, block) => sum + block.body.length + 1, 0)

/** Puts the body of a called function in place of the call, unless the function can call itself. */
export function inlineCalls(context: PassContext, program: Ssa): Ssa {
  const byName = new Map(program.functions.map((fn) => [fn.name, fn]))
  const uses = Map.groupBy(program.functions.flatMap(namesIn), (name) => name)

  const isRecursive = (fn: Fn): boolean => {
    const seen = new Set<SymbolId>()
    const reaches = (name: SymbolId): boolean => calleesOf(byName.get(name)!).some((callee) => {
      if (callee === fn.name) return true
      if (seen.has(callee)) return false
      seen.add(callee)
      return reaches(callee)
    })
    return reaches(fn.name)
  }
  const refusal = new Map(program.functions.map((fn) => [fn.name,
    isRecursive(fn) ? `\`${fn.name}\` can call itself, so there is no end to copying it.`
    : (uses.get(fn.name)?.length ?? 0) > 1 && sizeOf(fn) > SMALL
      ? `\`${fn.name}\` has ${sizeOf(fn)} instructions and several uses; up to ${SMALL} would be copied.`
      : null]))

  const functions = program.functions.map((fn): Fn => {
    const wants = calleesOf(fn).some((callee) => refusal.get(callee) === null)
    for (const node of fn.blocks.flatMap(nodesOf)) {
      const call = callOf(node)
      const reason = call?.kind === 'apply'
        ? 'Only a call by name says which body to copy, and this one goes through a closure.'
        : call && refusal.get(call.callee)
      if (reason) context.missed('inline', reason, node.id)
    }
    return wants ? inlineInto(fn) : fn
  })

  function inlineInto(fn: Fn): Fn {
    const blocks = fn.blocks.flatMap((block): Block[] => {
      const finished: Block[] = []
      let open: Omit<Block, 'body' | 'end'> & { readonly body: Instr[] } = { ...block, body: [] }
      const finish = (end: End) => { finished.push({ ...open, end }) }
      for (const instr of block.body) {
        const callee = calleeOf(instr)
        if (!callee || refusal.get(callee) !== null) { open.body.push(instr); continue }
        const call = instr as Definition
        const rest = context.name('after')
        const copy = copyOf(byName.get(callee)!, call, rest)
        finish({ id: context.fresh(call.id), kind: 'jump', to: { label: copy[0]!.label, args: call.op.args } })
        finished.push(...copy)
        open = { id: context.fresh(block.id), label: rest, params: [{ id: context.fresh(call.id), name: call.name }], body: [] }
      }
      const callee = calleeOf(block.end)
      if (!callee || refusal.get(callee) !== null) finish(block.end)
      else {
        const { end } = block as Block & { readonly end: { readonly kind: 'tail' } }
        const copy = copyOf(byName.get(callee)!, end, null)
        finish({ id: context.fresh(end.id), kind: 'jump', to: { label: copy[0]!.label, args: end.call.args } })
        finished.push(...copy)
      }
      return finished
    })
    return { ...fn, blocks: nonEmpty(blocks) }
  }

  /** The blocks of a function under new names. Returned values go to `rest`, or are returned if there is none. */
  function copyOf(fn: Fn, call: Definition | End, rest: SymbolId | null): readonly Block[] {
    context.applied('inline', `The body of \`${fn.name}\` takes the place of this call.`, call.id, fn.id)
    const defined = fn.blocks.flatMap((block) => [
      ...block.params.map((param) => param.name),
      ...block.body.flatMap((instr) => (instr.kind === 'let' ? [instr.name] : [])),
    ])
    const names = new Map([...fn.params.map((param) => param.name), ...defined].map((name) => [name, context.name(name)]))
    const labels = new Map(fn.blocks.map((block) => [block.label, context.name(block.label)]))
    const fresh = (node: { readonly id: Block['id'] }) => context.fresh(node.id, call.id)
    const rename = <Operand extends Parameters<Parameters<typeof mapInstr>[1]>[0]>(operand: Operand) =>
      (operand.kind === 'var' ? use(names.get(operand.name)!) : operand)
    return fn.blocks.flatMap((block, index): Block[] => {
      const body = block.body.map((instr): Instr => {
        const renamed = mapInstr(instr, rename)
        return renamed.kind === 'let'
          ? { ...renamed, id: fresh(instr), name: names.get(renamed.name)! }
          : { ...renamed, id: fresh(instr) }
      })
      const end = mapTargets({ ...mapEnd(block.end, rename), id: fresh(block.end) }, (target) =>
        ({ ...target, label: labels.get(target.label)! }))
      const params = (index === 0 ? fn.params : block.params).map((param) => ({ id: fresh(param), name: names.get(param.name)! }))
      const copy = { id: fresh(block), label: labels.get(block.label)!, params }
      if (rest === null || end.kind === 'jump' || end.kind === 'branch') return [{ ...copy, body, end }]
      if (end.kind === 'return') {
        return [{ ...copy, body, end: { id: end.id, kind: 'jump', to: { label: rest, args: end.args } } }]
      }
      const name = context.name('t')
      return [{
        ...copy,
        body: [...body, { id: end.id, kind: 'let', name, op: end.call }],
        end: { id: context.fresh(end.id), kind: 'jump', to: { label: rest, args: [use(name)] } },
      }]
    })
  }

  return functions.every((fn, index) => fn === program.functions[index]) ? program : { functions: nonEmpty(functions) }
}

/** The function that a node calls by its name. */
const calleeOf = (node: Instr | End): SymbolId | null => {
  const call = callOf(node)
  return call?.kind === 'call' ? call.callee : null
}

const calleesOf = (fn: Fn): readonly SymbolId[] => fn.blocks.flatMap(nodesOf).flatMap((node) => calleeOf(node) ?? [])

/** Every mention of a function, in a call or in a closure. Copying a body saves its original only if there is just one. */
const namesIn = (fn: Fn): readonly SymbolId[] => fn.blocks.flatMap(nodesOf).flatMap((node) => {
  const op = opOf(node)
  return op?.kind === 'call' || op?.kind === 'closure' ? [op.callee] : []
})
