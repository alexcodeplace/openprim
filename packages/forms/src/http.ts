import { flag, handleCalls, maybe, number, object, openWrite, orNull, read, refusal, text, write, type CallOptions, type Reads } from '@openprim/util/calls'
import { readBoundedBytes } from '@openprim/util/outbound-fetch'
import type { VisitorLimit } from '@openprim/util/rate-limit'
import { pageBefore } from './page-before.js'
import { backWithErrors, receiveForm } from './receive.js'
import { createDbSubmissionStore, deleteSubmission, getSubmission, listSubmissions, type DeleteSubmissionOptions, type FormsDb } from './store.js'
import type { FieldError, FormDef, StoredSubmission } from './types.js'
import { toRecord, typedValues } from './validate.js'

interface Intake {
  /** The forms that visitors can send to this address. */
  forms: readonly FormDef[]
  /** The secret you gave `formToken`. */
  secret: string
  /** From `limitVisitors`. It is asked before a message is saved, because anybody can send one. */
  visitorLimit: VisitorLimit
  /** The page that says thanks, such as `/thanks`. A visitor without JavaScript goes there. When something is wrong, they go back to the form. */
  thanks: string
  /** The visitor's address, if you want it saved. Only you know which header of your host can be trusted. */
  getIp?(request: Request): string | null | undefined
  /** Hears of every message that is saved, for example to send an email. Look at `spam` first. One that was sent twice from the same page counts once. */
  onMessage?(message: StoredSubmission): void | Promise<void>
}

/** Without `forms`, the address is only for the people who read the messages. */
export type HandleFormsOptions = CallOptions & DeleteSubmissionOptions & { db: FormsDb } & (Intake | { [Name in keyof Intake]?: undefined })

const TEXTS = {
  FORM_NOT_FOUND: 'This form is not there any more.',
  FORMS_INVALID_CURSOR: 'This page of the list is not there. Please load it again.',
}

/** The longest message that fits, from a page and from `httpForms`. */
const MAX_BYTES = 1024 * 1024

const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i
const messageId: Reads<string> = (value, field) => {
  if (typeof value !== 'string' || !UUID.test(value)) throw refusal('INVALID_INPUT', 422, field)
  return value
}

/**
 * The server side of your forms, at one address. `httpForms` of `@openprim/forms-react` speaks to it, and without JavaScript the browser
 * sends the form here itself. Visitors can only send, so let `actor` give null for them. Reading needs the right `forms.read`, and deleting
 * `forms.delete`.
 */
export async function handleForms(request: Request, options: HandleFormsOptions): Promise<Response> {
  const { db, onChange } = options
  if (options.forms && typeof options.visitorLimit?.check !== 'function') throw new TypeError('forms need a visitorLimit')
  if (options.forms && !options.thanks) throw new TypeError('forms need the address of a page that says thanks')

  const page = await sentByPage(request)
  const response = await handleCalls(page ? asCall(request, page) : request, { ...options, texts: { ...TEXTS, ...options.texts } }, {
    list: read({ formId: text, limit: maybe(number), cursor: maybe(orNull(text)), includeSpam: maybe(flag) }, ({ formId, limit, ...query }, actor) =>
      listSubmissions(db, actor, formId, { ...query, limit: limit === undefined ? undefined : Math.trunc(limit) })),
    get: read({ formId: text, id: messageId }, ({ formId, id }, actor) => getSubmission(db, actor, formId, id)),
    delete: write({ formId: text, id: messageId }, ({ formId, id }, actor) => deleteSubmission(db, actor, formId, id, { onChange })),
    submit: openWrite({ formId: text, data: object }, async ({ formId, data }) => {
      if (!options.forms) throw refusal('NOT_OFFERED', 404)
      const form = options.forms.find(({ id }) => id === formId)
      if (!form) throw refusal('FORM_NOT_FOUND', 404)
      await options.visitorLimit.check(request, 'form')

      const headers = new Headers({ 'content-type': 'application/json' })
      for (const name of ['user-agent', 'referer']) {
        const value = request.headers.get(name)
        if (value !== null) headers.set(name, value)
      }
      const sent = new Request(request.url, { method: 'POST', headers, body: JSON.stringify(data) })
      const result = await receiveForm(sent, { form, store: createDbSubmissionStore(db), secret: options.secret, ip: options.getIp?.(request) ?? undefined })
      if (!result.ok) return { ok: false, errors: result.errors }
      if (!result.repeated) {
        try {
          await options.onMessage?.(result.value)
        } catch (error) {
          // The message is saved, and the visitor should not send it again.
          (options.report ?? console.error)(error)
        }
      }
      return { ok: true, id: result.value.id }
    }),
    // Nothing is left of a page's form that was too long, so that it is refused for that.
  }, { maxBytes: page?.tooBig ? 0 : MAX_BYTES })
  return page ? toPage(request, page, response, options) : response
}

interface SentByPage { formId: unknown; data: Record<string, unknown>; tooBig?: boolean }

/** What a browser sends itself, without JavaScript. Null for a call of `httpForms`. */
async function sentByPage(request: Request): Promise<SentByPage | null> {
  const type = request.headers.get('content-type') ?? ''
  if (request.method !== 'POST' || !/^(?:application\/x-www-form-urlencoded|multipart\/form-data)\s*(?:;|$)/i.test(type)) return null
  try {
    const body = await readBoundedBytes(new Response(request.body), { maxBytes: MAX_BYTES })
    const { _form: formId, ...data } = toRecord(await new Response(body, { headers: { 'content-type': type } }).formData())
    return { formId, data }
  } catch (error) {
    // Too long, cut off or broken. Without a form it is refused below.
    return { formId: undefined, data: {}, tooBig: (error as { code?: unknown } | null)?.code === 'too_large' }
  }
}

/** The same as a call, so that everything is checked in one place. */
function asCall(request: Request, { formId, data }: SentByPage): Request {
  const url = new URL(request.url), headers = new Headers(request.headers)
  url.searchParams.set('call', 'submit')
  headers.set('content-type', 'application/json')
  headers.delete('content-length')
  return new Request(url, { method: 'POST', headers, body: JSON.stringify({ formId, data }) })
}

/** Without JavaScript nobody reads an answer, so the browser goes to a page: to the thanks, or back to the form with what was wrong. */
async function toPage(request: Request, { formId, data }: SentByPage, response: Response, { forms = [], thanks, origin }: HandleFormsOptions): Promise<Response> {
  // It came from another website, and that one gets nothing.
  if (response.status === 403) return response
  const { submit, error } = await response.json() as { submit?: { ok: boolean; errors?: FieldError[] }; error?: { message: string } }
  const form = forms.find(({ id }) => id === formId)
  const page = submit?.ok && thanks
    ? new Response(null, { status: 303, headers: { location: thanks } })
    // Behind a proxy, the address of the request is not the one that the browser knows.
    : backWithErrors(request, {
      form: form?.id,
      errors: submit?.errors ?? [{ field: '', code: 'type', message: error?.message ?? '' }],
      values: form ? typedValues(form, data) : {},
    }, pageBefore(request, [origin].flat().map((each) => new URL(each).origin)))
  for (const cookie of response.headers.getSetCookie()) page.headers.append('set-cookie', cookie)
  return page
}
