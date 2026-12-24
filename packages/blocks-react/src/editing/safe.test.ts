// @vitest-environment jsdom
import { expect, it } from 'vitest'
import { saved } from '../test-blocks'
import { keepCopied, pastedCode, withoutScripts } from './safe'

const { paragraph: p, group } = saved

it.each([
  ['a handler', '<p>hi <img src=x onerror=alert(1)></p>'],
  ['a script', '<p>x</p><script>alert(1)</script>'],
  ['an address with a tab in it', '<a href="java\tscript:alert(1)">x</a>'],
  ['a page in a frame', '<iframe srcdoc="<script>alert(1)</script>"></iframe>'],
  ['a cell without its table', '<p>x<td onclick="alert(1)">y</td></p>'],
  ['a page in a frame that some browsers do not see', '<select><iframe srcdoc="<script>alert(1)</script>"></iframe></select>'],
  ['a second body', '<p>x</p><body onload="alert(1)">'],
  ['words that are elements where scripts are on, or off', '<noscript><p title="</noscript><img src=x onerror=alert(1)>"></noscript>'],
  ['words that are elements in a drawing', '<style><img src=x onerror=alert(1)></style>'],
  ['the root of a shadow', '<div><template shadowrootmode="open"><img src=x onerror=alert(1)></template></div>'],
  ['an address that a drawing changes', '<svg><a><set attributeName="href" to="javascript:alert(1)"></set><text>x</text></a></svg>'],
])('takes out %s', (_, html) => {
  expect(withoutScripts(html)).not.toMatch(/alert/)
})

it.each([
  '<p>One<br/>two &amp; <img src="data:image/png;base64,AA" alt=""/> is on = 1</p>',
  '<figure class="wp-block-embed"><iframe src="https://example.com/a" width="4"></iframe></figure>',
  '<style>.a > b { color: red }</style><svg viewBox="0 0 8 8"><title>Dot</title><path d="M0 0h8"/></svg>',
])('leaves the rest to the letter: %s', (html) => {
  expect(withoutScripts(html)).toBe(html)
  expect(pastedCode(group(p('One'), '<!-- wp:html -->' + html + '<!-- /wp:html -->'))).toBe(group(p('One'), '<!-- wp:html -->' + html + '<!-- /wp:html -->'))
})

it('cleans a block for the drawing around it', () => {
  expect(pastedCode('<!-- wp:group --><svg><!-- wp:html --><style><img src=x onerror=alert(1)></style><!-- /wp:html --></svg><!-- /wp:group -->')).not.toMatch(/alert/)
})

it('keeps what was copied here, and only that', () => {
  const code = '<!-- wp:html --><script>one()</script><!-- /wp:html -->'
  expect(pastedCode(code)).not.toContain('script')
  expect(pastedCode(keepCopied(code))).toBe(code)
  expect(pastedCode(code.replace('one', 'two'))).not.toContain('script')
})
