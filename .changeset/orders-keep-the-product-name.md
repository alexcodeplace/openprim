---
"@openprim/commerce-checkout": patch
---

Orders made by `startCheckout`, `stripeCheckout` and `paypalCheckout` keep the name of each product in `title`, so a list of orders can say what was bought. A name of more than 500 characters is cut.
