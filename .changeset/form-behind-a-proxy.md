---
"@openprim/forms": patch
---

Behind a proxy that ends https, `backWithErrors` sends its cookie with `Secure` and goes back to the page of the form. The proxy says so with `X-Forwarded-Proto`, or the browser, for a form on a page of the same host.
