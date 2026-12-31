/** An optimization plan while it is being edited: passes that are switched off keep their place. */

import type { ControlShape } from '../../kit/index.ts'

export type PlanControl = Extract<ControlShape, { readonly kind: 'plan' }>

export interface PlanItem {
  readonly id: string
  readonly on: boolean
}

export const planOf = (items: readonly PlanItem[]): readonly string[] => items.flatMap(({ id, on }) => (on ? [id] : []))

/** All passes of a plan in its order. One that it leaves out stands behind those that the compiler lists before it. */
export function itemsOf({ passes, order }: PlanControl, plan: readonly string[]): readonly PlanItem[] {
  if (order === 'fixed') return passes.map(({ id }) => ({ id, on: plan.includes(id) }))
  const rank = new Map(passes.map(({ id }, index) => [id, index]))
  return passes.filter(({ id }) => !plan.includes(id)).reduce<readonly PlanItem[]>((items, { id }) => {
    const before = items.findLastIndex((item) => rank.get(item.id)! < rank.get(id)!)
    return items.toSpliced(before + 1, 0, { id, on: false })
  }, plan.map((id) => ({ id, on: true })))
}

/** Switches one pass on or off. One that stands elsewhere in the plan as well is taken out instead. */
export function toggleItem(items: readonly PlanItem[], index: number): readonly PlanItem[] {
  const { id, on } = items[index]!
  const repeated = items.some((item, other) => other !== index && item.id === id)
  return on && repeated
    ? items.toSpliced(index, 1)
    : items.with(index, { id, on: !on })
}

export function moveItem(items: readonly PlanItem[], from: number, to: number): readonly PlanItem[] {
  const target = Math.max(0, Math.min(items.length - 1, to))
  return items.toSpliced(from, 1).toSpliced(target, 0, items[from]!)
}

/** Lets a pass run once more, after everything else. */
export const appendItem = (items: readonly PlanItem[], id: string): readonly PlanItem[] => {
  const idle = items.findIndex((item) => item.id === id && !item.on)
  return [...(idle < 0 ? items : items.toSpliced(idle, 1)), { id, on: true }]
}
