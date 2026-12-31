/** Random choices that can be repeated, for tests that try many programs. */

export interface Random {
  readonly below: (limit: number) => number
  readonly pick: <Item>(items: readonly Item[]) => Item
  readonly chance: (probability: number) => boolean
}

/** The seeds to try. `SEEDS=1000-3000 npm test` looks further than the usual first few. */
export function seeds(count: number): readonly number[] {
  const [from = 0, to = 0] = (process.env.SEEDS ?? `0-${count}`).split('-').map(Number)
  return Array.from({ length: to - from }, (_, index) => from + index)
}

/** A small generator with a seed (mulberry32), so that a failing program can be made again. */
export function randomFrom(seed: number): Random {
  let state = seed >>> 0
  const next = () => {
    state = (state + 0x6d2b79f5) >>> 0
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state)
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296
  }
  const below = (limit: number) => Math.floor(next() * limit)
  return { below, pick: (items) => items[below(items.length)]!, chance: (probability) => next() < probability }
}
