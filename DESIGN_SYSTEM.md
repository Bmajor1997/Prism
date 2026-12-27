# Prism interface guide

Preserve the composition in [the approved dashboard](screens/demo-1188.png). Keep the subscriber count numerical. Never fill missing data with sample values or combine ledger amounts with provider reports. The [capture gallery](screens/completion/README.md) uses synthetic browser responses.

## Identity and components

Use the unmodified [36-unit master symbol](public/prism.svg) on both palettes. Its rounded 2.8-unit triangular outline runs from coral to violet. Pair it with the live Prism wordmark in expanded navigation and authentication. Center the symbol alone in the rail, compact header and loading indicator. Keep at least 4 px clear around the mark, preserve its aspect ratio and target 24 px or larger in the UI. The browser favicon can scale down to 16 px. Use this scalable source for future icon artwork.

Product badges are placeholders. In public/ui.js the identities map accepts an optional logo such as /example.webp and an accent key. Bundle reviewed local artwork through the server static allowlist first. Missing or failed artwork falls back to the initial. Coral, violet and amber are temporary. Official artwork and permanent palettes for all products remain deferred. Never infer device type from product name.

Use semantic elements, native selects and modal dialogs, shared editor helpers and labeled icon buttons. Outline icons use a 24-unit viewBox, 19 px display and 1.7 stroke. Maintain a 4 px spacing unit with 8/12/16/24 px steps, 40 px controls and 44 px mobile targets where practical. Use subtle borders, rounded surfaces and reserve shadows for floating layers. Keep ordinary transitions at 140 or 180 ms and honor reduced motion.

## Type and color

Use the rem-based type roles in public/style.css. Body leading is 1.45, compact headings 1.25, display tracking −0.025em. Use 400 for prose, 500 for navigation, 600 for hierarchy and 700 for emphasis. Use tabular numbers for financial and table data.

| Role                                | Token suffix after --type- | Desktop px    |
| ----------------------------------- | -------------------------- | ------------- |
| Greeting / primary metrics          | display / metric           | 30–32 / 30–36 |
| Page / workspace                    | page / workspace           | 26 / 24       |
| Secondary metric                    | secondary                  | 22            |
| Group / section                     | group / section            | 20 / 18       |
| Card / form input                   | card / input               | 15 / 16       |
| Body / navigation / table values    | body / nav / td            | 14            |
| Field labels / table headers        | label / th                 | 13            |
| Supporting text / badges / tooltips | support / status / tooltip | 12            |
| Caption                             | caption                    | 11            |

Dark surfaces use #101116, #15161E, #191B24 and #242631 with #2C2E3A borders. Text steps from #F5F5FA to #A3A5B6 and #797B8D. Use violet #A18AFF for actions and chart lines, mint #65D6B2 for positive results, coral #FF8B85 for danger and amber #F3B85E for caution. Use semantic variables so light surfaces use darker inks and accents. Pair color with meaningful text. The blocking appearance script restores theme and rail before workspace paint when local storage is available. Authenticated settings take precedence.

## Navigation and states

Overview, Marketing (including Marketing Studio), Products, Intelligence and Finance share the same shell with Integrations, Notifications and Settings. Select a product for headquarters. Use Overview shortcuts to inspect Analytics, Subscriptions, Marketing, Development, Product health, Feedback and Infrastructure. Scope data and editor options before rendering. Preserve selected month and product in navigation. For example, open `/#page=Products&section=Feedback&product=relish&month=2026-06` and unlock. Never put secrets or message bodies in navigation history.

Keep charts readable with focusable points and missing-data gaps. Use text for unavailable coverage and disconnected monitoring. Preserve keyboard focus on dialog dismissal. Keep errors near actions, announce changes and prevent duplicate submissions. Differentiate an empty collection from no filter matches. Check Escape, Tab, Ctrl/Cmd+K, browser history, text scaling and keyboard visibility after each layout change.

Cap the workspace at 1680 px. At 1160 px metrics wrap. At 950 px bottom navigation and More replace the fixed desktop sidebar. At 750 px stack dense panes and prioritize products above activity. Allow dense data to scroll within its region.

## Reports

Views on the server return data, and public/insight.js draws them. Report styles and scripts load with the first report, so they do not slow the first page. A view can return these parts:

- `cards` for metrics: label, value, unit, note and an optional change `{ change, lower, text }`. Set `lower` when a fall is good.
- `visuals` for everything purpose-built. `trend`, `bars`, `waterfall`, `funnel`, `heatmap` and `split` are charts in public/charts.js. `goals`, `list` and `article` are in public/blocks.js. Set `half` to place two beside each other.
- `tables` for records, exact comparison and CSV export. They start closed when a visual tells the story, unless `open` is set. A `pager` splits long lists.
- `forms` that open in a dialog. Mark one `primary`. Use `steps` and `in` for a guided form, `when` for a field that applies to some choices and `about` to explain the selected option. A form with `row` opens only from a record, through its `key`.
- `filters`, and `groups` when one report has several parts. Printing shows every part.

Chart series use `--s0`, `--s1` and `--s2` in that order. The three colors pass the contrast and color vision checks on the light and dark surfaces, so check them again before changing one. Never use more than three series in a chart. Mint, coral and amber mean status and never identify a series. Each chart has one axis that includes zero, a legend for two or more series, a gap for each missing value and a table with the same numbers. The arrow keys read each point of a chart over time. Draw a projection dashed, label it Forecast and show its range.

A goal bar shows progress to a target and a mark for the time that has passed. A limit shows the measured value and a mark for the highest allowed value, because a cost at 90% of its limit is not 90% complete.

Inline styles are refused by the content security policy. Place chart marks with SVG attributes.

Every CSV import is a form with `import`, `columns` and `optional`. It becomes a guided dialog: choose a file, review what the server found, import. Row buttons in a table use the `act` unit, which exports leave out. `pairs` shows two records of the same money side by side, `facts` a short list of figures, and `simulator` is the only block that calculates in the browser; it must stay labeled Hypothetical.

`sources`, `signals`, `timeline` and `campaigns` live in `public/boards.js`. Use `sources` wherever a report depends on a connected provider, so freshness reads the same on every page. A `list` item can copy text with `["copy", text, label]` and open filtered records with `["load", query, label]`; `part` in the query names the tab to open.

`proof`, `emails`, `flow`, `queue` and `people` live in `public/outbox.js` and serve everything that waits or is sent. A `proof` is always escaped text. Long stages and lists have pages, and their counts cover every page. A form can hold a `panel`, which shows a block for the chosen value, and a `summary`, which lists the choices before the last button. A `video` field previews the file on the device.

## Verification

Use Node 24, npm ci and npx playwright install chromium. Run npm start for local review. Run npm run test:browser for behavioral checks and the 390, 768 and 1440 px gallery. Run `PRISM_MATRIX=1 npm run test:browser -- design.spec.js` for all ten sizes. `PRISM_MATRIX=1` also runs browser/journeys.spec.js in Firefox and WebKit, which CI installs. Review test-results before another Playwright run. browser/reports.spec.js opens every report in a second workspace that browser/seed.js fills with synthetic records. It checks accessibility, overflow and script errors in both themes. Browser fixtures use a fixed clock, UTC, en-US and intercepted state exclusively in tests. Compare the approved Home and product views visually before accepting new baselines. Investigate layout, font and chart changes before replacing any image. Automated accessibility checks supplement keyboard and assistive technology review.
