import { flag, handleCalls, maybe, number, object, openWrite, orNull, read, refusal, text, write, type CallOptions, type Reads } from '@openprim/util/calls'
import type { VisitorLimit } from '@openprim/util/rate-limit'
import { receiveForm } from './receive.js'
import { createDbSubmissionStore, deleteSubmission, getSubmission, listSubmissions, type DeleteSubmissionOptions, type FormsDb } from './store.js'
import type { FormDef, StoredSubmission } from './types.js'

interface Intake {
  /** The forms that visitors can send to this address. */
  forms: readonly FormDef[]
  /** The secret you gave `formToken`. */
  secret: string
  /** From `limitVisitors`. It is asked before a message is read, because anybody can send one. */
  visitorLimit: VisitorLimit
  /** The visitor's address, if you want it saved. Only you know which header of your host can be trusted. */
  getIp?(request: Request): string | null | undefined
  /** Hears of every message that is saved, for example to send an email. Look at `spam` first. One that was sent twice with the same `_key` counts once. */
  onMessage?(message: StoredSubmission): void | Promise<void>
}

/** Without `forms`, the address is only for the people who read the messages. */
export type HandleFormsOptions = CallOptions & DeleteSubmissionOptions & { db: FormsDb } & (Intake | { [Name in keyof Intake]?: undefined })

const TEXTS = {
  FORM_NOT_FOUND: 'This form is not there any more.',
  FORMS_INVALID_CURSOR: 'This page of the list is not there. Please load it again.',
}

const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i
const messageId: Reads<string> = (value, field) => {
  if (typeof value !== 'string' || !UUID.test(value)) throw refusal('INVALID_INPUT', 422, field)
  return value
}

/**
 * The server side of your forms, at one address. `httpForms` of `@openprim/forms-react` speaks to it. Visitors can only `submit`, so let
 * `actor` give null for them. Reading needs the right `forms.read`, and deleting `forms.delete`.
 */
export async function handleForms(request: Request, options: HandleFormsOptions): Promise<Response> {
  const { db, onChange } = options
  if (options.forms && typeof options.visitorLimit?.check !== 'function') throw new TypeError('forms need a visitorLimit')

  return handleCalls(request, { ...options, texts: { ...TEXTS, ...options.texts } }, {
    list: read({ formId: text, limit: maybe(number), cursor: maybe(orNull(text)), includeSpam: maybe(flag) }, ({ formId, limit, ...query }, actor) =>
      listSubmissions(db, actor, formId, { ...query, limit: limit === undefined ? undefined : Math.trunc(limit) })),
    get: read({ formId: text, id: messageId }, ({ formId, id }, actor) => getSubmission(db, actor, formId, id)),
    delete: write({ formId: text, id: messageId }, ({ formId, id }, actor) => deleteSubmission(db, actor, formId, id, { onChange })),
    submit: openWrite({ formId: text, data: object, renderToken: maybe(text), challengeToken: maybe(text) }, async ({ formId, data, renderToken, challengeToken }) => {
      if (!options.forms) throw refusal('NOT_OFFERED', 404)
      const form = options.forms.find(({ id }) => id === formId)
      if (!form) throw refusal('FORM_NOT_FOUND', 404)
      await options.visitorLimit.check(request, 'form')

      const headers = new Headers({ 'content-type': 'application/json' })
      for (const name of ['user-agent', 'referer']) {
        const value = request.headers.get(name)
        if (value !== null) headers.set(name, value)
      }
      const sent = new Request(request.url, { method: 'POST', headers, body: JSON.stringify(renderToken === undefined ? data : { ...data, _renderToken: renderToken }) })
      const result = await receiveForm(sent, { form, store: createDbSubmissionStore(db), secret: options.secret, ip: options.getIp?.(request) ?? undefined, challengeToken })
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
  })
}
