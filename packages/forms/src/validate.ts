import type { CleanSubmission, FieldDef, FieldError, FormDef, Result, SubmissionValue } from './types.js'

/** Finds the first dot in one pass, so that a very long address is checked fast too. */
const EMAIL_RE = /^[^\s@]+@[^\s@][^\s@.]*\.[^\s@]+$/
const TEL_RE = /^[+()\-\s\d]{3,}$/

/**
 * Default per-field stored-string ceiling — the payload-size DoS floor when a field omits an
 * explicit `max`. The module PERSISTS validated values, so an unbounded declared field is a
 * storage-amplification vector the module can and does bound (defense-in-depth). The host still
 * caps request-body bytes (parse-time); this caps what gets STORED. Generous (100k chars) so no
 * realistic free-text submission is rejected; an adopter sets an explicit `max` to tighten it.
 */
const DEFAULT_MAX_TEXT = 100_000

/** FormData→Record for the anti-spam honeypot check. Multi-value keys collapse to arrays. */
function isWebUrl(value: string): boolean {
  try {
    const { protocol } = new URL(value)
    return protocol === 'http:' || protocol === 'https:'
  } catch {
    return false
  }
}

export function toRecord(raw: Record<string, unknown> | FormData): Record<string, unknown> {
  if (typeof FormData !== 'undefined' && raw instanceof FormData) {
    const out: Record<string, unknown> = {}
    for (const key of new Set(raw.keys())) {
      const all = raw.getAll(key)
      out[key] = all.length > 1 ? all.map(String) : all[0]
    }
    return out
  }
  return raw as Record<string, unknown>
}

function readField(
  raw: Record<string, unknown> | FormData,
  name: string,
  multi: boolean,
): { present: boolean; value: unknown } {
  if (typeof FormData !== 'undefined' && raw instanceof FormData) {
    if (!raw.has(name)) return { present: false, value: undefined }
    if (multi) return { present: true, value: raw.getAll(name).map(String) }
    const v = raw.get(name)
    return { present: true, value: v === null ? undefined : v }
  }
  const rec = raw as Record<string, unknown>
  // own-property only — never inherit __proto__ etc.
  if (!Object.prototype.hasOwnProperty.call(rec, name)) return { present: false, value: undefined }
  return { present: true, value: rec[name] }
}

/** False for a file and for any other object: a field keeps text, a number, yes or no, or a list of these. */
export function isFieldValue(value: unknown): boolean {
  if (Array.isArray(value)) return value.every((item) => typeof item !== 'object' || item === null)
  return typeof value !== 'object' || value === null || value instanceof Date
}

type Coerced = { value: SubmissionValue } | { error: FieldError['code']; message: string }

function checkPattern(f: FieldDef, s: string): { error: 'pattern'; message: string } | null {
  if (f.pattern === undefined) return null
  let re: RegExp
  try {
    re = new RegExp(f.pattern)
  } catch {
    return null // a bad pattern source is caught by defineForm; do not fail a submission on it
  }
  if (!re.test(s)) return { error: 'pattern', message: `${f.name} does not match the required pattern` }
  return null
}

/** `min` and `max` count characters. Runs before a pattern, so that no regex sees an unbounded text. */
function checkLength(f: FieldDef, s: string): { error: 'min' | 'max'; message: string } | null {
  const max = f.max ?? DEFAULT_MAX_TEXT
  if (f.min !== undefined && s.length < f.min) return { error: 'min', message: `${f.name} must be at least ${f.min} characters` }
  if (s.length > max) return { error: 'max', message: `${f.name} must be at most ${max} characters` }
  return null
}

function coerceField(f: FieldDef, value: unknown): Coerced {
  switch (f.type) {
    case 'number': {
      const n = typeof value === 'number' ? value : Number(String(value).trim() || NaN)
      if (!Number.isFinite(n)) return { error: 'type', message: `${f.name} must be a number` }
      if (f.min !== undefined && n < f.min) return { error: 'min', message: `${f.name} must be >= ${f.min}` }
      if (f.max !== undefined && n > f.max) return { error: 'max', message: `${f.name} must be <= ${f.max}` }
      return { value: n }
    }
    case 'multiselect': {
      const arr = (Array.isArray(value) ? value : [value]).map(String)
      const allowed = new Set((f.options ?? []).map((o) => o.value))
      for (const v of arr) {
        // never echo raw input back: report the field, not the attacker's value
        if (!allowed.has(v)) return { error: 'option', message: `${f.name} contains a value that is not an allowed option` }
      }
      if (f.min !== undefined && arr.length < f.min) return { error: 'min', message: `${f.name} requires at least ${f.min}` }
      // count cap: explicit max, else the number of declared options (multiselect is set-semantics —
      // you cannot legitimately select more distinct values than exist; bounds a repeat-flood DoS).
      const maxCount = f.max ?? (f.options?.length ?? 0)
      if (arr.length > maxCount) return { error: 'max', message: `${f.name} allows at most ${maxCount}` }
      return { value: arr }
    }
    case 'select':
    case 'radio': {
      const s = String(value)
      const allowed = new Set((f.options ?? []).map((o) => o.value))
      // never echo raw input back: report the field, not the attacker's value
      if (!allowed.has(s)) return { error: 'option', message: `${f.name} is not an allowed option` }
      return { value: s }
    }
    case 'email': {
      const s = String(value).trim()
      const length = checkLength(f, s)
      if (length) return length
      if (!EMAIL_RE.test(s)) return { error: 'type', message: `${f.name} must be a valid email` }
      return checkPattern(f, s) ?? { value: s }
    }
    case 'url': {
      const s = String(value).trim()
      const length = checkLength(f, s)
      if (length) return length
      // Staff open submitted links, so only web addresses are accepted.
      if (!isWebUrl(s)) return { error: 'type', message: `${f.name} must be a valid URL` }
      return checkPattern(f, s) ?? { value: s }
    }
    case 'tel': {
      const s = String(value).trim()
      const length = checkLength(f, s)
      if (length) return length
      if (!TEL_RE.test(s)) return { error: 'type', message: `${f.name} must be a valid phone number` }
      return checkPattern(f, s) ?? { value: s }
    }
    case 'date': {
      const s = String(value).trim()
      if (s.length > DEFAULT_MAX_TEXT) return { error: 'max', message: `${f.name} is too long` }
      if (Number.isNaN(Date.parse(s))) return { error: 'type', message: `${f.name} must be a valid date` }
      return checkPattern(f, s) ?? { value: s }
    }
    case 'text':
    case 'textarea':
    case 'hidden':
    default: {
      const s = String(value)
      return checkLength(f, s) ?? checkPattern(f, s) ?? { value: s }
    }
  }
}

/**
 * HARD FLOOR. Validate + coerce an untrusted submission against a form.
 * Drops undeclared keys (only declared fields appear in the result), enforces
 * required/min/max/pattern/options, returns typed FieldError[] on failure.
 */
export function validateSubmission(
  form: FormDef,
  raw: Record<string, unknown> | FormData,
): Result<CleanSubmission, FieldError[]> {
  const errors: FieldError[] = []
  const clean: CleanSubmission = {}

  for (const f of form.fields) {
    // checkbox: presence-based boolean, always included
    if (f.type === 'checkbox') {
      const { present, value } = readField(raw, f.name, false)
      const checked = present && value !== false && value !== '' && value !== 'false' && value != null
      if (f.required && !checked) {
        errors.push({ field: f.name, code: 'required', message: `${f.name} is required` })
        continue
      }
      clean[f.name] = checked
      continue
    }

    const multi = f.type === 'multiselect'
    const { present, value } = readField(raw, f.name, multi)
    const isEmpty =
      !present ||
      value === undefined ||
      value === null ||
      value === '' ||
      (Array.isArray(value) && value.length === 0) ||
      (value instanceof Blob && value.size === 0) // a file input that nobody used

    if (isEmpty) {
      if (f.required) {
        errors.push({ field: f.name, code: 'required', message: `${f.name} is required` })
      } else if (f.default !== undefined) {
        clean[f.name] = f.default as SubmissionValue
      }
      // optional + absent => omitted from the clean record
      continue
    }

    if (!isFieldValue(value)) {
      errors.push({ field: f.name, code: 'type', message: `${f.name} must not be a file or an object` })
      continue
    }

    const res = coerceField(f, value)
    if ('error' in res) errors.push({ field: f.name, code: res.error, message: res.message })
    else clean[f.name] = res.value
  }

  if (errors.length > 0) return { ok: false, error: errors }
  return { ok: true, value: clean }
}

/** What somebody typed into the fields of the form, to show it again. */
export function typedValues(form: FormDef, record: Record<string, unknown>): Record<string, string | string[]> {
  const values: Record<string, string | string[]> = {}
  for (const { name } of form.fields) {
    const value = Object.hasOwn(record, name) ? record[name] : undefined
    if (typeof value === 'string') values[name] = value
    else if (Array.isArray(value)) values[name] = value.filter((each) => typeof each === 'string')
  }
  return values
}
