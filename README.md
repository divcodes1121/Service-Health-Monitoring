# Service health: a morning dashboard

The page an operations lead opens first. It answers three questions in under a minute: **is anything broken, is it getting worse, and what is it costing?**

[![Deploy with Vercel](https://vercel.com/button)](https://vercel.com/new/clone?repository-url=https%3A%2F%2Fgithub.com%2Fdivcodes1121%2FService-Health-Monitoring)

![Above the fold: a written headline and the search incident with 30-day charts, beside a daily health strip for every service and data quality at a glance](docs/dashboard.png)

![Service drawer in dark mode: health verdict, 30-day health strip, four small charts, data issues for the service](docs/drawer.png)

## Run it

```bash
npm start    # http://localhost:3000
npm test     # 63 tests, Node's built-in runner
```

Needs Node 18.17 or later. There are **no dependencies**, so `npm install` is not required. Set the `PORT` environment variable to use a different port.

## What the page says about this data

> **search (ap-southeast-1) is critical.** 2.70% of its requests failed in the last week, up from 0.84% the week before (3.2×). Its p95 latency is 1,102 ms, up from 264 ms (4.2×).
>
> - **When:** first elevated on **Wed 21 Oct**, critical from Fri 23 Oct, and still getting worse. On 30 Oct it reached 3.59% errors and 1,389 ms.
> - **How bad:** about **36,000 more requests failed than normal** since 21 Oct (50,809 failed; its normal 0.64% rate would have meant about 14,800).
> - **Not load:** its traffic is steady (−2.6% week on week), so the cause is more likely inside search or one of its dependencies.

The page finds all of this on its own. Nothing is hard-coded to search. The other seven services are normal.

The platform-wide error rate is up 72% (0.35% → 0.60%). Leave search out and the other seven services' error rate actually *fell* 8.6%, so one service accounts for the whole rise. That is the first thing to act on.

## The page, top to bottom

Everything someone acts on sits above the fold. The left column is what to do; the right column is the evidence.

| Section | What it is for |
|---|---|
| **Headline** | One sentence written from the data, e.g. "1 of 8 services needs attention", then what changed, since when, its cost in failed requests, and that everything else is normal. This is the first thing to read. "Copy summary" puts it on the clipboard as plain text with a link, ready to paste into a team channel. |
| **Needs attention** | One card per flagged service, with five parts:<br>• each metric as before → after, and how many times worse<br>• the **impact**: extra failed requests compared with the service's normal rate<br>• a **timeline**: first elevated → turned critical → worst day<br>• a **load check**: whether traffic explains it<br>• two 30-day charts with the bad days shaded and a dashed **normal** line<br>"Details" opens the service drawer; "Show only search" filters the page, with Undo. When nothing is flagged, it shows a designed all-clear card instead. |
| **Daily health** | One square per service per day: normal, elevated, critical or no data. You can see search slide into the red, and web-gateway's missing day, at a glance. Hover a square for that day's numbers. Days outside the selected period are faded. |
| **Data quality at a glance** | What was wrong with the file and what was done, in one line per issue, linking to the full log. |
| **Three key numbers** | Each one answers a question someone can act on (see below). Each has a small chart of this period (solid) against the previous one (dashed). Hover for each day's value next to the previous period's. |
| **Daily trend** | Error rate, p95, requests or spend per service. Flagged services are drawn in color and the rest in grey. The days since a problem started are shaded and labelled, and weekends are shaded. With one service in focus, its normal level is drawn as a dashed line. Can be shown as a table. |
| **Services table** | Every service with its status, values and change. Sortable. Click a row to open its drawer: health verdict, 30-day strip, four small charts with normal lines, and the data issues that affected it. <kbd>J</kbd>/<kbd>K</kbd> steps through services, worst first. |
| **Data quality** | Every problem found in the file and exactly how it was handled. "View" jumps to the affected days. |
| **Daily records** | The cleaned rows behind everything, with flags, plus a CSV download. |

**Shortcuts:**
- <kbd>Ctrl</kbd>/<kbd>⌘</kbd> + <kbd>K</kbd> opens a command menu to jump to a service, period, chart or action.
- <kbd>/</kbd> focuses the filter box.
- <kbd>J</kbd>/<kbd>K</kbd> moves to the next or previous service in the drawer.
- <kbd>Esc</kbd> closes anything that is open.
- The theme follows the system, or can be set to light or dark.
- Printing, or "Save as PDF" from the command menu, gives a clean light-theme report.
- If the data is more than a day old, the header says how old (this file is 32 days old as of writing).

**The three numbers and the decision each supports**

| Number | Question | Decision |
|---|---|---|
| **Error rate** (all errors ÷ all requests) | Are more requests failing than last week? | Escalate, or carry on with the day |
| **Spend**, plus cost per 1M requests | Is cost growing faster than traffic? | Raise it with the service owner, or leave it |
| **Traffic** (requests per day) | Is demand normal? | A drop points to an upstream outage or a lost client. A surge means checking capacity. |

I left latency out of the headline numbers on purpose. p95 values from different services can't be combined into a meaningful single figure, so p95 is shown per service only.

**Filters** sit in one sticky bar: period (7, 14 or 30 days, or a validated custom range), services (a multi-select with "Only" shortcuts) and free-text search over service name and region. All of it lives in the URL, along with an open service drawer, so any view can be bookmarked or shared with the copy-link button. Data changes cross-fade where the browser supports the View Transitions API.

## Rough edges in the data, and what I did

The file has 241 rows. 239 are used, and 7 issues are handled. The rule: **fix what is unambiguous, don't guess at what isn't, and never let a bad value quietly change a total.**

| Issue | Where | What I did | Why |
|---|---|---|---|
| **Row with a wrong service name** | 19 Oct, `"Payments-API"` | **Excluded it.** The row with the correctly spelled name is kept, and the page says why. | Lower-casing the name would make it a *second* payments-api row for that day and show a fake 7× traffic spike. Its traffic (588k), p95 (46 ms) and cost per request ($250 per 1M) match **web-gateway**, the only service with no row that day. The page reports that as the likely cause, but **does not move the row**. That needs the data owner's confirmation. |
| Exact duplicate row | 12 Oct, payments-api | Dropped the copy. | It would have counted the day twice. |
| Negative cost (−$130.28) | 9 Oct, search | Treated as **unknown**. Left out of spend, and every place that excludes it says so. | It looks like a sign flip, but I didn't guess. Using $0 or the absolute value would both be inventing data. |
| `p95_ms: null` | 5 Oct media-resize, 15 Oct auth-api | Left as a gap. The p95 summary is the median of the days that have a value. | Treating it as zero would drag the median down. |
| Missing day | 19 Oct, web-gateway | Shown as a gap in charts. Per-day averages count only days with data. | Otherwise the week would look like a traffic drop. Combined totals are not drawn on days when a service is missing. |
| Row out of date order | 25 Oct ledger, listed among the 26 Oct rows | Sorted on load. | Harmless once sorted. Anything that assumes the last row is the latest day would be wrong. |
| (Not an error) Weekend dip | Every Saturday and Sunday | Comparisons use **whole weeks**. | Traffic runs about 40% lower at weekends. Comparing one day with the day before would raise an alarm every Monday. |

The cleaner also rejects invalid dates (`2026-02-30`), negative or non-integer counts, and rows with more errors than requests. Those cases are covered by tests, though none occur in this file. Details: [lib/clean.js](lib/clean.js), or `GET /api/quality`.

## How "needs attention" decides

The check compares the 7 days ending on the last day of the selected range with the 7 days before. Using whole weeks means weekend dips cancel out.

| Signal | Warning | Critical |
|---|---|---|
| Error rate | ≥ 1.3× **and** at least +0.1 percentage points | ≥ 2× **and** at least +0.25 points |
| p95 latency (median day) | ≥ 1.2× | ≥ 1.5× |
| Cost per request | ≥ 1.15× | |
| Traffic | down 30% or more, or up 50% or more | |

- **Each error-rate rule has two bars,** a relative one and an absolute one. A quiet service moving from 0.10% to 0.14% is 1.4×, but it isn't worth anyone's morning.
- **A service's normal** is the median day before the current week. It is defined once (`normalLevels` in [lib/metrics.js](lib/metrics.js)) and used by everything that compares against normal: the "elevated since" date, the daily strip, the impact estimate and the dashed lines on charts. They cannot disagree.
- **"Elevated since"** walks back from the latest day while each day stays above normal.
- **Impact** is actual errors since the incident began, minus the requests served in that time multiplied by the normal error rate. It is shown rounded (≈ 36,000), because it is an estimate.
- **"Still getting worse"** means the last 3 days of that run are at least 25% higher than its first 3.
- **Before two full weeks of history exist,** the service says "No baseline" instead of guessing.

The rules live in one object, `HEALTH_RULES` in [lib/metrics.js](lib/metrics.js). The page lists them under "How needs attention decides". Table deltas are colored using the **same** thresholds, so red on the page always means the same thing.

**The daily health strip** (`DAILY_RULES`, same file) compares each day with the service's normal day. Normal is the same baseline the "elevated since" streak uses, so the strip and the text agree: search turns elevated on 21 Oct, matching "elevated since Wed 21 Oct".

| Daily status | Rule |
|---|---|
| Elevated | errors ≥ 1.5× normal and +0.1 pt, or p95 ≥ 1.3× |
| Critical | errors ≥ 2.5× normal and +0.25 pt, or p95 ≥ 2× |

Single days are noisier than weeks, so the bars are higher than the weekly check's. On this data the healthy services peak at 1.37× on errors and 1.18× on p95, so none of their days is coloured.

## API

All endpoints are `GET` and take the same filters: `service=a,b`, `from`, `to` (YYYY-MM-DD), `days=N` (instead of `from`), and `q`. Bad input returns a **400 with a reason**, never an empty 200.

| Endpoint | Returns |
|---|---|
| `/api` | Index: data range, services, parameters |
| `/api/summary` | Everything the page renders for one filter state: the period and comparison period, KPIs, per-service summaries and health, the needs-attention list, daily series, and the daily health timeline for every service |
| `/api/usage` | Cleaned daily rows with `flags`. Add `format=csv` to download |
| `/api/quality` | Every data issue, grouped, with how each was handled |

```bash
curl "localhost:3000/api/summary?service=search&days=14"
curl "localhost:3000/api/usage?from=2026-10-19&to=2026-10-19&format=csv"
```

## How I checked my work

- **68 automated tests** (`npm test`):
  - every cleaning rule, on small fixtures
  - each known issue in the real file
  - the metric math, including a test that the error rate is not an average of daily rates
  - the daily health strip: search's onset matches the text, healthy services show no coloured days, and a missing day shows as missing
  - the impact estimate, checked against a separate calculation from the raw rows (2,319,032 requests and 50,809 errors since 21 Oct), never negative, and absent for healthy services
  - query validation
  - the HTTP layer end to end: status codes, CSV, path traversal, and the API being read-only
  - the page wiring: every asset the HTML references is served, every front-end import resolves, fonts are served with the right type, and text is compressed
- **Backtested the health rules** against every day the data can judge, 14–30 Oct, for all eight services. Results:
  - **Zero false alarms.**
  - Search becomes a warning on 23 Oct and critical from 25 Oct.
  - The closest any healthy service came was an error rate of 1.19× (threshold 1.3×) and a p95 of 1.17× (threshold 1.2×). That p95 margin is thin, which is noted below.
- **Checked the headline numbers by hand.** Search had 42,156 errors on 1,564,182 requests from 24 to 30 Oct, which is 2.70%. A test does the same calculation independently of the code that serves it.
- **Drove the page with Playwright**, in light mode, dark mode and at phone width:
  - filters, search, the URL state and reset
  - the services multi-select: unticking, "Only", keyboard navigation and "Select all"
  - tooltips on the health strip, and hover readouts on every small chart
  - copy summary (the exact clipboard text), <kbd>J</kbd>/<kbd>K</kbd> in the drawer, the all-clear state, and the print layout
  - the incident card at 1180 px, 960 px and in print, checking that no two blocks overlap
  - the period picker, including validation of a bad custom range
  - the command menu
  - "Show only" and Undo
  - the drawer: opening it, Esc to close, focus returning to the row that opened it, swipe-to-close on a phone, and opening from a shared link
  - theme switching, copy link, and keyboard use of the tabs and chart
  - no console errors, and no horizontal overflow at 390 px
- **Lighthouse:**
  - **Desktop:** 100 for performance, accessibility, best practices and SEO.
  - **Mobile (throttled):** 100 for accessibility, best practices and SEO on every run.
    - Performance varied between 69 and 98 across three runs of the same code on my machine. That spread is CPU noise; the best run had 70 ms of blocking time.
  - Layout shift was 0.70 on the first pass. Fixed by revealing content in place once the data arrives; it is now 0.
  - Blocking time was cut by parsing each icon once and cloning it, and by building the records table only when it is opened.
- **Chart colors** come from a palette validated for color-blind separation in both themes. Status always comes with an icon and a label, never color alone.

## Decisions and trade-offs

- **No framework, no dependencies.** The job is a small API and one page, and "runs with one command" is easiest to guarantee when there is nothing to install.
  - The charts are under 400 lines of SVG.
  - The UI follows shadcn/ui, Radix, Sonner, Vaul, Floating UI, Tremor's Tracker, Geist's materials and Emil Kowalski's motion rules, re-implemented small instead of installed.
  - Geist fonts and Lucide icons are copied in with their licences.
  - [docs/DESIGN.md](docs/DESIGN.md) maps each design reference to what it changed.
- **The same handlers run locally and on Vercel.** `api/*.js` use plain Node `(req, res)`. [lib/server.js](lib/server.js) routes to them locally, and Vercel deploys them as serverless functions as they are.
- **One request per screen state.** `/api/summary` returns everything the page needs, so the numbers in every section come from the same slice of data and always agree.
- **Dates stay `YYYY-MM-DD` strings,** and any date arithmetic happens in UTC. This avoids the classic timezone off-by-one bug.
- **The default view is the last 7 days of data,** not the last 7 days before today, because the data ends on 30 Oct. The header always shows which day is latest.

## One thing I'd change

**Move the data checks upstream and give the health check a real baseline.** Today the dashboard repairs the file every time it loads it. In production I'd validate rows when they are ingested: a fixed list of service names, a schema, and a rejected-rows queue that the data owner reviews. A row like "Payments-API" would then be caught and fixed at the source instead of being explained on every page view.

The health thresholds are also hand-set from 30 days of data, and the p95 rule clears normal noise by only a few percent. With a few months of history I'd use a separate baseline per service and per weekday (median and spread), then tune the thresholds against real incidents.

Also next:
- turn the stale-data warning into an alert to the data owner. The page already shows the data's age, but only someone who opens the page sees it.
- post critical findings to the owning team's channel automatically. "Copy summary" is the manual version of this.

## Project layout

```
api/            HTTP handlers (Vercel serverless functions, also used locally)
  summary.js    usage.js    quality.js    index.js
lib/
  clean.js      raw rows → one trusted row per service per day, plus an issue log
  metrics.js    summaries, comparisons, health check, series
  query.js      filter parsing and validation
  dataset.js    loads and caches the cleaned data
  http.js       shared handler wrapper (errors, 405, headers)
  server.js     local static server and API routing
public/
  index.html
  css/          tokens.css (design tokens, light/dark) · app.css (components)
  js/           app.js (page) · chart.js (SVG charts) · ui.js (popover, tooltip,
                drawer, toast, theme) · command.js (⌘K menu) · icons.js (Lucide) ·
                format.js · dom.js
  fonts/        Geist and Geist Mono (SIL OFL), self-hosted
data/           service-usage.json, the original file, unchanged
docs/           screenshots, DESIGN.md
test/           node:test suites
server.js       entry point for `npm start`
vercel.json     tells Vercel to bundle data/ with the functions
```

## Deploy

**Vercel:** import the repository and keep the defaults. `public/` is served as static files, `api/*.js` become functions, and [vercel.json](vercel.json) includes the data file in the function bundle. No build step and no environment variables are needed.
