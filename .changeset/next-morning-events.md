---
"@openprim/billing": minor
---

The signature of a Morning webhook covers its body, so the body says what an event is about and names it.

| Before | After |
| --- | --- |
| `event.eventId` of an event with the kind `other` is `delivery:` and the ID of the delivery | `body:` and a hash of the body. The same message counts once, whatever its delivery is called |
| a message without the header `x-webhook-delivery-id` is refused | it is read like any other |
| a message with the topic `payment/received` is a payment | the same, unless its body is about a document, an expense or a sale page. Then it is `other` |

Payments keep their `eventId`, such as `payment:6f708192`, so none is booked twice. An `other` event from before the update that Morning sends again after it reaches your `dispatch` once more.
