import { expect, test } from "bun:test"
import { parse, stringify } from "./jsonito.ts"

test("benchmark pokemon", async () => {
  const pokemon: unknown[] = []
  // The same five every run, so results compare across runs. (A random start could
  // pick id 0 or below, which pokeapi answers with a 404.)
  for (let i = 1; i <= 5; i++) {
    const url = `https://pokeapi.co/api/v2/pokemon/${i}/`
    console.log("Ingesting", url)
    const res = await fetch(url)
    if (!res.ok) {
      throw new Error(`${url} answered ${res.status}`)
    }
    const data = await res.json()
    const json = JSON.stringify(data)
    const jito = stringify(data)
    const jsonParsed = JSON.parse(json)
    const jitoParsed = parse(jito)
    expect(jitoParsed).toEqual(jsonParsed)
    pokemon.push(data)
  }
  const json = JSON.stringify(pokemon)
  const jito = stringify(pokemon)
  const jsonParsed = JSON.parse(json)
  const jitoParsed = parse(jito)
  expect(jsonParsed).toEqual(pokemon)
  expect(jitoParsed).toEqual(pokemon)
  expect(jitoParsed).toEqual(jsonParsed)
  console.log("Benchmarking...")
  // Warm up first, so JIT compilation isn't counted against either side
  for (let i = 0; i < 20; i++) {
    JSON.parse(json)
    parse(jito)
    JSON.stringify(pokemon)
    stringify(pokemon)
  }
  // Each operation's median time: one garbage collection pause or busy moment on a
  // shared CI runner moves a total a lot, and a median hardly at all
  const samples = {
    json: { parse: [] as number[], stringify: [] as number[] },
    jito: { parse: [] as number[], stringify: [] as number[] },
  }
  const time = (list: number[], fn: () => unknown) => {
    const before = performance.now()
    fn()
    list.push(performance.now() - before)
  }
  for (let i = 0; i < 100; i++) {
    time(samples.json.parse, () => JSON.parse(json))
    time(samples.jito.parse, () => parse(jito))
    time(samples.json.stringify, () => JSON.stringify(pokemon))
    time(samples.jito.stringify, () => stringify(pokemon))
  }
  const medians = {
    json: { parse: median(samples.json.parse), stringify: median(samples.json.stringify) },
    jito: { parse: median(samples.jito.parse), stringify: median(samples.jito.stringify) },
  }
  const jsonSize = new TextEncoder().encode(json).length
  const jitoSize = new TextEncoder().encode(jito).length

  const table = [
    ["Metric", "JSON", "JSONito", "Relative Comparison"],
    [
      "Parse Time",
      ms(medians.json.parse),
      ms(medians.jito.parse),
      compareMs("JSONito.parse", medians.jito.parse, medians.json.parse),
    ],
    [
      "Stringify Time",
      ms(medians.json.stringify),
      ms(medians.jito.stringify),
      compareMs("JSONito.stringify", medians.jito.stringify, medians.json.stringify),
    ],
    ["Encoded Size", bytes(jsonSize), bytes(jitoSize), compareBytes("JSONito encoded", jitoSize, jsonSize)],
  ]

  console.log(printTable(table))

  // Ensure at least 50% size savings
  expect(jsonSize / jitoSize).toBeGreaterThan(2)
  // Decode isn't checked: in Bun on CI it's bimodal, about 4-5x JSON's time on most runs
  // and about 11x on about 1 run in 5 (December 2026), every iteration of the run alike,
  // which looks like the JIT sometimes optimizing parse() worse. The table still shows it.
  // Ensure no more then 30x slower encode
  expect(medians.jito.stringify / medians.json.stringify).toBeLessThan(30)
})

function median(list: number[]) {
  const sorted = [...list].sort((a, b) => a - b)
  const mid = sorted.length >> 1
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2
}

function ms(n: number) {
  return `${n.toFixed(2)} ms`
}

function bytes(n: number) {
  if (n < 1024) {
    return `${n} bytes`
  }
  if (n < 1024 * 1024) {
    return `${(n / 1024).toFixed(2)} KiB`
  }
  return `${(n / 1024 / 1024).toFixed(2)} MiB`
}

function compareMs(name: string, self: number, other: number) {
  return compare(name, self, other, "slower", "faster")
}
function compareBytes(name: string, self: number, other: number) {
  return compare(name, self, other, "larger", "smaller")
}

function compare(name: string, self: number, other: number, higher: string, lower: string) {
  if (self > other) {
    return `${name} is ${(self / other).toFixed(2)}x ${higher}`
  }
  return `${name} is ${(other / self).toFixed(2)}x ${lower}`
}

function printTable(table: string[][]) {
  const columnWidths: number[] = []
  for (const row of table) {
    for (const [col, cell] of row.entries()) {
      columnWidths[col] = Math.max(columnWidths[col] ?? 0, cell.length)
    }
  }
  const lines: string[] = []
  lines.push("\n")
  for (const [y, row] of table.entries()) {
    const line: string[] = []
    for (const [x, cell] of row.entries()) {
      const width = columnWidths[x]
      if (y === 0) {
        line.push(boldBlue(cell.padEnd(width)))
      } else if (x === 0) {
        line.push(boldYellow(cell.padEnd(width)))
      } else {
        line.push(cell.padEnd(width))
      }
    }
    if (y === 0) {
      lines.push(` ┌─${columnWidths.map((w) => "─".repeat(w)).join("─┬─")}─┐`)
    } else {
      lines.push(` ├─${columnWidths.map((w) => "─".repeat(w)).join("─┼─")}─┤`)
    }
    lines.push(` │ ${line.join(" │ ")} │`)
  }
  lines.push(` └─${columnWidths.map((w) => "─".repeat(w)).join("─┴─")}─┘`)
  lines.push("\n")
  return lines
    .join("\n")
    .replace(/\b(slower|larger)\b/g, boldRed)
    .replace(/\b(faster|smaller)\b/g, boldGreen)
    .replace(/\b\d+\.\d+x\b/g, boldWhite)
}

function boldBlue(str: string) {
  return `\x1b[34;1m${str}\x1b[0m`
}
function boldYellow(str: string) {
  return `\x1b[33;1m${str}\x1b[0m`
}
function boldRed(str: string) {
  return `\x1b[31;1m${str}\x1b[0m`
}
function boldGreen(str: string) {
  return `\x1b[32;1m${str}\x1b[0m`
}
function boldWhite(str: string) {
  return `\x1b[37;1m${str}\x1b[0m`
}
