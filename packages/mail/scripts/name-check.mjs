// Sends one email with difficult names through one provider, and says what to compare when it arrives. It asks for the key itself
// and writes nothing to disk. Bundled into one file with the adapters, from the root of the repository:
//   pnpm --filter "@openprim/mail^..." run build
//   pnpm exec esbuild packages/mail/scripts/name-check.mjs --bundle --platform=node --target=node22 --format=cjs --outfile=name-check.cjs
//   node name-check.cjs
import { makeBrevoAdapter } from '../src/brevo.ts'
import { encoded, quoted } from '../src/names.ts'
import { makePostmarkAdapter } from '../src/postmark.ts'
import { makeResendAdapter } from '../src/resend.ts'
import { makeSendGridAdapter } from '../src/sendgrid.ts'
import { makeSesAdapter } from '../src/ses.ts'

/** Quotes for a name in ASCII, encoded words for any other. */
const written = (raw) => encoded(quoted(raw))
/** The provider takes the name apart from the address, so it gets the name as it is. */
const apart = (raw) => raw
const KEY = { question: 'API key', hidden: true, pattern: /^[\x21-\x7e]{16,512}$/ }
const PROVIDERS = {
  resend: { label: 'Resend', form: written, asks: [KEY], make: ([apiKey], fetchImpl) => makeResendAdapter({ apiKey, fetchImpl }) },
  postmark: { label: 'Postmark', form: written, asks: [{ ...KEY, question: 'Server API token' }], make: ([serverToken]) => makePostmarkAdapter({ serverToken }) },
  ses: {
    label: 'Amazon SES',
    form: written,
    asks: [
      { question: 'Region, such as eu-west-1', pattern: /^[a-z]{2}(-[a-z]+)+-\d$/ },
      { question: 'Access key ID', pattern: /^[A-Z0-9]{16,128}$/ },
      { ...KEY, question: 'Secret access key' },
    ],
    make: ([region, accessKeyId, secretAccessKey]) => makeSesAdapter({ region, credentials: { accessKeyId, secretAccessKey } }),
  },
  brevo: { label: 'Brevo', form: apart, asks: [KEY], make: ([apiKey], fetchImpl) => makeBrevoAdapter({ apiKey, fetchImpl }) },
  sendgrid: { label: 'SendGrid', form: apart, asks: [KEY], make: ([apiKey], fetchImpl) => makeSendGridAdapter({ apiKey, fetchImpl }) },
}
/** The address in the second name must stay part of the name. Nothing can be delivered to .invalid. */
const NAMES = { from: 'Support @ Acme, Inc.', to: 'nobody@name.invalid, "Ada" \\ (Lovelace)', replyTo: 'לאבלייס, עדה 李' }
const ADDRESS = /^[\w.!#$%&'*+/=?^`{|}~-]+@[a-z0-9-]+(\.[a-z0-9-]+)+$/i

// Everything that is printed after the questions goes through `say`, which takes the keys out.
const secrets = []
const say = (text = '') => process.stdout.write(`${secrets.reduce((rest, secret) => rest.split(secret).join('[hidden]'), String(text))}\n`)

/** Asks in the terminal, which shows only what this function writes. So a key stays invisible, also when it is pasted. */
function openTerminal() {
  const { stdin, stdout } = process
  if (!stdin.isTTY || !stdout.isTTY) throw new Error('Run this in a terminal, without a pipe or a redirect')
  let typed = ''
  let wake = () => {}
  const receive = (chunk) => {
    // Leaves out arrow keys and the marks some terminals put around pasted text.
    typed += chunk.replace(/\x1b(\[[0-9;?]*[@-~]|O.)/g, '')
    wake()
  }
  const nextKey = async () => {
    while (typed === '') await new Promise((resolve) => { wake = resolve })
    const key = typed[0]
    typed = typed.slice(1)
    return key
  }
  stdin.setRawMode(true)
  stdin.setEncoding('utf8')
  stdin.on('data', receive)
  return {
    async ask({ question, pattern, hidden = false }) {
      const prompt = `${question}${hidden ? ' (stays invisible, press Enter after pasting)' : ''}: `
      stdout.write(prompt)
      let answer = ''
      for (;;) {
        const key = await nextKey()
        if (key === '\x03' || key === '\x04') {
          stdout.write('\n')
          process.exit(130)
        } else if (key === '\r' || key === '\n') {
          if (answer.trim() === '') continue
          stdout.write('\n')
          if (pattern.test(answer.trim())) return answer.trim()
          stdout.write(`That doesn't look right. Try again.\n${prompt}`)
          answer = ''
        } else if (key === '\x7f' || key === '\b') {
          if (answer !== '' && !hidden) stdout.write('\b \b')
          answer = answer.slice(0, -1)
        } else if (key >= ' ') {
          answer += key
          if (!hidden) stdout.write(key)
        }
      }
    },
    close() {
      typed = ''
      stdin.off('data', receive)
      stdin.setRawMode(false)
      stdin.pause()
    },
  }
}

async function questions() {
  const terminal = openTerminal()
  try {
    const provider = PROVIDERS[await terminal.ask({ question: `Provider (${Object.keys(PROVIDERS).join(', ')})`, pattern: new RegExp(`^(${Object.keys(PROVIDERS).join('|')})$`) })]
    const answers = []
    for (const ask of provider.asks) {
      const answer = await terminal.ask(ask)
      if (ask.hidden) secrets.push(answer)
      answers.push(answer)
    }
    const from = await terminal.ask({ question: `Sender's address, one that ${provider.label} lets you send from`, pattern: ADDRESS })
    const to = await terminal.ask({ question: 'Your own address, which gets the email', pattern: ADDRESS })
    const answer = await terminal.ask({ question: `Send one email through ${provider.label} from ${from} to ${to}? (yes or no)`, pattern: /^(yes|no)$/i })
    return { provider, answers, from, to, go: answer.toLowerCase() === 'yes' }
  } finally {
    terminal.close()
  }
}

/** The provider's own words about a refusal. */
function wordsOf({ cause }, answer) {
  if (answer) return answer
  return [cause?.name, cause?.message ?? cause?.body].filter(Boolean).join(': ')
}

async function run() {
  const { provider, answers, from, to, go } = await questions()
  if (!go) return say('Nothing was sent.')
  let answer = ''
  const fetchImpl = async (...request) => {
    const response = await fetch(...request)
    if (!response.ok) answer = await response.clone().text()
    return response
  }
  const compare = `From:     ${NAMES.from}\nTo:       ${NAMES.to}\nReply-To: ${NAMES.replyTo}`
  try {
    // Straight to the adapter, because mail.send() refuses the second name until every provider is known to keep it in one piece.
    const { id } = await provider.make(answers, fetchImpl).send({
      from: provider.form(`${NAMES.from} <${from}>`),
      to: provider.form(`${NAMES.to} <${to}>`),
      replyTo: provider.form(`${NAMES.replyTo} <${from}>`),
      subject: `Names through ${provider.label}`,
      text: `These names should be at the top of this email, letter for letter:\n\n${compare}\n`,
    })
    say(`\n${provider.label} took the email. Its ID is ${id}`)
  } catch (error) {
    // Without a status there was no answer, and the email may be on its way all the same.
    const refused = error.name === 'MailValidationError' || (error.status >= 400 && error.status < 500)
    throw new Error(`${refused ? `${provider.label} did not take the email` : 'The email may have gone out or not. Look in your inbox before you try again'}: ${error.message}\nWords of ${provider.label}: ${wordsOf(error, answer) || 'none'}`, { cause: error })
  }
  say(`
When it arrives, open the details next to the sender's name. The names have to be these, letter for letter:

${compare}

  1. No quote marks or backslashes more or fewer than above, and nothing like =?UTF-8?B?...?=
  2. One recipient, ${to}. The address nobody@name.invalid is part of the name.
  3. In the log of ${provider.label}, one email to one recipient.

If something is different, open the original of the email ("Show original" in Gmail) and copy its lines From, To and Reply-To.`)
}

async function main() {
  try {
    if (Number(process.versions.node.split('.')[0]) < 22) throw new Error(`This needs Node 22 or newer, and this is Node ${process.versions.node}`)
    if (process.argv.length > 2) throw new Error('Start it without anything after the file name. It asks for the key itself')
    if (process.env.NODE_TLS_REJECT_UNAUTHORIZED === '0') throw new Error('Unset NODE_TLS_REJECT_UNAUTHORIZED first. With it, nobody checks who answers')
    await run()
  } catch (error) {
    say(`\nNAME CHECK FAIL: ${error.message}`)
    process.exitCode = 1
  }
}
main()
