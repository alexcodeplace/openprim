/**
 * commerce blueprint · wiring seam for `@openprim/fields` composed with catalog.
 *
 * Host-owned glue: create the fields tables on the same PGlite client the catalog fixture
 * uses, then expose facetedProductList — the ONLY place fields + catalog meet.
 */
import { drizzle } from 'drizzle-orm/pglite'
import type { PGlite } from '@electric-sql/pglite'
import {
  fieldsSchema,
  pushSchema,
  queryEntities,
  registerFieldGroups,
  type Actor as FieldsActor,
  type Facet,
  type FieldsSchema,
  type SimpleFieldGroup,
} from '@openprim/fields'
import {
  listProducts,
  type CatalogFilter,
  type CatalogSchema,
  type Page,
  type Product,
} from '@openprim/commerce-catalog'
import type { Querier, TransactionalDatabase } from '@openprim/db'
import { createCommerceCatalogDb, type CatalogDb } from './catalog.js'

export type FieldsDb = TransactionalDatabase<FieldsSchema>

/** Code-defined group the commerce blueprint mounts for product entries. */
export const productAttrsGroup: SimpleFieldGroup = {
  key: 'product_attrs',
  label: 'Attributes',
  location: { entityType: 'product' },
  fields: [{ type: 'text', key: 'color', label: 'Color' }],
}

export type SeededCommerceFaceting = {
  client: PGlite
  catalogDb: CatalogDb
  fieldsDb: FieldsDb
  fieldsEditor: FieldsActor
}

export async function createCommerceFacetingDb(): Promise<SeededCommerceFaceting> {
  const { client, catalogDb } = await createCommerceCatalogDb()
  const fieldsDb = drizzle(client, { schema: fieldsSchema }) as unknown as FieldsDb
  await pushSchema(fieldsDb)
  await registerFieldGroups(fieldsDb, [productAttrsGroup])
  return {
    client,
    catalogDb,
    fieldsDb,
    fieldsEditor: { userId: 'faceting-editor', capabilities: ['fields.edit'] },
  }
}

/**
 * Compose fields candidate-set query → catalog page. Propagates `capped` (correctness
 * boundary: capped ⇒ result NON-authoritative; UI shows "first N", never the full set).
 */
export async function facetedProductList(
  fieldsDb: FieldsDb,
  catalogDb: Querier<CatalogSchema>,
  facet: { entityType: 'product'; facets: Facet[]; limit?: number },
  catalogFilter: Omit<CatalogFilter, 'entityIds'>,
): Promise<{ page: Page<Product>; capped: boolean }> {
  const { entityIds, capped: engineCapped } = await queryEntities(fieldsDb, facet)
  const page = await listProducts(catalogDb, { ...catalogFilter, entityIds })
  return { page, capped: engineCapped || (page.entityIdsCapped ?? false) }
}