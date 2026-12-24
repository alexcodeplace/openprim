// packages/commerce-catalog-react/src/useProductById.tsx
import type { Product, ReadOpts } from '@openprim/commerce-catalog'
import { useCatalogContext } from './CatalogProvider.js'
import { reviveProduct } from './revive.js'
import { useAsyncResource } from './useAsyncResource.js'

export function useProductById(
  id: string,
  opts?: Partial<ReadOpts>,
  seed?: { initialData?: Product | null },
): { product: Product | null; loading: boolean; error: Error | null; reload: () => void } {
  const { client } = useCatalogContext('useProductById')
  const audience = opts?.audience ?? 'public'
  const readOpts: ReadOpts = { ...opts, audience }
  const key = `id:${id}|${audience}|${opts?.vendorId ?? ''}|${opts?.now?.getTime() ?? ''}`
  const fetcher = () => client.getProductById(id, readOpts).then((product) => product === null ? null : reviveProduct(product))
  const { data, loading, error, reload } = useAsyncResource<Product | null>(fetcher, key, seed)
  return { product: data, loading, error, reload }
}
