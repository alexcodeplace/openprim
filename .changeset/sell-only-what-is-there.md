---
"@openprim/inventory": patch
---

The README and the description of `allowNegative` say what `postIssue` does when the stock is too low: it sells more than there is, unless you pass `allowNegative: false`. Then it throws an `OversoldError`.
