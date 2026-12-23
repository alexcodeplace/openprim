---
"@openprim/billing": minor
---

The PayPal adapter tells you more about refunds, and accepts the charge keys that `@openprim/commerce-checkout` makes.

- `captureOrder` and `readCapture` return the `refunds` that PayPal lists for the order, also those made at PayPal's own site. `paypalRefundReference` tells you which of them are yours, `paypalEventRefund` reads the refund from its webhook event, and `paypalCaptureId` which payment it came from.
- When PayPal refuses a refund and sent nothing, `refund` throws `RefundFailedError` with PayPal's reason. It was a `PaypalApiError` with status 422.
- A charge key with more than the 108 characters that PayPal takes gets a clear error before the request.
