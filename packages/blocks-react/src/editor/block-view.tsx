import { NodeViewContent, NodeViewWrapper, ReactNodeViewRenderer, type NodeViewProps } from '@tiptap/react'
import type { NodeViewRenderer } from '@tiptap/core'
import type { Attributes, Block } from '@openprim/blocks'
import type { Node as DocumentNode } from '@tiptap/pm/model'
import { closedBlock } from '../document/closed'
import type { BlockViews } from '../document/schema'
import { asStyle, shownSupports } from '../supports/shown'
import type { EditorBlock } from '../types'
import { asHtml, brokenBlock, repaired } from '../editing/repair'
import * as actions from './actions'
import { useShell, type Shell } from './shell'
import { SYNCED, titleOf } from './titles'

/** The name can come from the content, and must not make a script or a frame. */
const TAGS = new Set('a address article aside blockquote dd details div dl dt figcaption figure footer h1 h2 h3 h4 h5 h6 header hgroup li main nav ol p pre section span summary ul'.split(' '))

/** A block that shows only its fields and children. No React, because a long text has hundreds of them. */
function plainView(block: EditorBlock, shell: () => Shell): NodeViewRenderer {
  const { type, element = () => 'div' } = block
  const hasContent = type.fields.length > 0 || type.children !== undefined
  const tagFor = (values: Attributes) => {
    const name = element(values)
    return TAGS.has(name) ? name : 'div'
  }
  return ({ node }) => {
    const valuesOf = (one: DocumentNode) => shell().texts.valuesOf(one)
    const tag = tagFor(valuesOf(node))
    const dom = document.createElement(tag)
    dom.dataset.block = type.name
    // The list is the part in it that holds the items.
    if (tag === 'ul' || tag === 'ol') dom.setAttribute('role', 'presentation')
    if (!hasContent) dom.textContent = titleOf(node, shell().texts, shell().words)
    let classes: readonly string[] = []
    let shown: Readonly<Record<string, string>> = {}
    const dress = (values: Attributes) => {
      const { className, styles } = shownSupports(type, values)
      // Others put classes and styles on it, too, such as the one for a selected block and its width in a row.
      dom.classList.remove(...classes)
      classes = className.split(' ').filter(Boolean)
      dom.classList.add(...classes)
      for (const name of Object.keys(shown)) dom.style.removeProperty(name)
      shown = styles
      for (const [name, value] of Object.entries(styles)) dom.style.setProperty(name, value)
    }
    dress(valuesOf(node))
    return {
      dom,
      ...(hasContent ? { contentDOM: dom } : {}),
      update(next) {
        if (next.type !== node.type || tagFor(valuesOf(next)) !== tag) return false
        dress(valuesOf(next))
        return true
      },
    }
  }
}

function frameOf(block: EditorBlock, View: NonNullable<EditorBlock['View']>) {
  const { type, drawsItself = [] } = block
  const drawn = { supports: type.supports.filter((support) => !drawsItself.includes(support)) }
  const hasContent = type.fields.length > 0 || type.children !== undefined
  return function BlockFrame({ editor, node, selected, getPos }: NodeViewProps) {
    const { texts, host, readOnly } = useShell()
    const values = texts.valuesOf(node)
    const { className, styles } = shownSupports(drawn, values)
    return (
      <NodeViewWrapper data-block={type.name} className={className} style={asStyle(styles)}>
        <View
          values={values}
          setValues={(change) => {
            const position = getPos()
            if (position !== undefined) actions.setValues(editor, position, change)
          }}
          host={host}
          readOnly={readOnly}
          editor={editor}
          selected={selected}
          position={getPos}
          content={hasContent ? <NodeViewContent /> : null}
        />
      </NodeViewWrapper>
    )
  }
}

/** The frame of a block that the editor cannot open, with what can be done about it. */
const closedView = (shell: () => Shell): NodeViewRenderer => ({ node, editor, getPos }) => {
  const { texts, words, readOnly, host } = shell()
  const block = closedBlock(node)
  const broken = brokenBlock(node, texts)
  const [name, dom, title, hint] = [titleOf(node, texts, words), document.createElement('div'), document.createElement('strong'), document.createElement('span')]
  dom.dataset.closed = ''
  title.textContent = block.name === SYNCED ? name : broken ? words.brokenBlock(name) : words.closedBlock(name)
  hint.textContent = broken ? words.brokenHint : words.closedHint
  dom.append(title, hint)
  if (readOnly) return { dom }

  const buttons = document.createElement('div')
  const button = (label: string, act: (now: Shell, position: number) => void) => {
    const made = document.createElement('button')
    made.type = 'button'
    made.textContent = label
    made.addEventListener('mousedown', (event) => event.preventDefault())
    made.addEventListener('click', () => {
      const position = getPos()
      if (position !== undefined && !shell().readOnly) act(shell(), position)
    })
    buttons.append(made)
  }
  const put = (label: string, made: Block | null) => { if (made) button(label, (now, position) => actions.replaceClosed(editor, now, position, made)) }
  if (broken) {
    put(words.repair, repaired(block, texts))
    button(words.compare, (now, position) => now.openDialog({ kind: 'compare', position }))
  }
  if (block.name === SYNCED && host.patterns) {
    button(words.detachPattern, (now, position) => {
      actions.selectAt(editor, now, position)
      void actions.detach(editor, now)
    })
  }
  if (broken || block.name === null) button(words.makeBlocks, (now, position) => actions.openClosedAt(editor, now, position))
  if (block.name !== SYNCED) put(words.makeHtml, asHtml(block, texts))
  if (buttons.childElementCount > 0) dom.append(buttons)
  return { dom, stopEvent: ({ target }) => target instanceof Element && buttons.contains(target) }
}

export const blockViews = (shell: () => Shell): BlockViews => ({
  block: (block) => (block.View ? ReactNodeViewRenderer(frameOf(block, block.View)) : plainView(block, shell)),
  closed: closedView(shell),
})
