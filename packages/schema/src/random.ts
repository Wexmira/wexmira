/**
 * Seeded shuffles. The runner picks a seed per respondent and sends it with
 * the response, so the server can replay exactly the page, question and
 * option order that person saw.
 */

/** FNV-1a: a stable 32-bit hash of the seed text. */
function hash(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/** mulberry32: small, fast, good enough for presentation order (not for security). */
function rng(seed: string): () => number {
  let a = hash(seed);
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** A new random seed for a respondent. */
export function newSeed(): string {
  return Math.random().toString(36).slice(2, 12);
}

/**
 * Shuffle with a seed (Fisher-Yates). Items for which fixed() is true keep
 * their position, e.g. 'None of these' stays last.
 */
export function shuffle<T>(items: readonly T[], seed: string, fixed: (item: T) => boolean = () => false): T[] {
  const out = [...items];
  const free = out.flatMap((item, i) => (fixed(item) ? [] : [i]));
  const values = free.map((i) => out[i]!);
  const next = rng(seed);
  for (let i = values.length - 1; i > 0; i--) {
    const j = Math.floor(next() * (i + 1));
    [values[i], values[j]] = [values[j]!, values[i]!];
  }
  free.forEach((at, k) => (out[at] = values[k]!));
  return out;
}
