export type PinsByRoot = Record<string, string[]>

export const pinsFor = (all: PinsByRoot, root: string | null): string[] =>
  (root && all[root]) || []

export const withPin = (pins: string[], path: string): string[] =>
  pins.includes(path) ? pins : [...pins, path]

export const withoutPin = (pins: string[], path: string): string[] =>
  pins.filter((p) => p !== path)

export const toggled = (pins: string[], path: string): string[] =>
  pins.includes(path) ? withoutPin(pins, path) : withPin(pins, path)

/** The nth pinned file for Cmd-1..9 (1-based), or null when there is none. */
export const nthPin = (pins: string[], n: number): string | null => pins[n - 1] ?? null

export const baseName = (path: string): string => path.split('/').pop() ?? path
