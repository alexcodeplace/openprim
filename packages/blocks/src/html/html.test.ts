import { describe, expect, it } from 'vitest'
import {
  changeMarkup, childPlaces, element, onlyElement, onlyElements, openTag, readClasses, readMarkup, readStyle, sameMarkup, tokenize, toParts, writeStyle,
} from './index.js'

const kinds = (html: string) => tokenize(html).map(({ kind, source }) => [kind, source])

describe('tokenize', () => {
  it('splits tags, texts and comments, and keeps every character', () => {
    expect(kinds('a < b<p class=x>1</p\n><!-- <b> --><br/>')).toEqual([
      ['text', 'a < b'], ['open', '<p class=x>'], ['text', '1'], ['close', '</p\n>'], ['comment', '<!-- <b> -->'], ['open', '<br/>'],
    ])
  })

  it('reads attributes as a browser does', () => {
    const [tag] = tokenize(`<A HREF='?a=1&amp;b=2&c' data-x = "a>b" checked title=&#8217;&eacute;/ =odd/>`)
    expect(tag).toMatchObject({
      kind: 'open', name: 'a', slash: true, lossy: false,
      attributes: { href: '?a=1&b=2&c', 'data-x': 'a>b', checked: '', title: '’é/', '=odd': '' },
    })
    expect(tokenize('<a id="1" ID="2">')[0]).toMatchObject({ lossy: true, attributes: { id: '1' } })
    expect(tokenize('<\u212a \u0130="1">')[0]).toMatchObject({ kind: 'text' })
    expect(tokenize('<Lin\u212a \u0130="1">')[0]).toMatchObject({ name: 'lin\u212a', attributes: { '\u0130': '1' } })
  })

  it('reads no tags in a script, but does in a drawing', () => {
    expect(kinds('<script>a<b></SCRIPT>c')).toEqual([['open', '<script>'], ['raw', 'a<b>'], ['close', '</SCRIPT>'], ['text', 'c']])
    expect(kinds('<svg><style><b></style></svg>c')).toEqual([
      ['open', '<svg>'], ['open', '<style>'], ['open', '<b>'], ['close', '</style>'], ['close', '</svg>'], ['text', 'c'],
    ])
  })

  it('knows where HTML begins again in a drawing, and where the drawing ends', () => {
    const raw = (html: string) => tokenize(html).filter(({ kind }) => kind === 'raw').map(({ source }) => source)
    const text = (html: string) => tokenize(html).filter(({ kind }) => kind === 'text').map(({ source }) => source)
    expect(raw('<svg><title>a</title><desc><style></svg><b></style></desc></svg>')).toEqual(['a', '</svg><b>'])
    expect(raw('<math><mi><title><b></title></mi><title><b></title></math>')).toEqual(['<b>'])
    expect(raw('<svg><![CDATA[a></svg>]]></svg>')).toEqual(['<![CDATA[a></svg>]]>'])
    expect(kinds('<svg><desc><![CDATA[a></desc></svg>b').at(-1)).toEqual(['broken', '<![CDATA[a></desc></svg>b'])
    expect(kinds('<p><![CDATA[a>b')).toEqual([['open', '<p>'], ['comment', '<![CDATA[a>'], ['text', 'b']])
    expect(text('<svg><g><path></svg>a')).toEqual(['a'])
    expect(text('<svg><g><p>a</p>b')).toEqual(['a', 'b'])
    expect(text('<svg/>a<svg><font>b</font><font color=red>c')).toEqual(['a', 'c'])
  })

  it.each(['<!-->x', '<!--->x', '<!-- a --!>x', '<?a>x', '</ a>x', '<!a>x'])('ends the comment in %s where a browser does', (html) => {
    expect(kinds(html)).toEqual([['comment', html.slice(0, -1)], ['text', 'x']])
  })

  it.each(['<a title="x>', '<a ', '<!-- x', '</p', '<!x'])('says that %s has no end', (html) => {
    expect(kinds(`t${html}`)).toEqual([['text', 't'], ['broken', html]])
  })

  it.each(['<', '<a ', '<a>', '<!--', '<title>', '<a "', '</a', '<!-->', "<a b='", '<svg><g></x>', '<svg><desc>', '<svg><![CDATA['])('reads %s many times in a row', (piece) => {
    const html = piece.repeat(100_000)
    expect(tokenize(html).map(({ source }) => source).join('') === html).toBe(true)
  })
})

describe('readMarkup', () => {
  it('gives a tree with the exact text and the places of children', () => {
    const list = onlyElement(readMarkup(['\n<ul class="a b"><li>x &amp; <b>y</b><br></li>', null, '</ul>\n']))
    expect(list).toMatchObject({ name: 'ul', attributes: { class: 'a b' }, inner: null })
    expect(list!.nodes.map(({ kind }) => kind)).toEqual(['element', 'place'])
    expect(onlyElements(list!.nodes)).toBeNull()
    expect(list!.nodes[0]).toMatchObject({ name: 'li', inner: 'x &amp; <b>y</b><br>' })
  })

  it.each(['<p>', '</p>', '<b><i></b></i>', '<p><li></p>', '<p title="'])('does not repair %s', (html) => {
    expect(readMarkup([html])).toBeNull()
  })

  it('finds the one element only when it is alone', () => {
    expect(onlyElement(readMarkup([' <hr> ']))?.name).toBe('hr')
    expect(onlyElement(readMarkup(['<hr>x']))).toBeNull()
    expect(onlyElement(readMarkup(['<hr><hr>']))).toBeNull()
    expect(onlyElement(readMarkup(['']))).toBeNull()
  })

  it('reads elements that stand inside each other, but not when they are deeper than any text', () => {
    const deep = (many: number) => readMarkup(['<b>'.repeat(many) + '</b>'.repeat(many)])
    expect(deep(100)).toHaveLength(1)
    expect(deep(101)).toBeNull()
    expect(deep(100_000)).toBeNull()
  })
})

describe('writing', () => {
  it('escapes attributes and leaves out what is not there', () => {
    expect(element('a', { href: '?a&b', title: '"<x>"', hidden: true, id: undefined, rel: null, download: false, tabindex: 0 }, '<b>x</b>'))
      .toBe('<a href="?a&amp;b" title="&quot;&lt;x&gt;&quot;" hidden tabindex="0"><b>x</b></a>')
    expect(openTag('img', { alt: '' })).toBe('<img alt=""/>')
    expect(openTag('img', { alt: 'a\r\n' })).toBe('<img alt="a&#13;\n"/>')
  })

  it('joins texts and places', () => {
    expect(toParts('<ul>', '', childPlaces(2), '</ul>', '\n')).toEqual(['<ul>', null, '\n\n', null, '</ul>\n'])
    expect(toParts('', childPlaces(0))).toEqual([])
  })

  it('reads and writes declarations', () => {
    const style = 'background:url("a;b:c");--Own : red;;margin:0'
    expect(readStyle(style)).toEqual([['background', 'url("a;b:c")'], ['--Own', 'red'], ['margin', '0']])
    expect(writeStyle(readStyle(style))).toBe('background:url("a;b:c");--Own:red;margin:0')
    expect(writeStyle([])).toBeUndefined()
    expect(readStyle('color:red;margin:0\\')).toEqual([['color', 'red'], ['margin', '0\\']])
    expect(readClasses(' a\n b ')).toEqual(['a', 'b'])
  })
})

describe('sameMarkup', () => {
  it.each([
    ['<p class="a b" id="x">1</p>', '\n<p id=x class="b  a">1</p> '],
    ['<img alt="&quot;"/>', "<img alt='\"'>"],
    ['<p style="color:red;margin:0">1</p>', '<p style=" margin: 0; color: red; ">1</p>'],
    ['<p style="margin:0 1px 0;padding-top:0">1</p>', '<p style="margin:0px 1px 0px;padding-top:0px">1</p>'],
    ['<p style="background-image:url(/a.png)">1</p>', `<p style="background-image:url( '/a.png' )">1</p>`],
    ['<a href="?a&amp;b=2">1</a>', '<a href="?a&#38;b=2">1</a>'],
    ['<b title="caf&eacute; &copy 1">1</b>', '<b title="café © 1">1</b>\n'],
    ['<b title="1\r\n2">1</b>', '<b title="1\n2">1</b>'],
  ])('%s is the same as %s', (a, b) => {
    expect(sameMarkup([a], [b])).toBe(true)
  })

  it.each([
    ['<p>1</p>', '<p>2</p>'],
    ['<p>1</p>', '<p>1 </p>'],
    ['<p>1</p>', '<p id="">1</p>'],
    ['<p class="a">1</p>', '<p class="a b">1</p>'],
    ['<p style="color:red;color:blue">1</p>', '<p style="color:blue;color:red">1</p>'],
    ['<p style="margin:10px">1</p>', '<p style="margin:10">1</p>'],
    ['<p style="background-image:url(/a.png)">1</p>', '<p style="background-image:url(/b.png)">1</p>'],
    ['<b>1</b>', '<i>1</i>'],
    // Escaped once more, a character becomes the text that stands for it.
    ['<img alt="&eacute;">', '<img alt="&amp;eacute;">'],
    ['<img alt="&#150;">', '<img alt="&amp;#150;">'],
    ['<img alt="&copy 1">', '<img alt="&amp;copy 1">'],
    ['<p id="a" id="b">1</p>', '<p id="a">1</p>'],
  ])('%s is not the same as %s', (a, b) => {
    expect(sameMarkup([a], [b])).toBe(false)
  })

  it('minds where the children stand', () => {
    expect(sameMarkup(['<p>', null, '</p>'], ['<p>', '\n', null, '</p>'])).toBe(true)
    expect(sameMarkup(['<p>', null, '</p>'], ['<p></p>', null])).toBe(false)
  })
})

describe('changeMarkup', () => {
  it('keeps what stands around the change', () => {
    const original = ['\n\n<ul  class=a><li>1</li>', null, ' </ul >\n']
    expect(changeMarkup(original, ['<ul class="a"><li>1</li>', null, '</ul>'], ['<ul class="a"><li>2</li>', null, '\n\n', null, '</ul>']))
      .toEqual(['\n\n<ul  class=a><li>2</li>', null, '\n\n', null, ' </ul >\n'])
    expect(changeMarkup(original, ['<ul class="a">'], ['<ul class="a">'])).toBe(original)
  })
})
