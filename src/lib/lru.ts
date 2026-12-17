/** A map that drops its least recently used entry when it grows past `cap`. */
export class Lru<V> {
  private items = new Map<string, V>()

  constructor(readonly cap: number) {}

  /** Returns the value and marks it as most recently used. */
  get(key: string): V | undefined {
    const v = this.items.get(key)
    if (v === undefined) return undefined
    this.items.delete(key)
    this.items.set(key, v)
    return v
  }

  /** Returns the value without changing its age. */
  peek(key: string): V | undefined {
    return this.items.get(key)
  }

  set(key: string, value: V) {
    this.items.delete(key)
    this.items.set(key, value)
    if (this.items.size > this.cap) this.items.delete(this.items.keys().next().value as string)
  }

  delete(key: string) {
    this.items.delete(key)
  }

  clear() {
    this.items.clear()
  }

  keys(): string[] {
    return [...this.items.keys()]
  }

  get size() {
    return this.items.size
  }
}
