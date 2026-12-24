import { useState } from 'react'
import { describe, expect, it } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import type { ResolvedAnyFieldDefinition, RuntimeFieldValueMap } from '@openprim/fields'
import { CompleteFieldValuesEditor } from './complete-editor.js'
import { createReactFieldSurfaceRegistry, type ReactFieldSurfaceAdapter } from './surface-registry.js'

const custom:ResolvedAnyFieldDefinition={key:'rating',name:'rating',label:'Rating',type:'vendor:rating',settings:{max:5},required:true}
const adapter:ReactFieldSurfaceAdapter={
  type:'vendor:rating',contractVersion:'1',responsive:{fullWidth:false,minimumInlineSize:160},a11y:{labelStrategy:'field',description:'Numeric rating control'},
  focusTarget:(container)=>container.querySelector('input'),
  editor:({value,onValueChange,inputId,describedBy,invalid,disabled})=><input id={inputId} aria-label="Custom rating" aria-describedby={describedBy} aria-invalid={invalid||undefined} disabled={disabled} type="number" value={typeof value==='number'?value:''} onChange={(event)=>onValueChange(Number(event.currentTarget.value))}/>,
  readOnlyDisplay:({value})=><output>{String(value??'')}</output>,
}
function Host({registry,readOnly=false}:{registry?:ReturnType<typeof createReactFieldSurfaceRegistry>;readOnly?:boolean}){const [value,setValue]=useState<RuntimeFieldValueMap>({rating:2});return <><CompleteFieldValuesEditor fields={[custom]} value={value} onValueChange={setValue} readOnly={readOnly} adapters={{surfaceRegistry:registry}}/><output data-testid="value">{JSON.stringify(value)}</output></>}

describe('React field surface registry',()=>{
  it('is immutable, ordered, and rejects duplicate/non-namespaced adapters',()=>{
    const registry=createReactFieldSurfaceRegistry({extensions:[adapter]})
    expect(registry.types).toEqual(['vendor:rating'])
    expect(registry.resolve('vendor:rating').kind).toBe('supported')
    expect(()=>createReactFieldSurfaceRegistry({extensions:[adapter,adapter]})).toThrow(/Duplicate/)
    expect(()=>createReactFieldSurfaceRegistry({extensions:[{...adapter,type:'rating'}]})).toThrow(/namespaced/)
  })

  it('renders a registered custom editor with error binding',()=>{
    const registry=createReactFieldSurfaceRegistry({extensions:[adapter]})
    render(<Host registry={registry}/>)
    const input=screen.getByLabelText('Custom rating')
    fireEvent.change(input,{target:{value:'4'}})
    expect(screen.getByTestId('value').textContent).toContain('"rating":4')
  })

  it('returns a typed unsupported-surface UI instead of falling back to text',()=>{
    render(<Host/>)
    const alert=screen.getByRole('alert')
    expect(alert.getAttribute('data-field-surface-error')).toBe('unsupported-surface')
    expect(screen.queryByLabelText('Custom rating')).toBeNull()
  })

  it('uses the adapter read-only display when the surface is read-only',()=>{
    const registry=createReactFieldSurfaceRegistry({extensions:[adapter]})
    render(<Host registry={registry} readOnly/>)
    expect(screen.getByText('2')).toBeTruthy()
    expect(screen.queryByLabelText('Custom rating')).toBeNull()
  })
})
