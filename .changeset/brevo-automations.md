---
"@openprim/marketing": minor
---

`createAutomation` with `@openprim/marketing/brevo` throws an `UnsupportedOperation`, and `adapter.supports.automation` is `false`. Brevo starts an automation on a list for everybody who joins it, with or without consent. Make the automation in Brevo with a custom event as the trigger, and send the event for the people who may get it. Automations that exist in your Brevo account are not changed.

If you wrote an adapter of your own, its new field `unsupported` can say what to use instead of a capability that is missing.
