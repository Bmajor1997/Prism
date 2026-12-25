# Marketing measurement

Marketing → Marketing Analytics compares products. Choose a product to see campaigns, channels, tracked links and reviews.

- **Tracked links.** The form previews the exact address that will be saved, using the same code in `public/links.js`. Prism does not count clicks. Each campaign gets one identifier that no other campaign shares. Links must use HTTPS. Other parameters keep their exact text, and tracking parameters from earlier links are replaced.
- **Costs.** Record a marketing expense in Finance → Records & imports and choose the campaign, or import an advertising report. An import keeps one cost for each campaign, channel and day in Finance. A later report for the same day corrects it, and removing the Finance record allows the day to be imported again. Add a `currency` column for amounts that are not in US dollars. Campaign cost counts only the Marketing category. Advertising accounts are not connected, and Prism cannot start or change advertisements.
- **Direct revenue.** Manual revenue records that name a campaign, less refunds that name it. RevenueCat sales carry no campaign, so they are never direct.
- **Trends.** Twelve months of cost, revenue, people and conversions for each campaign, under Marketing Analytics → Campaigns. Records and estimates are separate measures. So are conversions from different sources. A month without a saved report stays empty and is never drawn as zero.
- **Estimated revenue.** The campaign's share of the month's first payments, by people who finished the PostHog funnel. Campaigns together never claim more than those payments. Used only when the campaign has no direct revenue. Key events and advertising reports are not used, because they count actions and not customers.
- **Unattributed revenue.** Product revenue left after direct and estimated amounts, never below zero.
- **Conversions.** PostHog first touch when a funnel is saved, otherwise GA4 sessions, otherwise the advertising report. One source answers for all campaigns of a month. Conversions reported by an advertising platform are always listed under Advertising delivery.
