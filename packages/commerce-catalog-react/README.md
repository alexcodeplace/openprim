# @openprim/commerce-catalog-react

React hooks for product pages and lists.

More on the package page: [openprim.net/packages/commerce-catalog-react](https://openprim.net/packages/commerce-catalog-react)

```sh
npm install @openprim/commerce-catalog-react @openprim/util react react-dom
```

```tsx
import { useProductBySlug, useProductList, type CatalogClient } from '@openprim/commerce-catalog-react'
import { httpJson } from '@openprim/util/calls/browser'

const api = httpJson('/api/products')

/** Your routes. For a product that is not there they answer `null`. */
const catalog: CatalogClient = {
  getProductBySlug: (slug) => api.get(`/by-slug/${encodeURIComponent(slug)}`),
  getProductById: (id) => api.get(`/${encodeURIComponent(id)}`),
  listProducts: ({ category, cursor }) => api.get('', { query: { category, cursor } }),
}

export function ProductTitle({ slug }: { slug: string }) {
  const { data: product, loading, error } = useProductBySlug(catalog, slug)
  if (loading) return <p>Loading</p>
  if (error) return <p role="alert">{error.message}</p>
  return <h1>{product?.title ?? 'Not found'}</h1>
}

export function Shirts() {
  const { items, hasMore, loadMore, loadingMore } = useProductList(catalog, { audience: 'public', category: 'shirts' })
  return (
    <>
      <ul>{items.map((product) => <li key={product.id}>{product.title}</li>)}</ul>
      {hasMore && <button disabled={loadingMore} onClick={() => loadMore()}>Show more</button>}
    </>
  )
}
```

Both take what your server has loaded already: `useProductBySlug(catalog, slug, { initialData: product })`. Then the product is in the first HTML, and
the browser asks for nothing. `reload()` asks again.

With `total: true` in the filter, `useProductList` has a `total`, too.

Your routes decide which products a visitor can see. Send the prices as text, because JSON has no bigint. The hooks
turn them back, and the dates, too:

```ts
const body = JSON.stringify(page, (_key, value) => typeof value === 'bigint' ? value.toString() : value)
return new Response(body, { headers: { 'content-type': 'application/json' } })
```
