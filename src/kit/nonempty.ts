export type NonEmpty<Item> = readonly [Item, ...Item[]]

/** Claims that a list has items. The claim is checked, so a mistake surfaces where it was made. */
export function nonEmpty<Item>(items: readonly Item[]): NonEmpty<Item> {
  if (items.length === 0) throw new Error('Expected at least one item')
  return items as readonly Item[] as NonEmpty<Item>
}
