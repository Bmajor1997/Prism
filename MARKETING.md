# Marketing measurement

Marketing → Marketing Analytics compares products. Choose a product to see campaigns, channels, tracked links and reviews.

- **Tracked links.** Each campaign gets one identifier that is unique within its product. Links must use HTTPS and keep their existing parameters.
- **Costs.** Record a marketing expense in Finance → Records & imports and choose the campaign, or import an advertising report. An import adds each campaign, channel and day to Finance once. Advertising accounts are not connected, and Prism cannot start or change advertisements.
- **Direct revenue.** Manual revenue records that name a campaign. RevenueCat sales carry no campaign, so they are never direct.
- **Estimated revenue.** Tracked conversions multiplied by the month's average first payment. Used only when the campaign has no direct revenue.
- **Unattributed revenue.** Product revenue left after direct and estimated amounts, never below zero.
- **Conversions.** PostHog first touch when a report exists, otherwise GA4 sessions, otherwise the advertising report. Sources are never added together.
