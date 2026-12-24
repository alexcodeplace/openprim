---
"@openprim/commerce-orders-react": minor
"@openprim/commerce-catalog-react": minor
---

The hooks turn the JSON of your server into dates and bigint amounts, as those for carts and reviews do. Your client returns what `response.json()` gives.

| Before | After |
| --- | --- |
| `listOrders: async (filter) => reviveOrderPage(await response.json())` in your `OrdersClient` | `listOrders: async (filter) => response.json()` |
| `getOrderById: async (id) => reviveOrder(await response.json())`, or null | `getOrderById: async (id) => response.json()`, or null |
| `getProductBySlug` and `getProductById` with `reviveProduct(await response.json())` in your `CatalogClient` | `response.json()`, or null |
| `listProducts: async (filter) => reviveProductPage(await response.json())` | `listProducts: async (filter) => response.json()` |
| the methods of `OrdersClient` and `CatalogClient` return `Promise<OrderView \| null>`, `Promise<Page<Product>>` and so on | `Promise<unknown>`. If you call your client without the hooks, use `reviveOrder`, `reviveOrderPage`, `reviveProduct` or `reviveProductPage` there |

A client that still calls these functions keeps working. An answer that is no order or product is in `error` as an `OrderWireError` or `ProductWireError`, and no longer breaks your page while it is drawn.
