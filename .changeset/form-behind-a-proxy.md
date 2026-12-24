---
"@openprim/forms": patch
---

Behind a proxy that ends https, `backWithErrors` sends its cookie with `Secure` and goes back to the page of the form.

`defineForm` and `parseForm` refuse a field with a type that does not exist. The code of that error is `bad-type`.
