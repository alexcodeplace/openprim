import { describe, expect, it } from 'vitest'
import { renderBlocks } from './index.js'

describe('renderBlocks', () => {
  it('leaves out the markers', async () => {
    expect(await renderBlocks('<!-- wp:paragraph {"a":1} -->\n<p>One</p>\n<!-- /wp:paragraph -->\n\n<p>Two</p><!-- wp:x /-->')).toBe('\n<p>One</p>\n\n\n<p>Two</p>')
  })

  it('asks for the blocks that the server fills', async () => {
    const content = '<!-- wp:group -->a<!-- wp:latest-posts {"n":2} /-->b<!-- wp:x -->saved<!-- /wp:x --><!-- /wp:group -->'
    const html = await renderBlocks(content, {
      dynamic(block) {
        if (block.name === 'core/latest-posts') return Promise.resolve(`<ul>${String(block.attributes.n)}</ul>`)
        return null
      },
    })
    expect(html).toBe('a<ul>2</ul>bsaved')
    expect(await renderBlocks(content, { dynamic: (block) => (block.name === 'core/group' ? '' : 'never') })).toBe('')
    await expect(renderBlocks(content, { dynamic: () => Promise.reject(new Error('no database')) })).rejects.toThrow('no database')
  })

  it.each([
    ['{"layout":{"type":"constrained"}}', 'is-layout-constrained wp-block-group-is-layout-constrained'],
    ['{"layout":{"type":"default"}}', 'is-layout-flow wp-block-group-is-layout-flow'],
    ['{"layout":{"inherit":true}}', 'is-layout-constrained wp-block-group-is-layout-constrained'],
    ['{"layout":{"type":"flex","orientation":"vertical","justifyContent":"center","flexWrap":"nowrap"}}', 'is-layout-flex wp-block-group-is-layout-flex is-vertical is-content-justification-center is-nowrap'],
    ['{}', 'is-layout-flow wp-block-group-is-layout-flow'],
  ])('adds the classes for %s', async (attributes, classes) => {
    const content = `<!-- wp:group ${attributes} -->\n<div id="a" class="wp-block-group"></div>\n<!-- /wp:group -->`
    expect(await renderBlocks(content)).toBe(`\n<div id="a" class="wp-block-group ${classes}"></div>\n`)
  })

  it('adds no classes for a layout that WordPress does not know', async () => {
    const content = '<!-- wp:group {"layout":{"type":"flow"}} --><div class="wp-block-group"></div><!-- /wp:group -->'
    expect(await renderBlocks(content)).toBe('<div class="wp-block-group"></div>')
  })

  it.each(['query', 'terms-query'])('adds the classes for a loop that says nothing about its layout, as in %s', async (name) => {
    expect(await renderBlocks(`<!-- wp:${name} --><div class="wp-block-${name}"></div><!-- /wp:${name} -->`))
      .toBe(`<div class="wp-block-${name} is-layout-flow wp-block-${name}-is-layout-flow"></div>`)
  })

  it('leaves the rest of the tag as it was written', async () => {
    const group = (html: string) => renderBlocks(`<!-- wp:group -->${html}<!-- /wp:group -->`)
    expect(await group("<div title='&eacute; \"x\"'  class=a data-x>1</div>"))
      .toBe("<div title='&eacute; \"x\"'  class=\"a is-layout-flow wp-block-group-is-layout-flow\" data-x>1</div>")
    expect(await group('<div class="caf&eacute;">1</div>')).toBe('<div class="café is-layout-flow wp-block-group-is-layout-flow">1</div>')
    // In lower case, this name is longer.
    expect(await group('<a\u0130\u0130\u0130 title=" onclick=x ">1')).toBe('<a\u0130\u0130\u0130 class="is-layout-flow wp-block-group-is-layout-flow" title=" onclick=x ">1')
    expect(await group('<div id=a>1</div>')).toBe('<div class="is-layout-flow wp-block-group-is-layout-flow" id=a>1</div>')
  })

  it('adds them where the children stand', async () => {
    const content = '<!-- wp:cover {"layout":{"type":"flex"}} --><div class="wp-block-cover"><img src="a.png"/><div class="inner"><!-- wp:x -->1<!-- /wp:x --></div></div><!-- /wp:cover -->'
    expect(await renderBlocks(content)).toBe('<div class="wp-block-cover"><img src="a.png"/><div class="inner is-layout-flex wp-block-cover-is-layout-flex">1</div></div>')
  })

  it('knows how the children of a cover stand when the marker does not say it', async () => {
    expect(await renderBlocks('<!-- wp:cover --><div class="wp-block-cover"><div class="inner"><!-- wp:x --><!-- /wp:x --></div></div><!-- /wp:cover -->'))
      .toBe('<div class="wp-block-cover"><div class="inner is-layout-flow wp-block-cover-is-layout-flow"></div></div>')
  })

  it('adds the classes for a text that opens to the element around its title', async () => {
    expect(await renderBlocks('<!-- wp:details --><details class="wp-block-details"><summary>a</summary><!-- wp:x -->1<!-- /wp:x --></details><!-- /wp:details -->'))
      .toBe('<details class="wp-block-details is-layout-flow wp-block-details-is-layout-flow"><summary>a</summary>1</details>')
  })

  it('lets nothing out of a marker that could be markup', async () => {
    const group = (layout: string) => renderBlocks(`<!-- wp:group {"layout":${layout}} --><div></div><!-- /wp:group -->`)
    expect(await group('{"type":"\\"><script>alert(1)</script>"}')).toBe('<div></div>')
    expect(await group('{"type":"flex","justifyContent":"\\" onclick=\\"x","orientation":"\\"><script>"}')).toMatch(/^<div class="[a-z0-9 -]+"><\/div>$/)
  })

  it('leaves out a block that somebody has hidden', async () => {
    const content = '<!-- wp:group {"metadata":{"blockVisibility":false}} --><!-- wp:x -->secret<!-- /wp:x --><!-- /wp:group -->shown'
    expect(await renderBlocks(content, { dynamic: () => 'secret' })).toBe('shown')
  })

  it('marks a block that is hidden on some screens', async () => {
    const hidden = '{"metadata":{"blockVisibility":{"viewport":{"mobile":false,"tablet":true,"desktop":false}}}}'
    const content = `<!-- wp:cover ${hidden} --><div class="wp-block-cover"><p>a</p><div class="inner"><!-- wp:x -->1<!-- /wp:x --></div></div><!-- /wp:cover -->`
    expect(await renderBlocks(content)).toBe('<div class="wp-block-cover wp-block-hidden-mobile wp-block-hidden-desktop"><p>a</p><div class="inner is-layout-flow wp-block-cover-is-layout-flow">1</div></div>')
    expect(await renderBlocks(`<!-- wp:posts ${hidden} /-->`, { dynamic: () => '<ul><li>1</li></ul>' })).toBe('<ul class="wp-block-hidden-mobile wp-block-hidden-desktop"><li>1</li></ul>')
  })

  it('renders many blocks inside each other', async () => {
    const many = 100_000
    expect(await renderBlocks('<!-- wp:x -->a'.repeat(many)) === 'a'.repeat(many)).toBe(true)
  })
})
