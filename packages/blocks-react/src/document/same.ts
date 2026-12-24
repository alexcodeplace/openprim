/** Whether two values say the same. The order of the names does not count. */
export function same(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) return true
  if (typeof left !== 'object' || typeof right !== 'object' || left === null || right === null || Array.isArray(left) !== Array.isArray(right)) return false
  const names = Object.keys(left)
  return names.length === Object.keys(right).length
    && names.every((name) => Object.hasOwn(right, name) && same(left[name as keyof typeof left], right[name as keyof typeof right]))
}
