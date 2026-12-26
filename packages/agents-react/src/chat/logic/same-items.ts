/* Whether two lists hold the very same elements in the same order. */
export function sameItems<T>(left: readonly T[], right: readonly T[]): boolean {
    return left === right || (left.length === right.length && left.every((item, index) => item === right[index]));
}
