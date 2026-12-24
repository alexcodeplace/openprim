export type EntityType = string
export type EntityId = string
export interface EntityRef { entityType: EntityType; entityId: EntityId }

/** Any record of yours: a product, a page, a customer. */
export interface RecordRef {
  readonly type: string
  readonly id: string
}
export const toEntity = ({ type, id }: RecordRef): EntityRef => ({ entityType: type, entityId: id })

/*
 * Field groups in their short form, for the usual fields. `defineFieldGroup` makes full definitions of them. The older tables hold
 * this form too.
 */
export type SimpleMediaRef = { key: string; url?: string; mime?: string; meta?: Record<string, unknown> }
export type SimpleScalar = string | number | boolean | Date | SimpleMediaRef | EntityRef
export type SimpleFieldValue = SimpleScalar | SimpleScalar[]

interface SimpleField { key: string; label: string; required?: boolean; help?: string; defaultValue?: SimpleFieldValue }
export type SimpleFieldDefinition = SimpleField & (
  | { type: 'text'; maxLength?: number; pattern?: string }
  | { type: 'textarea'; maxLength?: number }
  | { type: 'number'; min?: number; max?: number; integer?: boolean }
  | { type: 'select'; options: { value: string; label: string }[]; multiple?: boolean }
  | { type: 'media'; accept?: string[]; multiple?: boolean }
  | { type: 'relationship'; targetEntityType: EntityType; multiple?: boolean }
  | { type: 'boolean' | 'date' | 'color' | 'url' | 'email' }
)

export interface SimpleFieldGroup {
  key: string
  label: string
  /** The kind of record it is for: `{ entityType: 'product' }`. `subType` narrows it down. */
  location: { entityType: EntityType; subType?: string }
  fields: SimpleFieldDefinition[]
  position?: number
}

export type Facet =
  | { field: string; op: 'eq' | 'in'; value: string | string[] }
  | { field: string; op: 'eq' | 'lt' | 'lte' | 'gt' | 'gte'; value: number }
  | { field: string; op: 'between'; min: number; max: number }
  | { field: string; op: 'has-ref'; refType: EntityType; refId: EntityId }
