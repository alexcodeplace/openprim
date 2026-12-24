import type {
  SimpleFieldDefinition,
  SimpleFieldGroup,
  SimpleFieldValue,
} from './model.js'
import {
  canonicalFieldGroupHash,
  parseFieldDefinitionVersion,
  type AnyFieldDefinition,
  type FieldDefinitionVersion,
  type FieldGroup,
  type FieldsDefinitionOrigin,
  type FieldValueNodeRow,
} from './schema.js'

function plainDefault(value: SimpleFieldValue | undefined): unknown {
  if (value === undefined) return undefined
  if (value instanceof Date) return value.toISOString()
  if (Array.isArray(value)) return value.map((item) => plainDefault(item as SimpleFieldValue))
  if (typeof value === 'object' && value !== null) {
    const output: Record<string, unknown> = {}
    for (const [key, child] of Object.entries(value)) {
      output[key] = child instanceof Date ? child.toISOString() : child
    }
    return output
  }
  return value
}

function sharedField(
  field: SimpleFieldDefinition,
): {
  key: string
  name: string
  label: string
  instructions?: string
  required?: boolean
  defaultValue?: unknown
} {
  const defaultValue = plainDefault(field.defaultValue)
  return {
    key: field.key,
    name: field.key,
    label: field.label || field.key,
    ...(field.help ? { instructions: field.help } : {}),
    ...(field.required == null ? {} : { required: field.required }),
    ...(defaultValue == null ? {} : { defaultValue }),
  }
}

/** Groups from the older tables can have `null` and empty texts where a full definition wants none. */
export function legacyFieldToFinalDefinition(field: SimpleFieldDefinition): AnyFieldDefinition {
  const shared = sharedField(field)
  switch (field.type) {
    case 'text':
      return {
        ...shared,
        type: 'text',
        settings: {
          ...(field.maxLength == null ? {} : { maxLength: field.maxLength }),
          ...(field.pattern ? { pattern: { source: field.pattern } } : {}),
        },
      } as AnyFieldDefinition
    case 'textarea':
      return {
        ...shared,
        type: 'textarea',
        settings: {
          newline: 'preserve',
          ...(field.maxLength == null ? {} : { maxLength: field.maxLength }),
        },
      } as AnyFieldDefinition
    case 'number':
      return {
        ...shared,
        type: 'number',
        settings: {
          ...(field.min == null ? {} : { min: field.min }),
          ...(field.max == null ? {} : { max: field.max }),
          ...(field.integer == null ? {} : { integer: field.integer }),
        },
      } as AnyFieldDefinition
    case 'boolean':
      return { ...shared, type: 'boolean', settings: {} } as AnyFieldDefinition
    case 'select': {
      // An option without a value means that nothing is chosen, which every field allows now.
      const choices = Object.fromEntries(field.options.filter(({ value }) => value !== '').map(({ value, label }) => [value, label || value]))
      return {
        ...shared,
        type: 'select',
        settings: {
          choices,
          ...(field.multiple == null ? {} : { multiple: field.multiple }),
        },
      } as AnyFieldDefinition
    }
    case 'date':
      return {
        ...shared,
        type: 'date',
        settings: {
          inputFormat: 'yyyy-MM-dd',
          displayFormat: 'yyyy-MM-dd',
          returnFormat: 'yyyy-MM-dd',
        },
      } as AnyFieldDefinition
    case 'color':
      // The short form has always taken a colour with transparency.
      return { ...shared, type: 'color', settings: { alpha: true } } as AnyFieldDefinition
    case 'url':
      return {
        ...shared,
        type: 'url',
        settings: { schemes: ['http', 'https'] },
      } as AnyFieldDefinition
    case 'email':
      return { ...shared, type: 'email', settings: {} } as AnyFieldDefinition
    case 'media': {
      const settings = {
        ...(field.accept?.length ? { mimeTypes: [...field.accept] } : {}),
        return: 'ref' as const,
      }
      return field.multiple
        ? ({ ...shared, type: 'gallery', settings } as AnyFieldDefinition)
        : ({ ...shared, type: 'file', settings } as AnyFieldDefinition)
    }
    case 'relationship':
      return {
        ...shared,
        type: 'relationship',
        settings: {
          entityTypes: [field.targetEntityType],
          return: 'ref',
          ...(field.multiple === false ? { max: 1 } : {}),
        },
      } as AnyFieldDefinition
  }
}

export function legacyFieldGroupToFinalDefinition(group: SimpleFieldGroup): FieldGroup {
  const location = [[
    { parameter: 'entityType', operator: 'eq' as const, value: group.location.entityType },
    ...(group.location.subType == null
      ? []
      : [{ parameter: 'subType', operator: 'eq' as const, value: group.location.subType }]),
  ]]

  return Object.freeze({
    key: group.key,
    title: group.label || group.key,
    fields: Object.freeze(group.fields.map(legacyFieldToFinalDefinition)),
    location: Object.freeze(location.map((rules) => Object.freeze(rules))),
    ...(group.position == null ? {} : { order: group.position }),
    active: true,
  }) as FieldGroup
}

export async function materializeLegacyFieldDefinitionVersion(
  group: SimpleFieldGroup,
  origin: FieldsDefinitionOrigin = 'db',
): Promise<FieldDefinitionVersion> {
  const definition = legacyFieldGroupToFinalDefinition(group)
  const canonicalHash = await canonicalFieldGroupHash(definition)
  return parseFieldDefinitionVersion({
    groupKey: definition.key,
    revision: 1,
    canonicalHash,
    definition,
    createdAt: new Date(0),
    origin,
  })
}

export interface FieldDefinitionReference {
  readonly groupKey: string
  readonly revision: number
}

export function referencedFieldDefinitionVersions(
  nodes: readonly FieldValueNodeRow[],
): readonly FieldDefinitionReference[] {
  const refs = new Map<string, FieldDefinitionReference>()
  for (const node of nodes) {
    const key = `${node.groupKey}\u0000${node.definitionRevision}`
    refs.set(key, Object.freeze({ groupKey: node.groupKey, revision: node.definitionRevision }))
  }
  return Object.freeze([...refs.values()].sort((left, right) =>
    left.groupKey.localeCompare(right.groupKey) || left.revision - right.revision,
  ))
}
