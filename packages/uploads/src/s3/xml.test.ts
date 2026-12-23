import { describe, expect, it } from 'vitest'
import { childText, readXml } from './xml.js'

describe('readXml', () => {
  it('reads what S3 sends', () => {
    const page = readXml(`<?xml version="1.0" encoding="UTF-8"?>
<ListBucketResult xmlns="http://s3.amazonaws.com/doc/2006-03-01/"><!-- a - note --><Name>files</Name><Prefix/>
  <Contents><Key>a &amp; b/&#x41;&#13;&#128512;.png</Key><Owner><ID>1</ID></Owner></Contents>
  <Contents><Key><![CDATA[<c> & d]]></Key></Contents>
</ListBucketResult>`)
    expect(page.name).toBe('ListBucketResult')
    expect(childText(page, 'Name')).toBe('files')
    expect(childText(page, 'Prefix')).toBe('')
    expect(childText(page, 'Missing')).toBeUndefined()
    expect(page.children.filter(({ name }) => name === 'Contents').map((each) => childText(each, 'Key'))).toEqual(['a & b/A\r\u{1f600}.png', '<c> & d'])
    expect(readXml("<s3:Error a='1' b=\"2\" ><s3:Code>NoSuchKey</s3:Code></s3:Error >")).toMatchObject({ name: 'Error', children: [{ name: 'Code', text: 'NoSuchKey' }] })
  })

  it.each([
    ['nothing', ''],
    ['only text', 'hello'],
    ['a doctype', '<!DOCTYPE a [<!ENTITY b "c">]><a>&b;</a>'],
    ['an entity of its own', '<a>&b;</a>'],
    ['a name from the prototype', '<a>&constructor;</a>'],
    ['a lone &', '<a>b & c</a>'],
    ['a character that does not exist', '<a>&#x110000;</a>'],
    ['a tag that stays open', '<a><b></a>'],
    ['an end without a start', '</a>'],
    ['a second root', '<a/><b/>'],
    ['text after the end', '<a/>b'],
    ['a page of a web server', '<html><body><p>Bad gateway<br></body></html>'],
    ['endless depth', '<a>'.repeat(100) + '</a>'.repeat(100)],
  ])('refuses %s', (_name, source) => {
    expect(() => readXml(source)).toThrow(SyntaxError)
  })
})
