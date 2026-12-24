---
"@openprim/commerce-checkout-react": patch
---

When another tab is paying for the same cart, `submit` always shows the phase `settling`, also after `cart_changed` and `stale`. Before, the page showed nothing then.
