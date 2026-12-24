import { useRef, useState } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, within } from '@testing-library/react'
import type { BlockDocument, FieldBlockDefinition, FieldGroup } from '@openprim/fields'
import { BlockDocumentEditor, FieldBlockDefinitionEditor } from './block-editor.js'

const group:FieldGroup={key:'profile',title:'Profile',active:true,location:[[{parameter:'block',operator:'eq',value:'hero'}]],fields:[{key:'headline',name:'headline',label:'Headline',type:'text',settings:{}}]}
const hero:FieldBlockDefinition={key:'hero',title:'Hero',fieldGroupKeys:['profile'],supports:{innerBlocks:true,reusable:true},align:['wide']}
const featuredHero: FieldBlockDefinition = { ...hero, supports: { ...hero.supports, anchor: true, className: true } }
const paragraph:FieldBlockDefinition={key:'paragraph',title:'Paragraph',fieldGroupKeys:[]}

function DefinitionHost(){const [value,setValue]=useState(hero);return <><FieldBlockDefinitionEditor value={value} onValueChange={setValue} availableGroupKeys={['profile','cta']} availableBlockKeys={['hero','paragraph']}/><output data-testid="definition">{JSON.stringify(value)}</output></>}
function DocumentHost(){const [value,setValue]=useState<BlockDocument>({version:1,roots:[]});const ids=useRef(['node-1','node-2','node-3','node-4']);return <><BlockDocumentEditor value={value} onValueChange={setValue} blocks={[{block:featuredHero,revision:3},{block:paragraph,revision:2}]} groups={[{group,revision:5}]} adapters={{createNodeId:()=>ids.current.shift()!}}/><output data-testid="document">{JSON.stringify(value)}</output></>}

describe('Block React surfaces',()=>{
  it('edits complete block definition controls',()=>{
    render(<DefinitionHost/>)
    fireEvent.click(screen.getByLabelText('cta'))
    fireEvent.click(screen.getByLabelText('full'))
    fireEvent.click(screen.getByLabelText('anchor'))
    fireEvent.change(screen.getByRole('textbox',{name:'Parent blocks'}),{target:{value:'container, section'}})
    expect(screen.getByRole('textbox',{name:'Ancestor blocks'})).toBeTruthy()
    const stored=JSON.parse(screen.getByTestId('definition').textContent??'{}') as FieldBlockDefinition
    expect(stored.fieldGroupKeys).toEqual(['profile','cta'])
    expect(stored.align).toEqual(['wide','full'])
    expect(stored.supports?.anchor).toBe(true)
    expect(stored.parent).toEqual(['container','section'])
  })

  it('creates inline blocks with exact block/group revision pins and edits group values',()=>{
    render(<DocumentHost/>)
    fireEvent.click(screen.getByRole('button',{name:'Add Hero to document'}))
    fireEvent.change(screen.getByLabelText('Headline'),{target:{value:'Welcome'}})
    const stored=JSON.parse(screen.getByTestId('document').textContent??'{}') as BlockDocument
    const node=stored.roots[0]
    expect(node?.kind).toBe('inline')
    if(node?.kind!=='inline')throw new Error('expected inline node')
    expect(node.id).toBe('node-1')
    expect(node.blockDefinitionRevision).toBe(3)
    expect(node.fieldGroups).toEqual([{groupKey:'profile',definitionRevision:5,values:{headline:'Welcome'}}])
  })

  it('adds recursive inner blocks and reusable references with stable node IDs',()=>{
    render(<DocumentHost/>)
    fireEvent.click(screen.getByRole('button',{name:'Add Hero to document'}))
    fireEvent.click(screen.getByRole('button',{name:'Add Paragraph to inner blocks of node-1'}))
    fireEvent.click(screen.getByRole('button',{name:'Add reusable block to document'}))
    fireEvent.change(screen.getByLabelText('Block 2 reusable id'),{target:{value:'reusable-42'}})
    const stored=JSON.parse(screen.getByTestId('document').textContent??'{}') as BlockDocument
    const heroNode=stored.roots[0]
    expect(heroNode?.kind).toBe('inline')
    if(heroNode?.kind==='inline')expect(heroNode.children?.[0]).toMatchObject({kind:'inline',id:'node-2',type:'paragraph',blockDefinitionRevision:2})
    expect(stored.roots[1]).toEqual({kind:'reusable',id:'node-3',reusableId:'reusable-42'})
  })


  it('fails closed when an existing block revision pin is unavailable',()=>{
    const value:BlockDocument={version:1,roots:[{kind:'inline',id:'hero-old',type:'hero',blockDefinitionRevision:9,fieldGroups:[]}]}
    render(<BlockDocumentEditor value={value} onValueChange={()=>{}} blocks={[{block:hero,revision:3}]} groups={[{group,revision:5}]}/>)
    expect(screen.getByRole('alert').textContent).toContain('hero@9')
    expect(screen.queryByLabelText('Headline')).toBeNull()
  })

  it('fails closed when a field-group revision pin is unavailable',()=>{
    const value:BlockDocument={version:1,roots:[{kind:'inline',id:'hero-old',type:'hero',blockDefinitionRevision:3,fieldGroups:[{groupKey:'profile',definitionRevision:9,values:{headline:'Old'}}]}]}
    render(<BlockDocumentEditor value={value} onValueChange={()=>{}} blocks={[{block:hero,revision:3}]} groups={[{group,revision:5}]}/>)
    const alerts = within(screen.getByRole('article', { name: 'Block 1' })).getAllByRole('alert')
    expect(alerts.map((alert) => alert.textContent)).toContain('Unavailable field group profile@9')
    expect(screen.queryByLabelText('Headline')).toBeNull()
  })

  it('disables block creation when a required field-group binding is unavailable',()=>{
    const value:BlockDocument={version:1,roots:[]}
    render(<BlockDocumentEditor value={value} onValueChange={()=>{}} blocks={[{block:hero,revision:3}]} groups={[]}/>)
    expect((screen.getByRole('button',{name:'Add Hero to document'}) as HTMLButtonElement).disabled).toBe(true)
    expect(screen.getByRole('alert').textContent).toMatch(/missing field groups profile/i)
  })

  it('adds the new version of a block to a page with an older one, with the defaults of its fields', () => {
    const onChange = vi.fn(), value: BlockDocument = { version: 1, roots: [{
      kind: 'inline', id: 'old-hero', type: 'hero', blockDefinitionRevision: 1, fieldGroups: [{ groupKey: 'profile', definitionRevision: 2, values: { headline: 'Old' } }],
    }] }
    const now = { ...group, fields: [{ ...group.fields[0]!, defaultValue: 'Hello', readOnly: true }] } as FieldGroup
    render(<BlockDocumentEditor value={value} onValueChange={onChange} adapters={{ createNodeId: () => 'new-hero' }}
      blocks={[{ block: hero, revision: 3 }, { block: hero, revision: 1, insertable: false }]} groups={[{ group: now, revision: 5 }, { group, revision: 2, insertable: false }]} />)
    fireEvent.click(screen.getByRole('button', { name: 'Add Hero to document' }))
    expect(onChange).toHaveBeenCalledWith({ version: 1, roots: [value.roots[0], {
      kind: 'inline', id: 'new-hero', type: 'hero', blockDefinitionRevision: 3, fieldGroups: [{ groupKey: 'profile', definitionRevision: 5, values: { headline: 'Hello' } }],
    }] })
  })

  it('displays exact historical bindings and preserves read-only group values during edits', () => {
    const historicalGroup = { ...group, fields: group.fields.map((field) => ({ ...field, label: 'Original headline' })) }
    const onChange = vi.fn()
    const value: BlockDocument = { version: 1, roots: [{
      kind: 'inline', id: 'old-hero', type: hero.key, blockDefinitionRevision: 1,
      fieldGroups: [{ groupKey: group.key, definitionRevision: 2, values: { headline: 'Original' } }],
      attributes: { className: ['existing'] },
    }] }
    render(<BlockDocumentEditor value={value} onValueChange={onChange}
      blocks={[{ block: { ...featuredHero, title: 'Original hero' }, revision: 1, insertable: false },
        { block: hero, revision: 3 }, { block: { ...hero, key: 'card', title: 'Card' }, revision: 1 }]}
      groups={[{ group: historicalGroup, revision: 2, insertable: false, readOnly: true }, { group, revision: 5 }]} />)

    expect(screen.getAllByRole('button', { name: /add .*hero to document/i }).map((button) => button.textContent)).toEqual(['Add Hero'])
    expect((screen.getByRole('button', { name: 'Add Card to document' }) as HTMLButtonElement).disabled).toBe(false)
    expect((screen.getByLabelText('Original headline') as HTMLInputElement).readOnly).toBe(true)
    expect((screen.getByLabelText('Original headline') as HTMLInputElement).value).toBe('Original')
    expect(screen.queryByLabelText('Block attributes JSON')).toBeNull()
    fireEvent.change(screen.getByLabelText('Anchor'), { target: { value: 'section' } })
    expect(onChange).toHaveBeenCalledWith({ version: 1, roots: [{
      ...value.roots[0], attributes: { className: ['existing'], anchor: 'section' },
    }] })
  })

  it('changes only the selected registered attribute', () => {
    render(<DocumentHost />)
    fireEvent.click(screen.getByRole('button', { name: 'Add Hero to document' }))
    fireEvent.change(screen.getByLabelText('Anchor'), { target: { value: 'intro' } })
    fireEvent.change(screen.getByLabelText('CSS class'), { target: { value: 'banner' } })
    fireEvent.change(screen.getByLabelText('Alignment'), { target: { value: 'wide' } })
    fireEvent.change(screen.getByLabelText('Anchor'), { target: { value: '' } })
    const stored = JSON.parse(screen.getByTestId('document').textContent ?? '{}') as BlockDocument
    expect(stored.roots[0]).toMatchObject({ attributes: { className: 'banner', align: 'wide' } })
    expect(stored.roots[0]).not.toHaveProperty('attributes.anchor')
  })

  it('keeps block move controls focusable at boundaries and announces changes',()=>{
    render(<DocumentHost/>)
    fireEvent.click(screen.getByRole('button',{name:'Add Hero to document'}))
    fireEvent.click(screen.getByRole('button',{name:'Add Paragraph to document'}))
    expect(screen.getByRole('combobox',{name:'Block type: node-1'})).toBeTruthy()
    const moveUp=screen.getByRole('button',{name:'Move up: block 1'})
    moveUp.focus();fireEvent.click(moveUp)
    expect(moveUp.getAttribute('aria-disabled')).toBe('true')
    expect(document.activeElement).toBe(moveUp)
    fireEvent.click(screen.getByRole('button',{name:'Move up: block 2'}))
    expect(screen.getByRole('status',{name:'Block document status'}).textContent).toMatch(/moved up/i)
  })
})

describe('BlockDocumentPreview',()=>{
  it('binds exact block revisions and delegates visual rendering to the adopter',async()=>{
    const { BlockDocumentPreview } = await import('./block-editor.js')
    const document:BlockDocument={version:1,roots:[{kind:'inline',id:'hero-1',type:'hero',blockDefinitionRevision:3,fieldGroups:[],children:[{kind:'reusable',id:'reuse-1',reusableId:'saved-1'}]}]}
    render(<BlockDocumentPreview document={document} blocks={[{block:hero,revision:3}]} adapter={{renderInline:({node,children})=><div>{node.type}{children}</div>,renderReusable:({node})=><span>Reusable {node.reusableId}</span>}}/>)
    expect(screen.getByText(/hero/)).toBeTruthy()
    expect(screen.getByText('Reusable saved-1')).toBeTruthy()
  })

  it('fails visibly when a pinned block revision is unavailable',async()=>{
    const { BlockDocumentPreview } = await import('./block-editor.js')
    const document:BlockDocument={version:1,roots:[{kind:'inline',id:'hero-1',type:'hero',blockDefinitionRevision:9,fieldGroups:[]}]}
    render(<BlockDocumentPreview document={document} blocks={[{block:hero,revision:3}]} adapter={{renderInline:()=>null,renderReusable:()=>null}}/>)
    expect(screen.getByRole('alert').textContent).toContain('hero@9')
  })
})
