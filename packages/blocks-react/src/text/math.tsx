import type { Attributes } from '@openprim/blocks'
import { Field, Textarea } from '@openprim/ui-primitives'
import { useEffect, useRef, useState, type ComponentType } from 'react'
import { parse } from '../document/parse'
import { textAt, useTyping } from '../parts'
import type { BlockViewProps } from '../types'
import type { TextBlockTexts } from './texts'

type Reader = (typeof import('temml'))['default']
let reader: Reader | undefined

/** The reader of formulas is large, so it only comes when there is one. */
async function loadReader(): Promise<void> {
  try {
    reader ??= (await import('temml')).default
  } catch {
    // Nothing is drawn, and it is asked for again with the next formula.
  }
}

/**
 * A few hundred letters that define commands can become millions, and they would be drawn as soon as somebody opens the
 * text. `\\` is a new line, and the letters behind it are no command.
 */
const definesCommands = (latex: string): boolean => (
  /\\(?:[egx]?def|let|futurelet|(?:re)?newcommand|providecommand)(?![a-z@])/i.test(latex.replaceAll('\\\\', ' '))
)

/** The formula as elements, or nothing for an empty one. `null` when the LaTeX is not complete or defines commands, or its reader is not there. */
function draw(latex: string): HTMLElement | null {
  const drawn = document.createElement('div')
  if (!latex.trim()) return drawn
  if (!reader || definesCommands(latex)) return null
  try {
    // Commands that bring pictures, classes, styles or data are an error without `trust`. Everything that somebody typed
    // comes escaped. `render` would need elements of formulas with a `style`, which not every DOM has.
    drawn.append(parse(reader.renderToString(latex, { displayMode: true, annotate: true, throwOnError: true, trust: false })))
    return drawn.querySelector('math') ? drawn : null
  } catch {
    return null
  }
}

const MATHML = 'http://www.w3.org/1998/Math/MathML'

/** What WordPress saves for a formula that it cannot draw: only what somebody typed. */
function undrawn(latex: string): string {
  const [semantics, annotation] = [document.createElementNS(MATHML, 'semantics'), document.createElementNS(MATHML, 'annotation')]
  annotation.setAttribute('encoding', 'application/x-tex')
  annotation.textContent = latex
  semantics.append(annotation)
  return semantics.outerHTML
}

/** A formula, and the LaTeX that it is made of. */
export const mathView = (words: TextBlockTexts): ComponentType<BlockViewProps> => function MathView({ values, setValues, readOnly, selected, editor, position }) {
  const latex = textAt(values, 'latex')
  const hasOther = !latex && textAt(values, 'mathML') !== ''
  const typing = useTyping(latex)
  const { shown } = typing
  const [isBroken, setBroken] = useState(false)
  const [isTyping, setTyping] = useState(false)
  const drawing = useRef<HTMLDivElement>(null)

  useEffect(() => {
    let isLatest = true
    const show = async () => {
      if (shown.trim()) await loadReader()
      if (!isLatest) return
      const drawn = draw(shown)
      setBroken(drawn === null)
      // A label becomes an `id`, which could be one of the page around the editor.
      drawn?.querySelectorAll('[id]').forEach((element) => element.removeAttribute('id'))
      if (drawn) drawing.current?.replaceChildren(...drawn.childNodes)
    }
    void show()
    return () => { isLatest = false }
  }, [shown])

  const save = (typed: string) => {
    const drawn = draw(typed)
    const mathML = drawn ? drawn.querySelector('math')?.innerHTML : undrawn(typed)
    setValues({ latex: mathML ? typed : undefined, mathML })
  }
  const change = async (typed: string) => {
    typing.type(typed)
    typing.save(() => save(typed))
    if (reader || !typed.trim()) return
    // The words are safe already, and the drawing follows, unless the block has others by then.
    await loadReader()
    const at = position()
    const now = at === undefined ? null : editor.state.doc.nodeAt(at)
    if (now && textAt(now.attrs.values as Attributes, 'latex') === typed) typing.save(() => save(typed), false)
  }

  return (
    <div className="blocks-math">
      <div ref={drawing} />
      {!readOnly && (selected || isTyping || isBroken || !shown.trim()) ? (
        <Field label={words.latex} hint={hasOther ? words.noLatex : words.latexHint} {...(isBroken ? { error: words.latexError } : {})}>
          <Textarea data-saves-letters="" dir="ltr" rows={2} spellCheck={false} value={shown} onValueChange={(typed) => void change(typed)} onFocus={() => setTyping(true)} onBlur={() => { setTyping(false); typing.end() }} />
        </Field>
      ) : null}
    </div>
  )
}