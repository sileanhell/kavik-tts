/**
 * The C runtime quicksort used by the voice engine. It is unstable, and candidates of equal cost are common,
 * so any other algorithm would pick different recordings. Returns the order of indices sorted by key.
 */
export function crtOrder(keys: ArrayLike<number>): Int32Array {
  const a = Int32Array.from(keys, (_, i) => i);
  const swap = (i: number, j: number) => { const x = a[i]; a[i] = a[j]; a[j] = x; };
  const cmp = (i: number, j: number) => keys[a[i]] - keys[a[j]];
  const stack: [number, number][] = [[0, a.length - 1]];
  while (stack.length) {
    let [lo, hi] = stack.pop()!;
    for (;;) {
      if (hi - lo + 1 <= 8) {
        for (; hi > lo; hi--) {
          let max = lo;
          for (let p = lo + 1; p <= hi; p++) if (cmp(p, max) > 0) max = p;
          swap(max, hi);
        }
        break;
      }
      let mid = lo + ((hi - lo + 1) >> 1);
      if (cmp(lo, mid) > 0) swap(lo, mid);
      if (cmp(lo, hi) > 0) swap(lo, hi);
      if (cmp(mid, hi) > 0) swap(mid, hi);
      let left = lo, right = hi;
      for (;;) {
        if (mid > left) do left++; while (left < mid && cmp(left, mid) <= 0);
        if (mid <= left) do left++; while (left <= hi && cmp(left, mid) <= 0);
        do right--; while (right > mid && cmp(right, mid) > 0);
        if (right < left) break;
        swap(left, right);
        if (mid === right) mid = left;
      }
      right++;
      if (mid < right) do right--; while (right > mid && cmp(right, mid) === 0);
      if (mid >= right) do right--; while (right > lo && cmp(right, mid) === 0);
      if (right - lo >= hi - left) {
        if (lo < right) stack.push([lo, right]);
        if (left >= hi) break;
        lo = left;
      } else {
        if (left < hi) stack.push([left, hi]);
        if (lo >= right) break;
        hi = right;
      }
    }
  }
  return a;
}
