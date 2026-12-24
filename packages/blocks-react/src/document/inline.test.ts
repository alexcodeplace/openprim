// @vitest-environment jsdom
import { getSchema } from '@tiptap/core'
import { describe, expect, it } from 'vitest'
import { testBlocks } from '../test-blocks'
import { readInline, writeInline, type FieldKind } from './inline'
import { fieldNodeName } from './names'
import { documentExtensions } from './schema'

const schema = getSchema(documentExtensions(testBlocks()))
const field = schema.nodes[fieldNodeName('core/paragraph', 'content')]!
const node = (html: string, kind?: FieldKind) => field.create(null, readInline(html, schema, kind))
const again = (html: string, kind?: FieldKind) => writeInline(node(html, kind))

describe('inline HTML', () => {
  it.each([
    'plain words',
    'a &amp; b &lt; c &gt; d',
    'one&nbsp;two',
    ' space around ',
    'a<br>b',
    '<strong>bold</strong> and <em>italic</em>',
    '<b>old bold</b> <i>old italic</i> <del>gone</del>',
    '<strong class="x" data-y="1">with attributes</strong>',
    '<a href="https://example.com/?a=1&amp;b=2" target="_blank" rel="noreferrer noopener">a <strong>bold</strong> link</a>',
    '<span lang="de">Wort <a href="/x">Link</a> Wort</span>',
    '<abbr title="x &quot;y&quot;">b</abbr> <font color="red">d</font> <u>u</u>',
    '<span class="a"><span class="b">two around one</span></span>',
    'x<sub>2</sub> y<sup>3</sup> <kbd>Esc</kbd> <code>a &lt; b</code>',
    '<mark style="background-color:rgba(0, 0, 0, 0)" class="has-inline-color has-red-color">red</mark>',
  ])('comes back the same: %s', (html) => {
    expect(again(html)).toBe(html)
  })

  it.each([
    'a<img src="/x.png" alt="x" style="width: 20px">b',
    'text<a id="here"></a> more',
    'One<!-- note -->',
    'word<sup data-fn="abc" class="fn"><a href="#abc" id="abc-link">1</a></sup>',
    '<ul><li>a</li><li>b</li></ul>',
    'a<br class="wide">b',
    '<button type="button">Press</button>',
  ])('keeps in one piece what is no mark: %s', (html) => {
    expect(again(html)).toBe(html)
  })

  it('takes a line break in the code for a space, except where lines count', () => {
    expect(node('one\n  two').textContent).toBe('one two')
    expect(node('one\n  two<br>three', { lines: true }).textContent).toBe('one\n  two\nthree')
  })

  it('has only words where a field is plain', () => {
    expect(again('<strong>a</strong> &amp; b', { plain: true })).toBe('a &amp; b')
  })

  it('has the words of a link, but no link, where all of a field is one', () => {
    expect(again('<a href="/x">a <strong>b</strong></a> c', { noLinks: true })).toBe('a <strong>b</strong> c')
  })
})

describe('what the editor draws', () => {
  const drawn = (html: string) => {
    const box = document.createElement('div')
    for (const child of readInline(html, schema)) {
      const { dom } = marked(child)
      box.append(dom)
    }
    return box
  }
  function marked(child: ReturnType<typeof readInline>[number]) {
    let dom: Node = child.isText ? document.createTextNode(child.text!) : toDom(child.type.spec.toDOM!(child))
    for (const mark of [...child.marks].reverse()) {
      const around = toDom(mark.type.spec.toDOM!(mark, true))
      around.append(dom)
      dom = around
    }
    return { dom }
  }
  function toDom(spec: unknown): HTMLElement {
    const [tag, attributes] = spec as [string, Record<string, string> | 0 | undefined]
    const element = document.createElement(tag)
    if (attributes) for (const [name, value] of Object.entries(attributes)) element.setAttribute(name, value)
    return element
  }

  it('runs nothing and leads nowhere bad, and the saved text stays whole', () => {
    const html = '<a href="java\tscript:alert(1)" onclick="alert(2)" id="x">a</a><strong onmouseover="alert(3)" style="position:fixed;color:red;background:url(//example.com)">b</strong><span class="fixed has-red-color">c</span><script>alert(4)</script><img src="x:y" onerror="alert(5)">'
    const box = drawn(html)
    expect(box.innerHTML).not.toMatch(/alert|position|url|fixed|id=/)
    expect(box.querySelector('strong')?.getAttribute('style')).toBe('color:red')
    expect(box.querySelector('script, img')).toBeNull()
    expect(again(html)).toContain('onclick="alert(2)"')
    expect(again(html)).toContain('<script>alert(4)</script>')
  })

  it('takes no style that begins in the value of another', () => {
    expect(drawn('<em style="color:{}position:fixed;color:blue">x</em>').querySelector('em')?.getAttribute('style')).toBe('color:blue')
  })
})
