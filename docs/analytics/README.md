# Analytics tracking plan

`tracking-plan.json` lists every event any DAEX surface sends to PostHog: its
name, the platforms that send it, the file that owns it, why it exists, and the
properties it may carry (beyond the common ones listed at the top of the file).
`docs/logging.md` holds the privacy rules, consent, budgets and architecture;
this folder is the catalog.

Event names (`ade_*`), survey prefixes (`[ade:pmf]`), and the names of PostHog
objects (dashboards `ADE · …`, transformations, scouts) keep the old product
name on purpose: renaming them would break every series and saved query.

`scripts/check-analytics-tracking-plan.mjs` runs in CI (the `docs`
job) and fails when the code, the plan and the dashboards disagree: an event is
sent but not in the plan, the plan lists an event nothing sends, a desktop or
brain event is declared but never captured, or a dashboard in
`scripts/posthog/dashboard-spec.mjs` uses an event nothing sends.

## Where events come from

| Source | Events | Declared in |
|---|---|---|
| Desktop, brain, CLI, hosted web client | `ade_*` | `PRODUCT_ANALYTICS_EVENTS`, `apps/desktop/src/shared/types/productAnalytics.ts`; properties allowlisted in `productAnalyticsPolicy.ts` |
| Hosted web client before a computer connects | `ade_app_opened` (`source: web_client_boot`), `ade_feature_used` (`feature: onboarding`, `action: web_gate_viewed` / `web_signed_in` / `web_no_machine` / `web_machine_picked` / `web_cloud_started`, `source: web_pre_connect`) | `apps/desktop/src/renderer/webclient/preConnectAnalytics.ts` (its own closed list), sent from the browser through `app.ade-app.dev/_t/batch/` (`webclient/public/_worker.js`) |
| In-app surveys (desktop) | `survey shown`, `survey dismissed`, `survey sent` | the same list; sent only by `main/services/analytics/surveyService.ts` |
| iOS | `ade_mobile_*` | `ADEAnalyticsEventName`, `apps/ios/ADE/Services/ProductAnalytics.swift` |
| Marketing site | `ade_marketing_*` | `MARKETING_ANALYTICS_EVENTS`, `apps/web/src/lib/marketingAnalytics.ts` |
| Account directory (server) | `ade_signed_up`, `ade_account_deleted` | `apps/account-directory/src/signupAnalytics.ts` (Clerk webhook) |
| DAEX Cloud (account server) | `ade_cloud_*` | `apps/account-directory/src/cloud/analytics.ts` |
| PostHog identify | `$identify` | desktop `productAnalyticsService.ts`, iOS `ProductAnalytics.swift` |

The hosted web client sends most events through the connected computer, which
adds that computer's common properties. Before any computer answers there is
nothing to send through, so the web client's own small path covers the way in:
the page opening (every open, `source: web_client_boot`; the computer-routed
open is `source: renderer_startup` and only fires once a computer answers, so
count web opens on `web_client_boot`), the sign-in card, the sign-in, an
account with no computer yet, the first computer picked, and a DAEX Cloud chat
started from the web. It honors the web client's opt-out, Do Not Track and
automated browsers, sends `surface: web`, `client: web`, `is_internal` (a
development build, or a browser marked with `?ade_internal=1`), at most 20
events per browser a day with a dedupe window per step, signed out under an
anonymous browser id with no person profile, signed in under the account hash.
It is production-only (`app.ade-app.dev`, `VITE_POSTHOG_PROJECT_TOKEN` from
deploy-web.yml).

`ade_signed_up` carries `signup_surface` (`desktop`, `ios`, `web_client`,
`site`, `cli`, `unknown`) and `signup_source` (the first touch: `google`,
`bing`, `chatgpt`, `perplexity`, `claude`, `producthunt`, `github`, `x`,
`reddit`, `hn`, `youtube`, `linkedin`, `direct`, `other`, `unknown`) and
`signup_entry` (the site button that opened the web app within the week
before: `site_cloud_cta`, else `unknown`). Each
client suggests them in the Clerk sign-up's `unsafe_metadata`
(`daex_signup_surface`, `daex_signup_source`, `daex_signup_entry`): the web client's sign-in card
(`web_client`, or `desktop` / `cli` on the `/sign-in?surface=` page those open),
the iPhone app (`ios`). The Clerk webhook keeps only values on its closed lists
and writes `unknown` otherwise. Only the web client knows a source: the
marketing site adds its stored first touch, as one slug, to links into the web
app (`?daex_src=`, `apps/web/src/lib/signupSource.ts`), the home page's cloud
button adds `?daex_entry=site_cloud_cta`, and the web client keeps both until
the sign-up. Desktop, CLI and iPhone sign-ups that never passed
through the web app record the surface only. Sign-ups before 2026-12 and
reconcile backfills read `unknown` for both.

## Naming rules

- App events are `ade_` + snake_case, object then verb in the past tense:
  `ade_project_opened`, `ade_update_install_aborted`. iOS adds `mobile_`, the
  marketing site `marketing_`, so one surface's numbers never mix with another's.
- Prefer a new value on an existing event over a new event. Most product facts
  are `ade_feature_used` with an allowlisted `feature`, `action` and `outcome`.
- Names PostHog defines keep PostHog's spelling exactly: `$identify`, and the
  survey events `survey shown`, `survey dismissed`, `survey sent` with their
  `$survey_*` properties. PostHog's Surveys page reads those names.
- Never rename a live event. Add the new one, keep both in the plan while
  dashboards move, then remove the old one from code and plan together.

## Property rules

- Every property is allowlisted per event, and string values are closed enums
  or slugs. Counts are numbers, flags are booleans. No paths, URLs, prompts,
  file names, emails, ids from other systems, or error messages.
- Local ids (project, session) are hashed with a per-install salt before they
  leave the machine.
- Common properties (`surface`, `client`, `interactive`, `is_internal`,
  `app_version`, `release_channel`, ...) are added by each surface's analytics
  client, never by a call site.
- The one free-text exception is a survey answer the person types and chooses to
  send. It is scrubbed for secrets and home-folder paths and cut at 2,000
  characters before it leaves the machine.

## How to add an event

1. Check whether an existing event and a new allowlisted value answer the
   question. If yes, add the value in the surface's policy and stop here.
2. Add the name to the surface's declaration (table above) and its properties,
   daily and per-minute budgets to the surface's policy.
3. Capture it at the owning service, after the fact it records happened.
4. Add an entry to `tracking-plan.json`: `name`, `platforms`, `owner` (the file
   that captures it), `source`, `purpose`, `properties`.
5. Add it to `EVENTS` in `scripts/posthog/dashboard-spec.mjs` (the 30-day volume
   cards count every event there) and to a dashboard insight if it answers a
   standing question.
6. Run `node scripts/check-analytics-tracking-plan.mjs` and
   `node scripts/posthog/provision.mjs --validate`.

## In-app surveys

DAEX draws its own survey card (no posthog-js). A survey shows only when it is a
PostHog survey of type **API**, launched, and named with a DAEX key prefix:

| Name starts with | Who sees it |
|---|---|
| `[ade:pmf]` | Used DAEX on 7 or more days in the last 28 |
| `[ade:returning]` | Opened DAEX after 10 or more days away |
| `[ade:early]` | 3 to 10 days after first open, used on at most 2 days |

At most one survey per install every 21 days, never in the first session or
during onboarding, never the same survey twice, and nothing (not even the
fetch) while analytics is off. A survey appears only after ten minutes of use
in that launch (time with the window focused), and never for DAEX's own team:
before it offers one, DAEX asks PostHog for the feature flag
`surveys-real-users` with the install's distinct id, and anything but a clear
yes means no survey. `survey dismissed` and `survey sent` carry
`shown_for_ms`, how long the card was on screen. Supported questions: open text, rating (1–5,
1–7 or 0–10), single choice, multiple choice (with an optional "Other"), and
link. Put the question you want to read at a glance first: dashboards show the
first question's answer as `$survey_response`. Do not use PostHog targeting,
URL or event conditions; DAEX's rules above decide who sees a survey.

## Weekly review

Every Monday, about 20 minutes:

1. **Sign-ups.** `ADE · Sign-ups & activation`: weekly sign-ups, sign-up to
   activation, desktop sign-in failures. Check the `Analytics reconcile`
   workflow run that morning is green.
2. **Retention and churn.** `ADE · Retention & churn`: the newest cohorts,
   dormant vs resurrecting, account deletions.
3. **Feedback.** `ADE · Feedback`: read every new open-text answer, track the
   PMF share answering "Very disappointed", and file what repeats.
4. **Reliability.** `ADE · Reliability and analytics budget`: incidents, errors,
   and the 30-day volume against the free allowance.
5. **Data health.** Check that the `Analytics health` workflow
   (`scripts/analytics/data-health.mjs`, every six hours) stayed green. It goes
   red when the site's `/_t/` proxy stops answering as PostHog, or when the
   site or the desktop app sends almost nothing for a day.

## Project settings that live in PostHog, not code

Set through the PostHog API on 2026-11-02 (free tier, billing limit $0). Change
them in PostHog and update this list in the same branch.

- **Transformation "Drop bots from website events"** (Filter Bot Events
  template): drops `ade_marketing_*` events from known bot, crawler, headless
  and scripted user agents and PostHog's known bot IPs, before ingestion, so
  they never count against the allowance. App, brain and iOS events are not
  touched. The site has sent `$raw_user_agent` since 2026-11-02; older site
  events have no user agent and cannot be filtered.
- **Alerts** (5 of 5, email to the owner): weekly active installs down 25% or
  more week over week; weekly sign-ups under 10; brain recoveries over 40 a
  day; renderer crash recoveries over 5 a day; brain action failures doubling
  day over day.
- **Subscriptions** (5 of 5): a Monday 14:00 UTC email with PostHog AI's
  summary of Sign-ups & activation, Retention & churn, Feedback, Reliability
  and analytics budget, and the 1,000 MAU goal dashboard.
- **Session replay**: recording on, minimum duration 5 seconds, console and
  performance capture off, project masking of inputs only. The desktop masks
  all text in code; the site keeps public text so replays show what people
  read. Heatmaps on (site). See `docs/logging.md` › Session replay.
- **Transformation "Fill release_channel from app_version"**: builds before
  1.2.128 do not send `release_channel`. For `ade_*` app events missing it,
  it is inferred from `app_version` (`-beta` → beta, `-alpha` → alpha, a
  development runtime → development, else stable) and marked
  `release_channel_inferred: true`. A sent value is never overwritten. It only
  applies to events ingested after 2026-11-03; older history still lacks the
  property (group by `app_version` for that).
- **Feature flag `session-replay-real-users`** (linked to recording): false
  for `is_internal` people, so DAEX's own accounts are never recorded. Its only
  use; do not repurpose it. The site's per-browser opt-out is
  `?ade_no_replay=1`.
- **Feature flag `surveys-real-users`**: false for `is_internal` people, so
  DAEX's own accounts never see an in-app survey (`surveyService.ts`). Its only
  use. It reads the person property, which the `Analytics reconcile` workflow
  sets; an internal account whose person is not flagged yet still gets surveys.
- **Dashboard "ADE · Agent turns (LLM analytics)"** is managed by
  `scripts/posthog/provision.mjs` like the others; PostHog's own LLM analytics
  and Error tracking pages read `$ai_generation` and `$exception` directly.
- **Real-user counts** use the event properties the apps send, because iOS
  has person profiles off and a workflow never becomes a person. Leave out
  `is_internal = true`, `review_context = 'app_review'` and
  `environment = 'ci'`. Do not count `ade_signed_up` or `ade_marketing_*` as
  someone who used the app. Count installs with `uniq(properties.machine_id)`.
  The provisioned dashboards apply the first three filters
  (`scripts/posthog/dashboard-spec.mjs`). CI and the cloud template check
  send nothing; a development build that opts in sends `is_internal: true`.
- **Transformation "Mark ADE team accounts internal"**: sets
  `is_internal: true` (and `is_internal_source: account`) on every event from a
  distinct id on its list: each Clerk account flagged `ade_internal` and each
  install that signed in to one, on every surface and build. A signed-in
  install sends as its account, so a new machine is covered from its first
  sign-in; its events before that are covered from the next sync. The
  `Analytics reconcile` workflow keeps the list and the `is_internal` person
  flag in sync (`reconcile-signups.mjs --sync-internal`, which needs the
  `POSTHOG_INTERNAL_SYNC_API_KEY` secret). After you flag a new account in
  Clerk, run that workflow by hand. The sync only adds; take an id off the list
  in PostHog. Like every transformation, it does not mark events ingested
  before an id was on the list (the owner's accounts: before 2026-11-05 07:00
  UTC).
- **Self-driving** (reports only, PR generation off, nothing starts on its
  own): connected to `arul28/DAEX`. The destination "Self-driving reports →
  Linear (ADE)" files each surfaced `$scout_report_emitted` of priority P0–P2
  as a Linear issue in team ADE with the `posthog` label and Linear priority
  (P0 Urgent, P1 High, P2 Medium); P3, P4 and unranked reports stay in the
  PostHog inbox. No report gets `auto-fix`, and the automation rules that
  started a DAEX agent from it (`posthog-report-investigate`,
  `linear-auto-fix-labeled`) are off: a person decides what an agent works on.
  It authenticates with a Linear API key; the source copy is the project
  secret `LINEAR_API_KEY`.
  - Scouts on (daily unless noted): General, Anomaly detection, Customer
    analytics, Inbox validation, Product analytics (Mondays), Surveys
    (Mondays), Data pipelines (Mondays), and DAEX's own "ADE reliability" and
    "ADE update installs" (Mondays), which feed the others and do not report
    on their own. The rest are paused: they watch products DAEX does not use
    or repeat the Sentry and error-tracking sources.
  - The team instructions every scout reads say who is internal, which data
    breaks are known (the list below), and that DAEX sends no autocapture.
    Internal accounts are left out of usage counts only: an error on a team
    machine is a real defect, reported like any other (the Sentry and error
    tracking steering say the same), because the team's machines run the
    newest builds and often hit a defect first.
    Each source (Sentry, error tracking, GitHub, Linear) has steering that
    keeps only fixable defects on current builds and skips issues labeled
    `posthog` or `auto-fix`. Change them in PostHog and here together.
  - Automation gaps found along the way are tracked in
    `docs/features/automations/known-gaps.md`.

## Known breaks in the series

- **Marketing site events, replay and heatmaps are missing from 2026-11-03
  22:20 UTC to about 2026-11-05 07:00 UTC.** The `/_t/` proxy rewrite in
  `apps/web/vercel.json` used `:path*`, which Vercel does not match against a
  path that ends in `/`, so every capture went to the site's `index.html`
  (PR #2066 fixed it). Do not read that window as a traffic drop.
- **"Active" means a person did something**, on every build. The managed
  insights that count active or retained installs (weekly active
  installations, feature-use retention, feature adoption, sign-up retention,
  sign-up to repeat use) leave out the background events of
  `productAnalyticsPolicy.ts` and the feature uses the app runs on its own,
  by event name for builds before 1.2.128, which send no `interactive`. Since
  2026-11-05 their history reads lower than before: about half of the
  "feature-active" installs in the week to 2026-11-05 had only automatic
  activity.
- **Download clicks leave out the `/open` link page** from 2026-11-05. Link
  scanners load it and press each footer link once; they were most of the
  iPhone "download" clicks.
- **`ade_marketing_app_opened` is mostly link scanners on `/open`** until the
  first site deploy after 2026-11-30: in the week to 2026-11-30, 13,019 of
  about 13,700 visits landed on `/open`, the homepage 632. The managed
  visitor cards and the homepage funnel leave out visits whose `$pathname` is
  a link page (`/open`, `/pair`, `/invite`). From that deploy the site no
  longer sends the visit from a link page (those send
  `ade_marketing_screen_viewed` only) and the visit carries `screen`, the page
  it landed on. Site events before about 2026-10-26 have no `$pathname`, so
  that history cannot be cleaned and reads high.
- **Site events wait for a person** from the first site deploy after
  2026-12-01. Scanners claim to be ordinary browsers, so the user-agent
  filter above misses them. Nothing from the site (events or replay) is sent
  until the page sees several trusted mouse moves, a touch, a key press or a
  scroll wheel (`isMarketingVisitorVerified` in
  `apps/web/src/lib/marketingAnalyticsBrowser.ts`). Events captured before
  that wait in memory, before any quota or dedupe, and go out with their own
  page and `timestamp` once it happens; a browser that passed once is
  remembered. A person who leaves without moving the mouse or touching the
  page is not counted. Expect site visits to drop to real people from that
  deploy.
- **"Filter out internal and test users" also leaves out the `/open` link
  page** (`screen` is not `open_link`), set 2026-12-01, and new insights have
  it on by default. That cleans the history for any chart, not only the
  managed ones: site screen views for the week to 2026-12-01 read 891, not
  14,380. App, brain and iOS events are untouched.
- **The home page's primary button changed from download to cloud sign-up**
  from the first site deploy after 2026-11-30. The hero and the last screen
  lead with "Get a free cloud computer for your agents" (`cta_label:
  cloud_signup`, to the web app's sign-up with `?daex_entry=site_cloud_cta`);
  the download buttons sit below it in a secondary style, and a phone gets one
  Download button that opens the phone dialog (`download_on_iphone`,
  `download_on_android`). Download clicks per visitor step down at that
  deploy by design. Baseline before it: about 5% of real site visitors
  pressed the download CTA (4 of about 85 real non-`/open` viewers on
  2026-11-30). Read conversion on the "Homepage cloud CTA" card.
- **`ade_signed_up` has `signup_surface`, `signup_source` and
  `signup_entry`** from the first account-directory deploy after 2026-11-30;
  earlier sign-ups, and reconcile backfills, have none or `unknown`. Desktop
  and CLI sign-ups name their surface only from the first desktop and CLI
  release after that date (older builds read `unknown`); iPhone sign-ups from
  the first iOS build after it.
- **Hosted web client opens before a computer connects** are counted from the
  first web client deploy after 2026-11-30 (`ade_app_opened` with `source:
  web_client_boot`, and the `web_*` onboarding steps). Before it, a web
  visitor who never connected a computer sent nothing.
- **iPhone machine actions** are counted from the first iOS build after
  2026-11-30: `ade_mobile_feature_used` with `feature: machines` and `action`
  `removed_from_account` (signs the computer out), `forgotten` (hides it from
  the machine list; it stays signed in) or `shown_again`, outcome `completed`
  or `failure`, once per action and outcome a session. Earlier builds sent
  nothing for machine actions.
- **Linux installs on 2026-11-08 to 2026-11-10 are mostly not people.**
  Linux machines on builds 1.2.198 and 1.2.130-beta.1 to beta.4 sent
  `ade_app_installed` with no `environment` and no `is_internal`, so the
  real-user filters keep them: 26 of November's 230 raw install distinct ids
  (15 machines by `machine_id`). They look like early DAEX Cloud computer
  images being built and tested. Read November's new-install count without
  them.
- **`error_kind` on a failed chat turn** says why it failed (`rate_limit`,
  `permission`, `budget`, `network`, `busy`, `cli_missing`) from the first
  desktop release after 1.2.129-beta.8; earlier it is always `other`. From
  the first release after 1.2.130-beta.25 it also says `plan` (signed in, but
  the plan does not include this), and more sign-in, exit, network and
  timeout failures leave `other` for `permission`, `process_exited`,
  `network` and `timeout`, so `other` steps down at that release.
  `ade_brain_action_failed` carries `brain_action` and `expected_kind` from
  1.2.129-beta.6; on older builds most of its `error_code` values are
  `unknown`. Up to and including 1.2.130-beta.2, `expected_kind: unexpected`
  also holds answers that carry no mark (no GitHub sign-in, a lane whose
  folder is gone); later builds send those as `expected`, so `unexpected`
  steps down at that release. From the first release after
  1.2.130-beta.51 an unexpected failure also carries `brain_frame`
  (`function:line` in the brain), so `rpc_tool_failed` can be split by
  the code that threw.
- **`metadata_regenerated`** is sent at most once per mode and outcome per
  install an hour from the first desktop release after 1.2.129-beta.8. Before,
  it was a quarter of the events of the installs that reached their daily
  budget. From that release a regeneration someone asked for says
  `mode: "manual"` and counts as a person's use; before, every one said
  `automatic`.
- **Automatic feature uses are non-interactive** from the first desktop release
  after 1.2.128: a scheduled storage sweep and a chat title regenerated after a
  turn now carry `mode: "automatic"` and `interactive: false`. Charts filtered
  to interactive events step down at that release; it is a correction, not a
  drop in use.
- **`release_channel`** is sent by 1.2.128 and later; older builds' events from
  2026-11-03 on get it from the transformation above, and earlier history has
  none (use `app_version`).
- **`$ai_generation` and `$exception`** start with the first release after
  1.2.128. They have their own allowances and are left out of the 30-day
  product-analytics volume cards.
- **Qwen, Kimi, Grok, Copilot, Devin and Antigravity read as `other`** in
  `$ai_provider` and had no `provider` on `ade_work_session_completed` until
  the first desktop release after 2026-11-30, which names them. A chart of
  `other` steps down at that release; the turns moved, they did not stop.
- **Failed turns started by DAEX itself count as failures until the first
  desktop release after 2026-11-30.** From that release `$ai_generation`,
  the turn's `ade_error` and `ade_work_session_completed` carry `trigger`
  (`user`, `restart_resume`, `scheduled_wake`, `automation`, `other`); filter
  to `trigger = user` for a person's failed message. Earlier builds send no
  `trigger`, so a chat DAEX continued after a restart and that failed (often
  `session_lost`) reads as the person's failure there. The same release reads
  Copilot's typed `context_limit` and `policy` errors as `context_too_long`
  and `plan`, so Copilot's `other` steps down at it.

## Sources of truth

- **Clerk is the record of accounts.** `ade_signed_up` (and
  `ade_account_deleted`) mirror Clerk's webhooks. When PostHog and Clerk
  disagree, Clerk is right: `scripts/analytics/reconcile-signups.mjs` compares
  them every week (`.github/workflows/analytics-reconcile.yml`) and backfills
  missing sign-ups with the same uuid, so PostHog never counts one twice. The
  same run keeps DAEX's own accounts marked internal (above).
- **Which events fill a daily budget.** `ade_analytics_budget` says how many
  events an install dropped and why, not which. Ask PostHog for the events of
  the installs that dropped `daily_budget` on that day; most `dropped_count`
  is `duplicate`, which is the dedupe working, not lost use.
- **PostHog is the record of product use.** It sees only installs with
  analytics on, so treat its counts as a lower bound.
- **This plan is the record of what is sent.** CI keeps it equal to the code.
