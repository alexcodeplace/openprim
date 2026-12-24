import { markerType } from './marker.js'

export const search = markerType({
  name: 'core/search',
  defaults: { showLabel: true, placeholder: '', buttonPosition: 'button-outside', buttonUseIcon: false, tagName: '' },
  fields: ['label', 'buttonText'],
  order: [
    'label', 'showLabel', 'placeholder', 'width', 'widthUnit', 'buttonText', 'buttonPosition', 'buttonUseIcon', 'query', 'tagName',
    'ariaLabel',
  ],
  supports: ['align', 'anchor', 'className', 'color', 'typography', 'spacing', 'border', 'shadow', 'dimensions'],
  alignments: ['left', 'center', 'right'],
})
