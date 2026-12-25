# Email delivery

Email stays off until every item below is in place. Development and tests never contact Resend.

## Owner setup

1. The operator sets `PRISM_EMAIL_DELIVERY=enabled`, `PRISM_ORIGIN` to the public HTTPS address and `PRISM_VAULT_KEY`.
2. Verify a sending domain in Resend. Resend's current plan limits and prices apply. Prism never changes a plan.
3. Connect the Resend key under Integrations → Accounts and assign the domain to the product.
4. In Marketing → Email marketing, choose the product and save the sender name, address and postal address.
5. Add the webhook address shown there to Resend and save its signing secret. Turn on open and click tracking in Resend only if wanted.

## Sending

A template is copied into a draft. Approval needs the exact number of eligible recipients and a separate confirmation. It covers one version of the message, segment and sender. Changing the sender stops approved email. Drafts show their full text before approval and can be discarded. `{{name}}` becomes the contact's name, or "there" without one.

Only subscribed contacts with recorded consent are eligible. Consent and suppression are checked again before each message. Every message has a visible unsubscribe link, one-click unsubscribe headers and the postal address.

- **Welcome** emails go to people who consent after approval, after the chosen number of days. Imported people are not enrolled, because their consent can be years old. Several emails with different waits form a sequence.
- **Re-engagement** goes once to people who received an earlier email and have no recorded open or click for at least 14 days. It does nothing until tracking has recorded activity.

Unanswered requests retry with the same idempotency key for up to 23 hours, then are marked unknown and not sent again. A refused message, such as over a quota, waits and is tried again. One-time email not sent within seven days of its start time is closed.

The Email marketing tab has six parts: Campaigns, Automations, Audiences, Templates, Delivery and Sender. Preparing and approving each go step by step. The owner types the recipient number, and Prism never fills it in. Previews are text only, so a message cannot run or load anything in Prism. Accepted by Resend, confirmed delivered, failed and unknown are always counted separately.

## Suppression and removal

Unsubscribes, permanent bounces and complaints stop all later email for that product. New explicit consent can lift an unsubscribe, but not a bounce or complaint. A bounce or complaint also replaces an earlier unsubscribe. Removing a contact deletes the address and history and keeps only one-way digests, so unsubscribe links in earlier emails still work.

Marketing → Audience lists every contact. Search by name or address, or filter by state and tag. Each person shows one state: subscribed, pending consent, unsubscribed, suppressed, permanent bounce or spam complaint. The consent history and the last email stand beside it. Contacts are added, imported and removed there.

Contact CSV columns are `email` and `consent`, with optional `name` and `tags`. Rows without consent text, or whose text begins with a refusal such as "no", stay pending. Text such as "unsubscribed" records an opt-out, also for a person already on record. An import never adds consent to an existing person.

## After restoring a backup

A backup contains the queue and opt-outs of its own time. Start the restored server with `PRISM_EMAIL_DELIVERY` unset. Compare it with Resend, stop emails that were already sent, and record later opt-outs and complaints. Only then enable delivery again.

## Verification status

Requests, retries, signatures and suppression are tested with fixtures. No real email has been sent.
