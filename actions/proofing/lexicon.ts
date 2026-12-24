// The words of an HFST lexicon, best first. `hfst-fst2strings --nbest` lists
// them too, but nothing limits its memory or time: it takes 10 GB for a hundred
// words of Central Alaskan Yup'ik. This needs a few hundred bytes for each arc
// of the lexicon, and gives up after a fixed number of paths.

import { BinaryHeap } from "@std/data-structures/binary-heap"
import { TextLineStream } from "@std/streams/text-line-stream"
import * as path from "@std/path"
import * as builder from "~/builder.ts"
import { makeTempDir } from "~/util/temp.ts"

/** How many paths a search may look at: enough for hundreds of words. */
const MAX_PATHS = 1_000_000

/** The longest word looked for: compounds can go on for ever. */
const MAX_LENGTH = 40

/**
 * What a symbol adds to a word's weight, so that the shortest of the words a
 * lexicon gives one weight comes first, and none goes round a loop for free.
 * One with a capital adds far more, as some lexicons, Somali's for one, take
 * any letters at all for a name or an acronym.
 */
function cost(symbol: string): number {
  if (symbol === "") return 0
  return symbol === symbol.toLowerCase() ? 0.01 : 1
}

/** The letters the symbol `name` adds to a word, or null if it is not one. */
function letters(name: string): string | null {
  // The empty string, and the flags.
  if (/^@(0|[PNRDCU]\..+)@$/.test(name)) return ""
  return /^[\p{L}\p{M}]+$/u.test(name) ? name : null
}

/** A lexicon's arcs, each by its number, and its final states' weights. */
type Network = {
  from: number[]
  to: number[]
  symbol: string[]
  weight: number[]
  finals: Map<number, number>
  states: number
}

async function readNetwork(lexicon: string): Promise<Network> {
  using dir = await makeTempDir({ prefix: "lexicon-" })
  const text = path.join(dir.path, "lexicon.txt")
  await builder.exec("hfst-fst2txt", ["-q", "-o", text, lexicon])

  const net: Network = {
    from: [],
    to: [],
    symbol: [],
    weight: [],
    finals: new Map(),
    states: 0,
  }
  // A string for each symbol, not for each arc.
  const symbols = new Map<string, string | null>()
  const lines = (await Deno.open(text)).readable
    .pipeThrough(new TextDecoderStream())
    .pipeThrough(new TextLineStream())
  for await (const line of lines) {
    // `from<TAB>to<TAB>input<TAB>output<TAB>weight`, or `state<TAB>weight`.
    const fields = line.split("\t")
    if (fields.length < 4) {
      if (line) net.finals.set(Number(fields[0]), Number(fields[1] ?? 0))
      continue
    }
    const [from, to, name, , weight = "0"] = fields
    let symbol = symbols.get(name)
    if (symbol === undefined) symbols.set(name, symbol = letters(name))
    if (symbol === null) continue
    net.from.push(Number(from))
    net.to.push(Number(to))
    net.symbol.push(symbol)
    // A loop with a negative weight would have no best word.
    net.weight.push(Math.max(0, Number(weight)) + cost(symbol))
  }
  for (const states of [net.from, net.to, net.finals.keys()]) {
    for (const state of states) net.states = Math.max(net.states, state + 1)
  }
  return net
}

/** The arcs at each state, by the one of their `ends` that they are at. */
function arcsAt(ends: number[], states: number) {
  const start = new Uint32Array(states + 1)
  for (const state of ends) start[state + 1]++
  for (let state = 0; state < states; state++) start[state + 1] += start[state]
  const next = start.slice()
  const arcs = new Uint32Array(ends.length)
  ends.forEach((state, arc) => arcs[next[state]++] = arc)
  return (state: number) => arcs.subarray(start[state], start[state + 1])
}

/** The least weight from each state to the end of a word. */
function weightsLeft({ from, to, weight, finals, states }: Network) {
  const left = new Float64Array(states).fill(Infinity)
  const arcsInto = arcsAt(to, states)
  const queue = new BinaryHeap<[number, number]>((a, b) => a[0] - b[0])
  const reach = (state: number, total: number) => {
    if (total >= left[state]) return
    left[state] = total
    queue.push([total, state])
  }
  for (const [state, total] of finals) reach(state, total)
  for (let next; (next = queue.pop());) {
    const [total, state] = next
    if (total > left[state]) continue
    for (const arc of arcsInto(state)) reach(from[arc], total + weight[arc])
  }
  return left
}

/**
 * The words of the HFST lexicon `lexicon` that are letters alone, best-weighted
 * first, as many as `MAX_PATHS` finds. The same lexicon gives the same words.
 * Flags are not looked at, so the lexicon may not accept some of them.
 */
export async function lexiconWords(lexicon: string): Promise<Iterable<string>> {
  const net = await readNetwork(lexicon)
  return words(net)
}

function* words(net: Network): Generator<string> {
  if (net.states === 0) return
  const { to, symbol, weight, finals, states } = net
  const left = weightsLeft(net)
  const arcsFrom = arcsAt(net.from, states)

  /** A start of a word: `state` is null at its end. */
  type Path = { word: string; state: number | null; so: number; total: number }
  const queue = new BinaryHeap<Path>((a, b) => a.total - b.total)
  let paths = 0
  const add = (word: string, state: number | null, so: number) => {
    const total = so + (state === null ? 0 : left[state])
    if (total === Infinity || word.length > MAX_LENGTH) return
    queue.push({ word, state, so, total })
    paths++
  }
  add("", 0, 0)
  const seen = new Set<string>()
  for (let next; paths < MAX_PATHS && (next = queue.pop());) {
    const { word, state, so } = next
    const key = `${state} ${word}`
    if (seen.has(key)) continue
    seen.add(key)
    if (state === null) {
      yield word
      continue
    }
    const end = finals.get(state)
    if (end !== undefined) add(word, null, so + end)
    for (const arc of arcsFrom(state)) {
      add(word + symbol[arc], to[arc], so + weight[arc])
    }
  }
}
