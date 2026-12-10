// SPDX-License-Identifier: MIT
// Copyright (c) 2025 Tim Caswell
// https://github.com/creationix/jsonito

export interface EncodeOptions {
  // Do a scan on the value and inject an outer scope to factor our common values.
  findDuplicates?: boolean
  // Optional dictionaries to use for encoding
  dictionaries?: Record<string, unknown[]>
}

export interface DecodeOptions {
  // Optional dictionaries to use for decoding
  dictionaries?: Record<string, unknown[]>
}

type Known = Map<unknown, number>

const BASE64 = "0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ-_"

// Each base64 digit's value by its character code, and -1 for every other character
const DIGIT = new Int8Array(128).fill(-1)
// And each digit's character code
const CODE = new Uint8Array(64)
for (let i = 0; i < 64; i++) {
  CODE[i] = BASE64.charCodeAt(i)
  DIGIT[CODE[i]] = i
}

// Numbers past 32 bits are worked on in two parts of 30 bits, five digits each
const PART = 0x40000000

// ---------------------------------------------------------------------------
// Encoding
//
// stringify walks the value once. The walk writes a tape: one number for each
// piece of the output, in order. A string, number or bigint that isn't falsy is
// looked up in a map and written as its id, so a value that comes again is
// hashed once more and never encoded again. Everything else is one of the
// tokens below. Then the values seen more than once are put in front of the
// document, and the output is the tape read from start to end.

// What a token below zero writes, at the index of its negation
const TOKENS = ["", "[", "]", "{", "}", "N!", "!", "F!", ".", "~", "n!"]
const LIST = -1
const LIST_END = -2
const MAP = -3
const MAP_END = -4
const NULL = -5
const TRUE = -6
const FALSE = -7
const ZERO = -8
const EMPTY = -9
const NAN = -10
// A value from a dictionary is this minus its place among the dictionaries' values
const DICTIONARY = -16

// The tape is kept between calls while it's small, so that a call allocates nothing for it
const TAPE_KEPT = 1 << 16
let tape = new Int32Array(1024)
let tapeLength = 0
let tapeHint = 0
// The values with an id, how often each was seen, and the id of each
let values: unknown[] = []
let counts: number[] = []
let ids: Known = new Map()
// Ids of the values that are also in a dictionary, each followed by its place there
let inDictionary: number[] = []
let dictionary: Known | null = null
let dedupe = true
// The type of the first value that can't be written
let unsupported: string | undefined
let encoding = false

// Numbers have a table of their own, since a document full of numbers looks up and adds
// one for nearly every value, and a Map is slow at that. Each slot is a number and, in
// numberSlots, the call that put it there and its id: a slot left by an earlier call
// counts as empty, so the table is never cleared.
const NUMBERS = 1024
const NUMBERS_KEPT = 1 << 16
let numberKeys = new Float64Array(NUMBERS)
let numberSlots = new Int32Array(NUMBERS * 2)
let numberMask = NUMBERS - 1
let numberCount = 0
let numberHint = 0
let generation = 0
// A number's bits, to hash it by
const bits = new Float64Array(1)
const halves = new Uint32Array(bits.buffer)

// Two shortcuts past the map, each a guess that's checked against `values` before it's
// used, so that neither needs clearing and a wrong guess only costs the lookup it saved.
// Objects of one shape come again and again: after each key, by its id, the key that
// came next the last time (for an object's first key, after the key the object is under).
const KEY_GUESSES = 4096
const nextKey = new Int32Array(KEY_GUESSES)
// And the id of each small whole number
const SMALL = 1024
const smallNumber = new Int32Array(SMALL)

// Encode any arbitrary value as JSONito
export function stringify(rootValue: unknown, options: EncodeOptions = {}): string {
  return withEncoder(() => encode(rootValue, options))
}

// Run what uses the encoder's state. A getter that calls stringify from inside
// a call would otherwise find that call's state in its way.
function withEncoder<T>(run: () => T): T {
  const outer = encoding
    ? ([tape, tapeLength, values, counts, ids, inDictionary, dictionary, dedupe, unsupported] as const)
    : null
  const outerNumbers = encoding ? ([numberKeys, numberSlots, numberMask, numberCount, generation] as const) : null
  if (outer) {
    tape = new Int32Array(1024)
    values = []
    counts = []
    ids = new Map()
    numberKeys = new Float64Array(NUMBERS)
    numberSlots = new Int32Array(NUMBERS * 2)
    numberMask = NUMBERS - 1
  }
  encoding = true
  try {
    return run()
  } finally {
    if (outer && outerNumbers) {
      ;[tape, tapeLength, values, counts, ids, inDictionary, dictionary, dedupe, unsupported] = outer
      ;[numberKeys, numberSlots, numberMask, numberCount, generation] = outerNumbers
    } else {
      // Ready for the next call, and holding on to nothing of this one's
      encoding = false
      values = []
      counts = []
      ids = new Map()
      if (tape.length > TAPE_KEPT) {
        tape = new Int32Array(1024)
      }
      // A table as large comes back at the start of the next call, if this one filled it
      numberHint = numberCount * 2 > NUMBERS_KEPT ? numberKeys.length : 0
      if (numberKeys.length > NUMBERS_KEPT) {
        numberKeys = new Float64Array(NUMBERS)
        numberSlots = new Int32Array(NUMBERS * 2)
        numberMask = NUMBERS - 1
      }
    }
  }
}

// Empty the table of numbers for a call
function startNumbers() {
  if (numberKeys.length < numberHint) {
    numberKeys = new Float64Array(numberHint)
    numberSlots = new Int32Array(numberHint * 2)
    numberMask = numberHint - 1
  }
  if (++generation === 0x7fffffff) {
    numberSlots.fill(0)
    generation = 1
  }
  numberCount = 0
}

function encode(rootValue: unknown, options: EncodeOptions): string {
  dedupe = options.findDuplicates ?? true
  dictionary = null
  inDictionary = []
  unsupported = undefined
  tapeLength = 0
  startNumbers()
  if (tape.length < tapeHint) {
    tape = new Int32Array(tapeHint)
  }
  let names = ""
  if (options.dictionaries) {
    // A value's place is where the decoder will have it: after every value listed before
    // it, in its dictionary and in those before. One listed twice keeps its first place.
    const places: Known = new Map()
    let place = 0
    for (const [key, list] of Object.entries(options.dictionaries)) {
      names += `${key}@`
      for (const value of list) {
        if (!places.has(value)) {
          places.set(value, place)
        }
        place++
      }
    }
    dictionary = places
  }
  scan(rootValue, 0)
  tapeHint = tapeLength > TAPE_KEPT ? tapeLength : 0

  // The values seen more than once go first, most often seen first, when a
  // reference to one is shorter than the value itself
  const written: string[] = new Array(values.length)
  for (let i = 0; i < inDictionary.length; i += 2) {
    written[inDictionary[i]] = ""
  }
  let out = ""
  let duplicates = 0
  if (dedupe) {
    for (const id of repeated()) {
      if (written[id] === undefined) {
        const text = encodeValue(values[id])
        if (text.length > b64Length(duplicates) + 1) {
          out += text
          written[id] = `${encodeB64(duplicates++)}*`
        } else {
          written[id] = text
        }
      }
    }
  }
  if (options.dictionaries) {
    for (const key of Object.keys(options.dictionaries)) {
      if (!isB64String(key)) {
        throw new Error(`Invalid dictionary key: ${key}`)
      }
    }
    out += names
    for (let i = 0; i < inDictionary.length; i += 2) {
      written[inDictionary[i]] = `${encodeB64(duplicates + inDictionary[i + 1])}*`
    }
  }
  if (unsupported !== undefined) {
    throw new Error(`TODO: implement writeAny for ${unsupported}`)
  }

  for (let i = 0; i < tapeLength; i++) {
    const token = tape[i]
    if (token >= 0) {
      let text = written[token]
      if (text === undefined) {
        text = encodeValue(values[token])
        written[token] = text
      }
      out += text
    } else if (token > DICTIONARY) {
      out += TOKENS[-token]
    } else {
      out += `${encodeB64(duplicates + DICTIONARY - token)}*`
    }
  }
  return out
}

function put(token: number) {
  if (tapeLength === tape.length) {
    const longer = new Int32Array(tape.length * 2)
    longer.set(tape)
    tape = longer
  }
  tape[tapeLength++] = token
}

// A number that isn't zero or NaN: counted as count below counts a string, in the table of numbers
function countNumber(val: number): number {
  let slot = 0
  if (dedupe) {
    bits[0] = val
    const hash = Math.imul(halves[0] ^ Math.imul(halves[1], 0x9e3779b1), 0x85ebca6b)
    slot = (hash ^ (hash >>> 15)) & numberMask
    while (numberSlots[slot * 2] === generation) {
      if (numberKeys[slot] === val) {
        const seen = numberSlots[slot * 2 + 1]
        counts[seen]++
        put(seen)
        return seen
      }
      slot = (slot + 1) & numberMask
    }
  }
  const id = values.length
  values.push(val)
  counts.push(1)
  if (dedupe) {
    numberKeys[slot] = val
    numberSlots[slot * 2] = generation
    numberSlots[slot * 2 + 1] = id
    if (++numberCount * 2 > numberMask) {
      growNumbers()
    }
  }
  if (dictionary !== null) {
    const place = dictionary.get(val)
    if (place !== undefined) {
      inDictionary.push(id, place)
    }
  }
  put(id)
  return id
}

// Twice the slots, with this call's numbers put in their new ones
function growNumbers() {
  const keys = numberKeys
  const slots = numberSlots
  const size = keys.length * 2
  numberKeys = new Float64Array(size)
  numberSlots = new Int32Array(size * 2)
  numberMask = size - 1
  for (let from = 0; from < keys.length; from++) {
    if (slots[from * 2] === generation) {
      bits[0] = keys[from]
      const hash = Math.imul(halves[0] ^ Math.imul(halves[1], 0x9e3779b1), 0x85ebca6b)
      let slot = (hash ^ (hash >>> 15)) & numberMask
      while (numberSlots[slot * 2] === generation) {
        slot = (slot + 1) & numberMask
      }
      numberKeys[slot] = keys[from]
      numberSlots[slot * 2] = generation
      numberSlots[slot * 2 + 1] = slots[from * 2 + 1]
    }
  }
}

// A string or bigint that isn't falsy: with the numbers, these are the values counted.
// Gives the value's id.
function count(val: unknown): number {
  let id: number | undefined
  if (dedupe) {
    id = ids.get(val)
    if (id !== undefined) {
      counts[id]++
      put(id)
      return id
    }
    ids.set(val, values.length)
  }
  id = values.length
  values.push(val)
  counts.push(1)
  if (dictionary !== null) {
    const place = dictionary.get(val)
    if (place !== undefined) {
      inDictionary.push(id, place)
    }
  }
  put(id)
  return id
}

// Any other value: one token, unless a dictionary has the value
function literal(val: unknown, token: number) {
  if (dictionary !== null) {
    const place = dictionary.get(val)
    if (place !== undefined) {
      put(DICTIONARY - place)
      return
    }
  }
  put(token)
}

// Write a value's tokens. `under` is the id of the key it's the value of.
function scan(val: unknown, under: number) {
  if (typeof val === "string") {
    if (val === "") {
      literal(val, EMPTY)
    } else {
      count(val)
    }
  } else if (typeof val === "number") {
    if (val > 0 && val < SMALL && (val | 0) === val) {
      const id = smallNumber[val]
      if (id < values.length && values[id] === val) {
        counts[id]++
        put(id)
      } else {
        smallNumber[val] = countNumber(val)
      }
    } else if (val) {
      countNumber(val)
    } else {
      literal(val, val === 0 ? ZERO : NAN)
    }
  } else if (typeof val === "object") {
    if (val === null) {
      literal(val, NULL)
    } else if (dictionary === null) {
      scanContainer(val, under)
    } else {
      const place = dictionary.get(val)
      if (place === undefined) {
        scanContainer(val, under)
      } else {
        // Written as a reference, so nothing in it is written or counted
        put(DICTIONARY - place)
      }
    }
  } else if (typeof val === "boolean") {
    literal(val, val ? TRUE : FALSE)
  } else if (typeof val === "bigint") {
    if (val) {
      count(val)
    } else {
      literal(val, ZERO)
    }
  } else {
    // undefined, a function or a symbol
    const place = dictionary?.get(val)
    if (place === undefined) {
      unsupported ??= typeof val
    } else {
      put(DICTIONARY - place)
    }
  }
}

function scanContainer(val: object, under: number) {
  if (Array.isArray(val)) {
    put(LIST)
    // biome-ignore lint/style/useForOf: reading by index is faster than an iterator
    for (let i = 0; i < val.length; i++) {
      scan(val[i], under)
    }
    put(LIST_END)
  } else if (val instanceof Map) {
    put(MAP)
    for (const [k, v] of val) {
      scan(k, 0)
      scan(v, 0)
    }
    put(MAP_END)
  } else {
    put(MAP)
    const keys = Object.keys(val)
    let id = under
    // biome-ignore lint/style/useForOf: reading by index is faster than an iterator
    for (let i = 0; i < keys.length; i++) {
      const key = keys[i]
      const guess = id & (KEY_GUESSES - 1)
      const next = nextKey[guess]
      if (next < values.length && values[next] === key) {
        id = next
        counts[id]++
        put(id)
      } else if (key === "") {
        literal(key, EMPTY)
      } else {
        id = count(key)
        nextKey[guess] = id
      }
      scan((val as Record<string, unknown>)[key], id)
    }
    put(MAP_END)
  }
}

// The ids of the values seen more than once: most often seen first, and among
// those seen equally often, first seen first
function repeated(): number[] {
  const total = values.length
  let length = 0
  for (let id = 0; id < total; id++) {
    if (counts[id] > 1) {
      length++
    }
  }
  // One number for each holds both its count and its id, so that sorting needs no comparing function
  const keys = new Float64Array(length)
  length = 0
  for (let id = 0; id < total; id++) {
    if (counts[id] > 1) {
      keys[length++] = counts[id] * total - id
    }
  }
  keys.sort()
  const list: number[] = new Array(length)
  for (let i = 0; i < length; i++) {
    list[i] = (total - (keys[length - 1 - i] % total)) % total
  }
  return list
}

// A string, number or bigint as JSONito
function encodeValue(val: unknown): string {
  if (typeof val === "string") {
    return isB64String(val) ? `${val}'` : `${encodeB64(val.length)}~${val}`
  }
  if (typeof val === "number") {
    return encodeNumber(val)
  }
  return `${encodeSignedBigB64(val as bigint)}.`
}

// Whether a string is its own JSONito: up to 8 base64 digits, the first not a zero
function isB64String(str: string): boolean {
  const length = str.length
  if (length === 0 || length > 8 || str.charCodeAt(0) === 48) {
    return false
  }
  for (let i = 0; i < length; i++) {
    const c = str.charCodeAt(i)
    if (c > 127 || DIGIT[c] < 0) {
      return false
    }
  }
  return true
}

// The power of ten that last brought a number to 15 digits: the next one is likely the same size
let placesGuess = 8

function encodeNumber(num: number): string {
  if (Number.isSafeInteger(num)) {
    // An integer's shortest decimal is its own digits, so its exponent is its count of zeros at the end
    if (num % 100000 !== 0 || num === 0) {
      return `${encodeSignedB64(num)}.`
    }
    let base = num / 100000
    let exp = 5
    while (base % 10 === 0) {
      base /= 10
      exp++
    }
    return `${encodeSignedB64(exp)}:${encodeSignedB64(base)}.`
  }
  if (Number.isNaN(num)) {
    return "n!"
  }
  if (num === 1 / 0) {
    return "I!"
  }
  if (num === -1 / 0) {
    return "i!"
  }
  // A number of up to 15 digits, as a price or a coordinate is, needs no shortest
  // decimal worked out. Scaled by a power of ten to 15 digits before the point and
  // rounded, it's an integer that both it and the power hold exactly, so dividing
  // them rounds as parsing that decimal would. If that gives the number back, the
  // decimal is one that reads as the number, and no other of up to 15 digits does:
  // it's the shortest, less the zeros at its end.
  const size = num < 0 ? -num : num
  if (size < 1e15 && size >= 1e-7) {
    let places = placesGuess
    let scaled = size * POWERS_OF_10[places]
    while (scaled >= 1e15 && places > 0) {
      scaled = size * POWERS_OF_10[--places]
    }
    while (scaled < 1e14 && places < 22) {
      scaled = size * POWERS_OF_10[++places]
    }
    placesGuess = places
    let base = Math.round(scaled)
    if (scaled < 1e15 && base / POWERS_OF_10[places] === size) {
      let exp = -places
      let less = base / 1e8
      if (less === Math.floor(less)) {
        base = less
        exp += 8
      }
      less = base / 1e4
      if (less === Math.floor(less)) {
        base = less
        exp += 4
      }
      less = base / 100
      if (less === Math.floor(less)) {
        base = less
        exp += 2
      }
      less = base / 10
      if (less === Math.floor(less)) {
        base = less
        exp += 1
      }
      return `${encodeSignedB64(exp)}:${encodeSignedB64(num < 0 ? -base : base)}.`
    }
  }
  // Anything else is a decimal, a whole number past 2^53 too: written as an integer it
  // would be read back as a bigint
  splitNumber(num)
  const exp = decimalExp
  if (digitCount <= 15) {
    const base = digitsHigh * 1e8 + digitsLow
    return `${encodeSignedB64(exp)}:${encodeSignedB64(num < 0 ? -base : base)}.`
  }
  // 16 or 17 digits are more than a double holds exactly. digitsHigh * 1e8 is
  // digitsHigh * 390625 * 256, and the product with 390625 is exact
  const product = digitsHigh * 390625
  const top = Math.floor(product / 4194304)
  let low = (product - top * 4194304) * 256 + digitsLow
  let high = top
  if (low >= PART) {
    low -= PART
    high++
  }
  // The signed form is twice the digits, less one below zero
  high *= 2
  low = low * 2 - (num < 0 ? 1 : 0)
  if (low < 0) {
    low += PART
    high--
  } else if (low >= PART) {
    low -= PART
    high++
  }
  return `${encodeSignedB64(exp)}:${encodeB64(high)}${fiveDigits(low)}.`
}

// A number below 2^30 as five base64 digits
function fiveDigits(num: number): string {
  return String.fromCharCode(
    CODE[num >> 24],
    CODE[(num >> 18) & 63],
    CODE[(num >> 12) & 63],
    CODE[(num >> 6) & 63],
    CODE[num & 63],
  )
}

// The number of base64 digits in a number that fits in 32 bits
function b64Length(num: number): number {
  let length = 0
  for (let n = num; n > 0; n >>>= 6) {
    length++
  }
  return length
}

export function encodeB64(num: number): string {
  if (num >>> 0 === num) {
    // Fits in 32 bits, as nearly every number written does
    if (num < 64) {
      return num === 0 ? "" : BASE64[num]
    }
    if (num < 4096) {
      return BASE64[num >> 6] + BASE64[num & 63]
    }
    if (num < 262144) {
      return String.fromCharCode(CODE[num >> 12], CODE[(num >> 6) & 63], CODE[num & 63])
    }
    if (num < 16777216) {
      return String.fromCharCode(CODE[num >> 18], CODE[(num >> 12) & 63], CODE[(num >> 6) & 63], CODE[num & 63])
    }
    if (num < PART) {
      return fiveDigits(num)
    }
    return String.fromCharCode(
      CODE[num >>> 30],
      CODE[(num >> 24) & 63],
      CODE[(num >> 18) & 63],
      CODE[(num >> 12) & 63],
      CODE[(num >> 6) & 63],
      CODE[num & 63],
    )
  }
  if (Number.isSafeInteger(num) && num > 0) {
    const high = Math.floor(num / PART)
    return encodeB64(high) + fiveDigits(num - high * PART)
  }
  let digits = ""
  let n = num
  while (n > 0) {
    digits = BASE64[n % 64] + digits
    n = Math.floor(n / 64)
  }
  return digits
}

export function encodeBigB64(num: bigint) {
  const digits: string[] = []
  let n = num
  while (n > 0n) {
    const digit = Number(n % 64n)
    n /= 64n
    digits.push(BASE64[digit])
  }
  return digits.reverse().join("")
}

export function encodeSignedB64(num: number) {
  // For numbers in the i32 range, we can use fast zigzag
  if (num >= -2147483648 && num < 2147483648) {
    // zigzag encode the i32 value
    return encodeB64(((num >> 31) ^ (num << 1)) >>> 0)
  }
  // For numbers in the i52 range, we can still use zigzag
  if (num >= -4503599627370495 && num <= 4503599627370495) {
    return encodeB64(num < 0 ? num * -2 - 1 : num * 2)
  }
  // For numbers outside the i52 range, we need to use bigints
  return encodeSignedBigB64(BigInt(num))
}

export function encodeSignedBigB64(num: bigint) {
  return encodeBigB64(num < 0n ? num * -2n - 1n : num * 2n)
}

// A number's shortest decimal, from splitNumber: how many digits it has, the digits
// themselves as an integer in two parts (the last 8, and those before them), and the
// power of ten to multiply that integer by
let digitCount = 0
let digitsHigh = 0
let digitsLow = 0
let decimalExp = 0

function splitNumber(num: number) {
  if (num - num !== 0) {
    throw new Error(`Failed to split decimal for ${num}`)
  }
  // As in -1.2345e+6
  const text = num.toExponential()
  let e = text.length - 2
  while (text.charCodeAt(e) !== 101) {
    e--
  }
  const first = num < 0 ? 1 : 0
  const count = e - first === 1 ? 1 : e - first - 1
  let high = 0
  let low = 0
  for (let i = 0; i < count; i++) {
    // The first digit has a point after it
    const digit = text.charCodeAt(i === 0 ? first : first + 1 + i) - 48
    if (i < count - 8) {
      high = high * 10 + digit
    } else {
      low = low * 10 + digit
    }
  }
  let exp = 0
  for (let i = e + 2; i < text.length; i++) {
    exp = exp * 10 + text.charCodeAt(i) - 48
  }
  digitCount = count
  digitsHigh = high
  digitsLow = low
  decimalExp = (text.charCodeAt(e + 1) === 45 ? -exp : exp) - (count - 1)
}

export function splitDecimal(num: number) {
  splitNumber(num)
  let base: number | bigint
  if (digitCount <= 15) {
    base = digitsHigh * 1e8 + digitsLow
    if (num < 0) {
      base = -base
    }
  } else {
    const digits = BigInt(digitsHigh) * 100000000n + BigInt(digitsLow)
    base = toNumberMaybe(num < 0 ? -digits : digits)
  }
  return { base, exp: decimalExp }
}

// Find the values worth writing ahead of a document: push each one's JSONito
// onto parts, and give it the next index in known
export function writeDuplicates(rootVal: unknown, parts: string[], known: Known, willKnow: Set<unknown>) {
  withEncoder(() => {
    dedupe = true
    // A container that's known, or will be, is written as a reference, so nothing in it
    // is counted
    const references: Known = new Map(known)
    for (const value of willKnow) {
      references.set(value, 0)
    }
    dictionary = references.size > 0 ? references : null
    tapeLength = 0
    startNumbers()
    scan(rootVal, 0)
    for (const id of repeated()) {
      const val = values[id]
      // Skip values we have already
      if (known.has(val) || willKnow.has(val)) {
        continue
      }
      // Filter out any values that are cheaper to encode directly
      const text = encodeValue(val)
      if (text.length > b64Length(known.size) + 1) {
        known.set(val, known.size)
        parts.push(text)
      }
    }
  })
}

// ---------------------------------------------------------------------------
// Decoding
//
// parse reads the text once, from start to end, with the place it has reached
// kept here and not handed from function to function.

type Seen = unknown[] & { dictionaries: Record<string, unknown[]> }

let source = ""
let position = 0
let end = 0
// The values a reference can name: each dictionary's values, then each value before the last
let seen: unknown[] = []
let dictionaries: Record<string, unknown[]> = {}

// 10 to each power that a double holds exactly
const POWERS_OF_10 = [
  1, 1e1, 1e2, 1e3, 1e4, 1e5, 1e6, 1e7, 1e8, 1e9, 1e10, 1e11, 1e12, 1e13, 1e14, 1e15, 1e16, 1e17, 1e18, 1e19, 1e20,
  1e21, 1e22,
]

export function parse(jito: string, opts: DecodeOptions = {}): unknown {
  source = jito
  end = jito.length
  seen = []
  dictionaries = opts.dictionaries || {}
  try {
    position = skipWhitespace(jito, 0)
    while (position < end) {
      seen.push(parseValue(position))
      skipSpace()
    }
    return seen.pop()
  } finally {
    source = ""
    seen = []
  }
}

export function parseAny(jito: string, offset: number, seenList: Seen): { value: unknown; offset: number } {
  const outer = [source, position, end, seen, dictionaries] as const
  source = jito
  end = jito.length
  seen = seenList
  dictionaries = seenList.dictionaries
  try {
    position = skipWhitespace(jito, offset)
    const value = parseValue(offset)
    return { value, offset: position }
  } finally {
    ;[source, position, end, seen, dictionaries] = outer
  }
}

function skipSpace() {
  if (position < end) {
    const c = source.charCodeAt(position)
    if (c <= 32 || c === 47) {
      position = skipWhitespace(source, position)
    }
  }
}

// The value that starts at the current position, which whitespace has been skipped up to.
// `from` is where to say the value is if it's no value at all.
function parseValue(from: number): unknown {
  const text = source
  let p = position
  let c = p < end ? text.charCodeAt(p) : 0
  if (c === 91) {
    position = p + 1
    return parseList()
  }
  if (c === 123) {
    position = p + 1
    return parseMap()
  }
  // Every other value starts with base64 digits, or none, and then has a character saying what it is.
  // Five digits fit in an integer, so that much is worked out on the way past them.
  const start = p
  let num = 0
  while (c < 128) {
    const digit = DIGIT[c]
    if (digit < 0) {
      break
    }
    num = (num << 6) | digit
    c = ++p < end ? text.charCodeAt(p) : 0
  }
  const short = p - start <= 5
  if (c === 42) {
    // * a reference, to a value that may itself be undefined if a dictionary lists that
    const index = short ? num : parseB64(text, start, p)
    if (index < seen.length) {
      position = p + 1
      return seen[index]
    }
  } else if (c === 39) {
    // ' a string of base64 digits
    position = p + 1
    return text.slice(start, p)
  } else if (c === 46) {
    // . an integer
    position = p + 1
    if (short) {
      return (num >> 1) ^ -(num & 1)
    }
    if (p - start <= 9) {
      // Nine digits reach one past the integers a number holds exactly
      const integer = parseSignedB64(text, start, p)
      return Number.isSafeInteger(integer) ? integer : BigInt(integer)
    }
    return toNumberMaybe(parseSignedBigB64(text, start, p))
  } else if (c === 126) {
    // ~ a string of the given length, all of which has to be there
    const length = short ? num : parseB64(text, start, p)
    if (p + 1 + length <= end) {
      position = p + 1 + length
      return text.slice(p + 1, position)
    }
  } else if (c === 58) {
    // : a decimal: its exponent, then its digits as an integer
    const middle = p + 1
    const last = skipB64(text, middle)
    if (text.charCodeAt(last) === 46) {
      position = last + 1
      const exp = parseSignedB64(text, start, p)
      if (last - middle > 10) {
        return Number.parseFloat(`${parseSignedBigB64(text, middle, last)}e${exp}`)
      }
      if (last - middle === 10) {
        // The 17 digits of a double that needs them all: more than a number holds, so they're read as text
        splitSigned(text, middle, last)
        return Number.parseFloat(`${signedNegative ? "-" : ""}${decimalDigits()}e${exp}`)
      }
      // Both the digits and the power of ten are exact, so one multiplication or division rounds as parsing would
      const base = parseSignedB64(text, middle, last)
      if (exp < 0 && exp >= -22) {
        return base / POWERS_OF_10[-exp]
      }
      if (exp >= 0 && exp <= 22) {
        return base * POWERS_OF_10[exp]
      }
      return Number.parseFloat(`${base}e${exp}`)
    }
  } else if (c === 33) {
    // ! one of a few named values
    const name = short ? num : parseB64(text, start, p)
    position = p + 1
    if (name === 0) {
      return true
    }
    if (name === 41) {
      // "F"
      return false
    }
    if (name === 49) {
      // "N"
      return null
    }
    if (name === 44) {
      // "I"
      return 1 / 0
    }
    if (name === 18) {
      // "i"
      return -1 / 0
    }
    if (name === 23) {
      // "n"
      return 0 / 0
    }
  } else if (c === 64) {
    // @ a dictionary: its values can be referenced from here on, and the value is whatever comes next
    const dictionaryName = text.slice(start, p)
    const state = [source, end, seen, dictionaries] as const
    // Only one that was given: `constructor` is on every object, and is no dictionary
    const dict = Object.hasOwn(dictionaries, dictionaryName) ? dictionaries[dictionaryName] : undefined
    if (!dict) {
      throw new Error(`Unknown dictionary: ${dictionaryName}`)
    }
    for (const value of dict) {
      state[2].push(value)
    }
    // Reading the dictionary may have run code that parses
    ;[source, end, seen, dictionaries] = state
    position = skipWhitespace(text, p + 1)
    return parseValue(p + 1)
  }
  throw jitoSyntaxError(text, from)
}

function parseList(): unknown[] {
  const list: unknown[] = []
  for (;;) {
    let c = position < end ? source.charCodeAt(position) : 0
    if (c <= 32 || c === 47) {
      position = skipWhitespace(source, position)
      if (position >= end) {
        throw jitoSyntaxError(source, position)
      }
      c = source.charCodeAt(position)
    }
    if (c === 93) {
      position++
      return list
    }
    list.push(parseValue(position))
  }
}

// A map whose keys are all strings is an object, and any other is a Map
function parseMap(): unknown {
  const start = position
  const seenLength = seen.length
  const object: Record<string, unknown> = {}
  for (;;) {
    let c = position < end ? source.charCodeAt(position) : 0
    if (c <= 32 || c === 47) {
      position = skipWhitespace(source, position)
      if (position >= end) {
        throw jitoSyntaxError(source, position)
      }
      c = source.charCodeAt(position)
    }
    if (c === 125) {
      position++
      return object
    }
    const key = parseValue(position)
    if (typeof key !== "string") {
      // Start again, as a Map this time
      position = start
      seen.length = seenLength
      return parseEntries()
    }
    skipSpace()
    const value = parseValue(position)
    if (key === "__proto__") {
      // An own property like any other, not the object's prototype
      Object.defineProperty(object, key, { value, writable: true, enumerable: true, configurable: true })
    } else {
      object[key] = value
    }
  }
}

function parseEntries(): Map<unknown, unknown> {
  const map = new Map<unknown, unknown>()
  for (;;) {
    skipSpace()
    if (position >= end) {
      throw jitoSyntaxError(source, position)
    }
    if (source.charCodeAt(position) === 125) {
      position++
      return map
    }
    const key = parseValue(position)
    skipSpace()
    map.set(key, parseValue(position))
  }
}

export function parseSignedB64(jito: string, start: number, end: number): number {
  // For numbers in the i32 range, we can use fast zigzag
  if (end - start <= 5) {
    const b64 = parseB64(jito, start, end)
    return (b64 >> 1) ^ -(b64 & 1)
  }
  // For numbers in the i52 range, we can still use zigzag
  if (end - start <= 8) {
    const b64 = parseB64(jito, start, end)
    return b64 % 2 === 0 ? b64 / 2 : -(b64 + 1) / 2
  }
  // Nine digits are 54 bits, so the number they're the signed form of is still exact
  if (end - start === 9) {
    splitSigned(jito, start, end)
    const size = signedHigh * PART + signedLow
    return signedNegative ? -size : size
  }
  // For numbers outside the i52 range, we need to use bigints
  return Number(parseSignedBigB64(jito, start, end))
}

// A signed integer of 6 to 10 digits, from splitSigned: its size in two parts of 30 bits
let signedNegative = false
let signedHigh = 0
let signedLow = 0

function splitSigned(jito: string, start: number, end: number) {
  let high = parseB64(jito, start, end - 5)
  let low = parseB64(jito, end - 5, end)
  // An odd number n is -(n + 1) / 2, and an even one n / 2
  signedNegative = (low & 1) === 1
  if (signedNegative && ++low === PART) {
    low = 0
    high++
  }
  signedHigh = high >> 1
  signedLow = (low >> 1) | ((high & 1) << 29)
}

// The size splitSigned found, in decimal
function decimalDigits(): string {
  // signedHigh * 2^30 is a * 2^45 + b * 2^30, and each power of two is so many billions and a remainder
  const a = signedHigh >> 15
  const b = signedHigh & 32767
  const rest = 372088832 * a + 73741824 * b + signedLow
  const carried = Math.floor(rest / 1e9)
  const billions = 35184 * a + b + carried
  const below = rest - carried * 1e9
  return billions === 0 ? `${below}` : `${billions}${`${below + 1e9}`.slice(1)}`
}

export function parseSignedBigB64(jito: string, start: number, end: number): bigint {
  const b64 = parseBigB64(jito, start, end)
  return b64 % 2n === 0n ? b64 / 2n : -(b64 + 1n) / 2n
}

export function decodeSignedB64(jito: string): number {
  return parseSignedB64(jito, 0, jito.length)
}

export function decodeSignedBigB64(jito: string): bigint {
  const num = parseBigB64(jito, 0, jito.length)
  return num % 2n === 0n ? num / 2n : -(num + 1n) / 2n
}

export function decodeBigB64(jito: string): bigint {
  return parseBigB64(jito, 0, jito.length)
}

export function decodeB64(jito: string): number {
  return parseB64(jito, 0, jito.length)
}

function jitoSyntaxError(jito: string, offset: number) {
  return new SyntaxError(`Invalid JSONito at offset ${offset}: ${JSON.stringify(jito.slice(offset, offset + 10))}`)
}

function toNumberMaybe(num: bigint) {
  if (num > Number.MAX_SAFE_INTEGER || num < Number.MIN_SAFE_INTEGER) {
    return num
  }
  return Number(num)
}

export function skipWhitespace(str: string, offset: number): number {
  const len = str.length
  let o = offset
  while (o < len) {
    const c = str.charCodeAt(o)
    // Skip whitespace
    if (c === 32 || c === 9 || c === 10 || c === 13) {
      o++
      continue
    }
    // Skip C style comments
    if (c === 47) {
      const next = str.charCodeAt(o + 1)
      if (next === 47) {
        o += 2
        while (o < len && str.charCodeAt(o) !== 10) {
          o++
        }
        o++
        continue
      }
      if (next === 42) {
        o += 2
        while (o < len && !(str.charCodeAt(o) === 42 && str.charCodeAt(o + 1) === 47)) {
          o++
        }
        o += 2
        continue
      }
    }
    break
  }
  // A comment that never ends runs to the end, not past it
  return o < len ? o : len
}

export function skipB64(str: string, offset: number): number {
  const len = str.length
  let o = offset
  while (o < len) {
    const c = str.charCodeAt(o)
    if (c > 127 || DIGIT[c] < 0) {
      break
    }
    o++
  }
  return o
}

function digitAt(jito: string, i: number): number {
  const c = jito.charCodeAt(i)
  const digit = c < 128 ? DIGIT[c] : -1
  if (digit < 0) {
    throw new Error(`Invalid base64 digit: ${jito[i]}`)
  }
  return digit
}

export function parseB64(jito: string, start: number, end: number): number {
  let num = 0
  for (let i = start; i < end; i++) {
    num = num * 64 + digitAt(jito, i)
  }
  return num
}

export function parseBigB64(jito: string, start: number, end: number): bigint {
  let num = 0n
  for (let i = start; i < end; i++) {
    num = num * 64n + BigInt(digitAt(jito, i))
  }
  return num
}
