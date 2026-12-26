# Finance and subscription reports

Definitions used by Finance → Profitability, Planning, Records & imports and Reconciliation, Finance → Subscriptions, and the matching product tabs. Amounts are integer USD cents. These are management reports, not accounting, payroll or tax records.

## Which revenue counts

Manual records and RevenueCat records can describe the same sale. Each product counts revenue from one source. Prism uses manual records when any exist, otherwise RevenueCat records. When both exist, the report asks the owner to choose under Profitability for that product. For manual revenue, record refunds with the Refunds category. They lower revenue and do not count as spending in budgets. RevenueCat revenue uses RevenueCat refunds only. Business totals add each product once. Payouts and bank deposits are cash movements and never add revenue.

## Profit statement

| Line                       | Definition                                                                                                                        |
| -------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| Gross revenue              | Sales in the month before refunds, tax and fees                                                                                   |
| Net revenue                | Gross revenue less refunds, net of refund reversals, and less sales tax reported by RevenueCat                                    |
| Store and payment fees     | Recorded fee expenses, otherwise payout statement fees, otherwise the RevenueCat commission estimate. The report names its source |
| Estimated proceeds         | Net revenue less fees                                                                                                             |
| Gross profit               | Proceeds less hosting, AI, storage and email costs                                                                                |
| Estimated operating profit | Gross profit less marketing, media, software, other and shared costs, before income tax                                           |

An empty revenue source leaves profit unavailable. The Home, product and Intelligence figures use this same statement: Monthly and Annual revenue are gross revenue, Net profit is estimated operating profit and Monthly expenses are costs and fees. A shared invoice counts once in business totals and by its saved split in product totals.

Per-subscription figures divide by active subscriptions observed at month end. Break-even divides non-direct costs by contribution per subscription. Acquisition cost divides recorded marketing costs by new subscriptions, including unpaid acquisition. Lifetime value is contribution MRR per subscription divided by monthly churn. It needs a fully covered month, at least 20 opening subscriptions and some churn.

## Planning

Forecasts fit a straight line to up to six consecutive closed months and need three. The low and high values are one prediction error either side. Cash flow uses revenue after refunds and tax, and treats it and costs as paid in the month recorded. The projected balance starts on the date the cash balance was entered, and needs a balance no older than a month before the forecast. The tax reserve is a percentage chosen by the owner, not a tax calculation. The simulator runs in the browser with `public/simulate.js`, recalculates on every change and saves nothing. "Start from records" copies last month's subscribers, churn and fixed costs into the form; everything else is typed. Its reserve applies to a total profit, never to a loss.

## Imports and currencies

Records CSV columns are `date`, `type` (`revenue` or `expense`), `amount` and `category`, with optional `currency`, `description` and `reference`. Dates are `YYYY-MM-DD` or `MM/DD/YYYY`. Bank CSV columns are `date`, `description` and `amount`, with money out negative. Files are limited to 1,000 rows and 250 KB. **Check file** runs the real import inside a transaction that is always rolled back, then lists new rows, rows already saved, problems and totals by currency. Import stays off while any row has a problem. One invalid row cancels the whole file. Importing a file again adds nothing. A sale, its fee and its refund may share one reference. A `€` or `£` amount needs the matching currency.

Other currencies need a saved exchange rate dated within the 35 days before the record. The original amount, rate and rate source stay with the record. Bank lines in other currencies are never added to USD totals.

Bank descriptions and account names mask digit sequences of eight or more before saving. A payout is reported as missing only when an imported statement covers its date. No bank is contacted.

## Corrections

Finance → Records & imports can remove a record, a usage cost, a payout and one posted month of a recurring expense. Finance → Recurring expenses can remove a recurring expense itself. Each needs a ticked confirmation and is written to the audit log. To correct an entry, remove it and record it again; its reference can be reused.

- Removing a shared usage cost also removes its split between products.
- Removing a payout returns its matched bank deposit to unmatched.
- Removing one posted month leaves the recurring expense and its schedule in place. Automatic posting does not go back to a month it has already reached, but the month can be posted by hand. A month posted early and then removed is posted when it falls due.
- Removing a recurring expense ends its automatic posting. Months already posted stay as ordinary expenses.

## Subscriptions

Metrics come from RevenueCat webhook events received since this feature was installed. Coverage starts at the first event and the report shows that date. Earlier subscriptions without a later event are missing. Churn and retention stay unavailable for a month that began before coverage. Customer identifiers are stored only as one-way digests, separately per product.

MRR spreads the USD price of each active paid term over its length. Trials, family sharing and refunded terms are excluded. Access during a store grace period counts as active. ARR is twelve times MRR.
