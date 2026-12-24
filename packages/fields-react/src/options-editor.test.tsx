import { useState } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import type { FieldGroup, OptionsPageDefinition, RuntimeFieldValueMap } from '@openprim/fields'
import { OptionsPageDefinitionEditor, OptionsPageValuesEditor } from './options-editor.js'

const page:OptionsPageDefinition={key:'site',title:'Site Settings',readCapability:'options.read',writeCapability:'options.write',manageCapability:'options.manage'}
const group:FieldGroup={key:'site_fields',title:'Site fields',active:true,location:[[{parameter:'optionsPage',operator:'eq',value:'site'}]],fields:[{key:'headline',name:'headline',label:'Headline',type:'text',settings:{}}]}
function DefinitionHost(){const [value,setValue]=useState(page);return <><OptionsPageDefinitionEditor value={value} onValueChange={setValue} availableParents={[{key:'site',title:'Site Settings'},{key:'general',title:'General'}]}/><output data-testid="definition">{JSON.stringify(value)}</output></>}
function ValuesHost(){const [value,setValue]=useState<Readonly<Record<string,RuntimeFieldValueMap>>>({site_fields:{headline:'Initial'}});return <><OptionsPageValuesEditor page={page} groups={[group]} value={value} onValueChange={setValue}/><output data-testid="values">{JSON.stringify(value)}</output></>}

describe('Options Page React surfaces',()=>{
  it('edits complete options metadata and excludes self from parent choices',()=>{
    render(<DefinitionHost/>)
    expect(Array.from((screen.getByLabelText('Options Page parent') as HTMLSelectElement).options,o=>o.value)).toEqual(['','general'])
    fireEvent.change(screen.getByLabelText('Options Page menu title'),{target:{value:'Settings'}})
    fireEvent.change(screen.getByLabelText('Options Page parent'),{target:{value:'general'}})
    fireEvent.click(screen.getByLabelText('Autoload'))
    const stored=JSON.parse(screen.getByTestId('definition').textContent??'{}') as OptionsPageDefinition
    expect(stored.menuTitle).toBe('Settings')
    expect(stored.parentKey).toBe('general')
    expect(stored.autoload).toBe(true)
  })

  it('surfaces definition validation errors accessibly',()=>{
    render(<OptionsPageDefinitionEditor value={{...page,key:'2bad',readCapability:''}} onValueChange={vi.fn()}/>)
    const alert=screen.getByRole('alert')
    expect(alert.textContent).toMatch(/normalized/i)
    expect(alert.textContent).toMatch(/read capability/i)
    expect(alert.getAttribute('tabindex')).toBe('0')
  })

  it('composes complete field editing for options values by group key',()=>{
    render(<ValuesHost/>)
    const input=screen.getByLabelText('Headline') as HTMLInputElement
    expect(input.value).toBe('Initial')
    fireEvent.change(input,{target:{value:'Updated'}})
    expect(screen.getByTestId('values').textContent).toContain('"headline":"Updated"')
  })
})
