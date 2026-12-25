# Email delivery

Email stays off until every item below is in place. Development and tests never contact Resend.

## Owner setup

1. The operator sets `PRISM_EMAIL_DELIVERY=enabled`, `PRISM_ORIGIN` to the public HTTPS address and `PRISM_VAULT_KEY`.
2. Verify a sending domain in Resend. Resend's current plan limits and prices apply. Prism never changes a plan.
3. Connect the Resend key under Integrations → Accounts and assign the domain to the product.
4. In Marketing → Email marketing, choose the product and save the sender name, address and postal address.
5. Add the webhook address shown there to Resend and save its signing secret. Turn on open and click tracking in Resend only if wanted.

## Sending

A template is copied into a draft. Approval needs the exact number of eligible recipients and a separate confirmation. It covers one version of the message, segment and sender. Changing the sender stops approved email.

Only subscribed contacts with recorded consent are eligible. Consent and suppression are checked again before each message. Every message has a visible unsubscribe link, one-click unsubscribe headers and the postal address.

- **Welcome** emails go to people who consent after approval, after the chosen number of days. Several emails with different waits form a sequence.
- **Re-engagement** goes once to people who received an earlier email and have no recorded open or click for at least 14 days. It does nothing until tracking has recorded activity.

Temporary failures retry with the same idempotency key for up to 23 hours. After that an unconfirmed message is marked failed or unknown and is not sent again.

## Suppression and removal

Unsubscribes, permanent bounces and complaints stop all later email for that product. New explicit consent can lift an unsubscribe, but not a bounce or complaint. Removing a contact deletes the address and history and keeps only a one-way digest of the opt-out.

Contact CSV columns are `email` and `consent`, with optional `name` and `tags`. Rows without consent text stay pending. An import never changes an existing person's decision.

## Verification status

Requests, retries, signatures and suppression are tested with fixtures. No real email has been sent.
