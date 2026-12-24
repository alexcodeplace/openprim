import { describe, expect, it } from 'vitest'
import { onlyElement, readMarkup, readStyle } from '../html/index.js'
import type { Attributes, Support } from '../types.js'
import { cssValue, markerValues, presetName, readSupports, writeSupports } from './index.js'

const all: Support[] = ['align', 'textAlign', 'anchor', 'ariaLabel', 'className', 'color', 'typography', 'spacing', 'border', 'shadow', 'dimensions', 'layout']
const dress = (values: Attributes, supports = all) => writeSupports(supports, values)
const style = (value: Attributes): Attributes => ({ style: value })

describe('writeSupports', () => {
  // What WordPress 7.2 saves for the same settings.
  it.each<[Attributes, string | undefined, string | undefined]>([
    [{ align: 'wide' }, 'alignwide', undefined],
    [{ textAlign: 'center' }, 'has-text-align-center', undefined],
    [style({ typography: { textAlign: 'center' } }), 'has-text-align-center', undefined],
    [{ className: 'one two' }, 'one two', undefined],
    [{ className: 'one', style: { css: 'color: red;' } }, 'one has-custom-css', undefined],
    [{ backgroundColor: 'accent-2', textColor: 'accent-1' }, 'has-accent-1-color has-accent-2-background-color has-text-color has-background', undefined],
    [{ gradient: 'vivid-cyan-blue' }, 'has-vivid-cyan-blue-gradient-background has-background', undefined],
    [{ gradient: 'primaryColor2', textColor: 'primaryColor2' }, 'has-primary-color-2-color has-primaryColor2-gradient-background has-text-color has-background', undefined],
    [style({ color: { text: '#112233', background: '#aabbcc' } }), 'has-text-color has-background', 'color:#112233;background-color:#aabbcc'],
    [style({ color: { gradient: 'linear-gradient(135deg,rgb(1,2,3) 0%,rgb(4,5,6) 100%)' } }), 'has-background', 'background:linear-gradient(135deg,rgb(1,2,3) 0%,rgb(4,5,6) 100%)'],
    [style({ elements: { link: { color: { text: 'var:preset|color|accent-1' } } } }), 'has-link-color', undefined],
    [style({ elements: { link: { ':hover': { color: { text: '#000000' } } } } }), undefined, undefined],
    [{ fontSize: 'large', fontFamily: 'manrope' }, 'has-manrope-font-family has-large-font-size', undefined],
    [{ fitText: true }, 'has-fit-text', undefined],
    [style({ typography: { fontStyle: 'italic', fontWeight: '700' } }), undefined, 'font-style:italic;font-weight:700'],
    [style({ typography: { textColumns: '2', textIndent: '2em' } }), undefined, 'column-count:2;text-indent:2em'],
    [style({ typography: { lineHeight: 1.5, fontSize: 20 } }), undefined, 'font-size:20px;line-height:1.5'],
    [style({ spacing: { padding: '10px', blockGap: '2em' } }), undefined, 'padding:10px'],
    [style({ spacing: { padding: { top: 'var:preset|spacing|50', right: '10px', bottom: '0', left: 0 }, margin: { top: '3px' } } }), undefined, 'margin-top:3px;padding-top:var(--wp--preset--spacing--50);padding-right:10px;padding-bottom:0;padding-left:0'],
    [style({ border: { width: '2px', style: 'dashed', radius: '5px', color: '#ff0000' } }), 'has-border-color', 'border-color:#ff0000;border-style:dashed;border-width:2px;border-radius:5px'],
    [{ borderColor: 'accent-1', style: { border: { width: '1px' } } }, 'has-border-color has-accent-1-border-color', 'border-width:1px'],
    [style({ border: { top: { color: 'var:preset|color|accent-1', width: '2px', style: 'solid' }, bottom: { width: '1px' } } }), undefined, 'border-top-color:var(--wp--preset--color--accent-1);border-top-style:solid;border-top-width:2px;border-bottom-width:1px'],
    [style({ border: { radius: { topLeft: '1px', bottomRight: '4px' } } }), undefined, 'border-top-left-radius:1px;border-bottom-right-radius:4px'],
    [style({ shadow: 'var:preset|shadow|natural' }), undefined, 'box-shadow:var(--wp--preset--shadow--natural)'],
    [style({ dimensions: { minHeight: '200px', width: '50%', aspectRatio: '16/9' } }), undefined, 'min-height:200px;width:50%'],
    [{ layout: { type: 'flex' } }, undefined, undefined],
    [{ textColor: 5, style: 'red', className: null }, undefined, undefined],
  ])('writes %j', (values, classes, declarations) => {
    expect(dress(values)).toEqual({ id: undefined, class: classes, style: declarations })
  })

  it('writes only the settings that it is asked for, after what the element has', () => {
    const values = { align: 'wide', textColor: 'red', anchor: 'top' }
    expect(writeSupports(['color'], values, { class: 'wp-block-x', style: 'width:50%', href: '#' })).toEqual({
      id: undefined, class: 'wp-block-x has-red-color has-text-color', style: 'width:50%', href: '#',
    })
    expect(writeSupports(['ariaLabel'], { ariaLabel: 'Say "hi"' })).toEqual({ 'aria-label': 'Say "hi"' })
    expect(writeSupports(['anchor', 'align'], values)).toEqual({ id: 'top', class: 'alignwide', style: undefined })
  })

  it.each([
    ['wp-block-x is-y', 'wp-block-x alignwide is-y c'],
    ['has-drop-cap', 'alignwide has-drop-cap c'],
  ])('writes the place right behind the name of the block: %s', (own, classes) => {
    expect(writeSupports(['className', 'align'], { align: 'wide', className: 'c' }, { class: own }).class).toBe(classes)
  })

  it('keeps a value with a semicolon in quotes in one piece', () => {
    const written = dress(style({ typography: { fontFamily: '"a;b", serif' } }))
    expect(readStyle(String(written.style))).toEqual([['font-family', '"a;b", serif']])
  })
})

describe('cssValue', () => {
  it.each([
    'red !important', 'clamp(1rem, 2vw, 3rem)', '"a;b", serif', "'it\\'s'", 'url(data:image/png;base64,AA==)', 'url( "a;b)" )', 'var(--a, rgb(1 2 3 / 50%))',
  ])('takes %s', (value) => expect(cssValue(value)).toBe(value))

  it.each([
    'red;position:fixed', 'red}', '[', '(', 'red)', 'red/*', '"a', '"a\n;position:fixed;b:"', 'red\\', 'url(', 'url(a',
    'url(a"b);position:fixed;c:(")', 'url(\u00a0"b);position:fixed;c:(")', 'u\\72l(a"b);position:fixed;c:(")', 'var:x);position:fixed;y:var(--z',
  ])('leaves out %j, which goes on after its declaration', (value) => expect(cssValue(value)).toBeUndefined())

  it('reads a long value once', () => {
    expect(cssValue(`url(${' '.repeat(200_000)}`)).toBeUndefined()
    expect(cssValue('url(a)'.repeat(200_000))).toBeDefined()
  })
})

describe('readSupports', () => {
  const box = onlyElement(readMarkup(['<div id="top" class="alignwide"></div>']))!

  it('takes the anchor from the element, and the rest from the marker', () => {
    expect(readSupports(all, { align: 'wide', unknown: 1 }, box)).toEqual({ align: 'wide', unknown: 1, anchor: 'top' })
    expect(readSupports(['align'], { align: 'wide' }, box)).toEqual({ align: 'wide' })
  })

  it('gives the marker back without what the markup says', () => {
    expect(markerValues({ align: 'wide', anchor: 'top', citation: 'c' }, ['citation'])).toEqual({ align: 'wide', anchor: 'top' })
  })
})

describe('presetName', () => {
  it.each([
    ['vivid-red', 'vivid-red'], ['3-xs', '3-xs'], ['accent-1', 'accent-1'], ['veryDark', 'very-dark'], ['" x="', 'x'], ['--', undefined], [3, undefined],
    ['accent1', 'accent-1'], ['primaryColor2', 'primary-color-2'], ['2xl', '2-xl'], ['x2y', 'x-2-y'], ['h1', 'h-1'], ['ABCDef', 'abc-def'], ['xxLarge', 'xx-large'], ['a_b', 'a-b'],
    ['x-large2', 'x-large-2'], ['a--b', 'a-b'], ['color10b', 'color-10-b'], ['é1', '1'], ['myFont1', 'my-font-1'],
  ])('makes %j to %j', (value, name) => expect(presetName(value)).toBe(name))
})
