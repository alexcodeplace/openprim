import { hmacSign, hmacVerify } from '@openprim/util/crypto'
import { issueRenderToken } from './antispam.js'
import { recordSubmission, type SubmissionStore } from './store.js'
import { isFieldError, type FieldError, type FormDef, type StoredSubmission } from './types.js'
import { toRecord } from './validate.js'

const TOKEN_FIELD = '_renderToken'
const KEY_FIELD = '_key'
const BACK_COOKIE = 'form_back'
/** Browsers keep about four thousand bytes per cookie. */
const BACK_LENGTH = 3_800

/** The hidden fields of a form, by name. Write them into the form when you render it. */
export async function formToken(form: Pick<FormDef, 'id'>, secret: string, now = Date.now()): Promise<Record<string, string>> {
  const id = crypto.randomUUID()
  return {
    [TOKEN_FIELD]: await issueRenderToken(secret, now),
    [KEY_FIELD]: `${id}.${await hmacSign(`${form.id}:${id}`, secret)}`,
  }
}

export interface ReceiveFormOptions {
  form: FormDef
  store: SubmissionStore
  /** The secret you gave `formToken`. */
  secret: string
  /** The visitor's address. Only you know which header of your host can be trusted. */
  ip?: string
  /** The answer of the captcha, when the form has a `challenge`. */
  challengeToken?: string
  now?: number
}

export type FormValues = Record<string, string | string[]>
export interface FormBack { errors: FieldError[]; values: FormValues }
export type ReceivedForm =
  /** `repeated`: this message was saved before, for example because of a double click. Do not send your emails again. */
  | { ok: true; value: StoredSubmission; repeated: boolean }
  | ({ ok: false } & FormBack)

/** Reads a form from a request, checks it and saves it. Limit the size of the request body in your server. */
export async function receiveForm(request: Request, options: ReceiveFormOptions): Promise<ReceivedForm> {
  const { form, store, secret, ip, challengeToken, now = Date.now() } = options
  const raw = await readBody(request)
  if (!raw) return { ok: false, errors: [{ field: '', code: 'type', message: 'the request does not hold a form' }], values: {} }

  const record = toRecord(raw)
  const text = (name: string) => (typeof record[name] === 'string' ? record[name] : undefined)
  const result = await recordSubmission({
    form, raw, store,
    id: await submissionId(form, secret, text(KEY_FIELD)),
    antispam: {
      secret, now, ip, challengeToken, renderToken: text(TOKEN_FIELD),
      userAgent: request.headers.get('user-agent') ?? undefined,
      ref: request.headers.get('referer') ?? undefined,
    },
  })
  if (!result.ok) return { ok: false, errors: result.error, values: typedValues(form, record) }
  const { repeated = false, ...value } = result.value
  return { ok: true, value, repeated }
}

async function readBody(request: Request): Promise<Record<string, unknown> | FormData | undefined> {
  try {
    if (!request.headers.get('content-type')?.toLowerCase().startsWith('application/json')) return await request.formData()
    const body: unknown = await request.json()
    return typeof body === 'object' && body !== null && !Array.isArray(body) ? body as Record<string, unknown> : undefined
  } catch {
    return undefined
  }
}

/** The signature keeps a visitor from naming the message of somebody else. */
async function submissionId(form: FormDef, secret: string, key: string | undefined): Promise<string | undefined> {
  const [id, signature] = key?.split('.') ?? []
  return id && signature && await hmacVerify(`${form.id}:${id}`, secret, signature) ? id : undefined
}

function typedValues(form: FormDef, record: Record<string, unknown>): FormValues {
  const values: FormValues = {}
  for (const { name } of form.fields) {
    const value = Object.hasOwn(record, name) ? record[name] : undefined
    if (typeof value === 'string') values[name] = value
    else if (Array.isArray(value)) values[name] = value.filter((each) => typeof each === 'string')
  }
  return values
}

/**
 * For forms without JavaScript: sends the visitor back to the form, where `readBack` gives what they typed and what was wrong.
 * Without `to` it goes back to the page they came from. What they typed is in a cookie for five minutes. A text that is too
 * long for a cookie is left out.
 */
export function backWithErrors(request: Request, { errors, values }: FormBack, to?: string): Response {
  const kept = { ...values }
  let cookie = encodeBack({ errors, values: kept })
  while (cookie.length > BACK_LENGTH && Object.keys(kept).length > 0) {
    const [longest] = Object.entries(kept).sort(([, a], [, b]) => String(b).length - String(a).length)
    delete kept[longest![0]]
    cookie = encodeBack({ errors, values: kept })
  }
  return new Response(null, { status: 303, headers: { location: to ?? pageBefore(request), 'set-cookie': backCookie(request, cookie, 300) } })
}

/** What `backWithErrors` sent back, or null. Send `clearCookie` as a Set-Cookie header, so that it shows once. */
export function readBack(request: Request): (FormBack & { clearCookie: string }) | null {
  const cookie = request.headers.get('cookie')?.match(new RegExp(`(?:^|;\\s*)${BACK_COOKIE}=([^;]+)`))?.[1]
  if (!cookie) return null
  try {
    const { errors, values } = JSON.parse(decodeURIComponent(cookie)) as FormBack
    const isText = (value: unknown) => typeof value === 'string' || (Array.isArray(value) && value.every((each) => typeof each === 'string'))
    if (!Array.isArray(errors) || !errors.every(isFieldError) || typeof values !== 'object' || !Object.values(values).every(isText)) return null
    return { errors, values, clearCookie: backCookie(request, '', 0) }
  } catch {
    return null
  }
}

const encodeBack = (back: FormBack) => encodeURIComponent(JSON.stringify(back))

function backCookie(request: Request, value: string, seconds: number): string {
  const secure = new URL(request.url).protocol === 'https:' ? '; Secure' : ''
  return `${BACK_COOKIE}=${value}; Path=/; Max-Age=${seconds}; HttpOnly; SameSite=Lax${secure}`
}

/** Only a page of this site, because anybody can link here. */
function pageBefore(request: Request): string {
  try {
    const page = new URL(request.headers.get('referer') ?? '')
    // One slash at the start: with two, the browser would read the path as the name of another site.
    return page.origin === new URL(request.url).origin ? page.pathname.replace(/^\/+/, '/') + page.search : '/'
  } catch {
    return '/'
  }
}
