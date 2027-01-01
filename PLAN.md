# Plan: Coros training dashboard

Status: **approved by Ryan** on 2026-12-30. Scope is in [SCOPE.md](SCOPE.md).

Eight milestones, a ninth added at Ryan's request after M8, two more (M10, M11) after the
review for the fuller run and ride analysis, and three more (M12 to M14) for zones through
the app, a cadence trend and planned workouts. Each one ends with something Ryan can check
himself, and the build stops after each for his go-ahead.

- [x] M1 Skeleton, password, deployed (live on Render)
- [x] M2 Coros sign-in and connection check (live sign-in confirmed by Ryan on 2026-12-30; sample pack received, 16 of 16 samples worked)
- [x] M3 Sync and storage (built and tested against a stand-in; first live sync still to be confirmed by Ryan)
- [x] M4 Home screen and consistency calendar (built and tested with made-up data; Ryan to check against the Coros app)
- [x] M5 Activity deep-dives (built and tested with made-up data; Ryan to check two real workouts against the Coros app)
- [x] M6 Recovery trends (built and tested with made-up data; Ryan to check against the Coros app)
- [x] M7 Over-reaching status and email
- [x] M8 Hardening and handover
- [x] M9 Chart upgrade (asked for by Ryan on 2026-12-31), then the Phase 4 review
- [x] M10 Run and ride analysis on the workout page (approved 2026-12-31; built and tested with made-up data and checked privately against Ryan's two run files; Ryan to run acceptance check 9)
- [x] M11 Zones, and comparisons across runs (approved 2026-12-31; built and tested with made-up data and checked privately against Ryan's two run files and two zone screenshots; Ryan to run acceptance checks 10 and 11)
- [x] M12 Insights: pace against heart rate as lines, and a cadence trend (approved 2026-12-31; built and tested with made-up data; Ryan to run acceptance checks 12 and 13)
- [x] M13 Time in zone for every workout, and zone intensity in the status (built and tested with made-up data; Ryan to run `supabase/schema.sql` again, then acceptance check 14 and the replay)
- [x] M14 Planned workouts on the calendar (built and tested with made-up data; Ryan to run `supabase/schema.sql` again, then acceptance check 15)

## How it fits together

```
Coros (mcp.coros.com)
   │  OAuth sign-in once; read-only tool calls, at most hourly
   ▼
Node + Express on Render ── Supabase (tokens, raw responses, tidy tables)
   ▲            │
   │
GitHub Action (hourly): wakes Render, starts a sync, and sends any alert email that is
   ▲                    waiting through Gmail SMTP (changed in M7, see its notes)
   ▲
Phone or desktop browser: password, then Home / Calendar / Activity / Recovery / Insights / Settings
```

**Stack.** Node 20 and Express, Supabase, the official MCP client library for the Coros
connection, Chart.js served by the app itself (no CDN), Node's built-in test runner. The front
end is plain HTML, CSS and JavaScript with no build step, like the Ticket Board, but split into
one file per screen instead of a single large page.

**Coros calls live in one place.** `src/coros/client.js` is the only file that talks to Coros.
It keeps a fixed list of read-only tools and refuses anything else, saves every raw response,
and spaces calls out. `src/coros/parsers.js` turns responses into rows. If Coros changes a
tool, those two files are the fix.

**What gets stored (Supabase, server-side access only).**

| Table | Holds |
|---|---|
| `coros_connection` | Encrypted access and refresh tokens, client ID, expiry |
| `raw_responses` | Every Coros response as received, for re-parsing after a format change |
| `activities` | One row per workout: sport, start, duration, distance, climb, heart rate, load |
| `activity_laps` | Lap data for a workout, fetched the first time it is opened (M5) |
| `daily_metrics` | Per day: resting HR, sleep, HRV, stress, steps, Coros short-term and long-term load, the ratio, recovery. One table instead of the two first planned, because every source is keyed by day |
| `settings` | Weekly targets, the sync's progress and last run (`sync_state`), and the last status, waiting alert emails and recent status changes (`status_state`). No `status_history` table: the year's status is worked out from the stored data when asked for |

**Sync budget.** An hourly sync is about 6 to 8 calls covering the last 3 days. The first
backfill walks back 12 months in week-sized windows, at most 40 calls per run, and resumes where
it stopped. If a window comes back full, it is split in half and asked again, because Coros
gives no "there is more" signal.

## What Ryan sets up

Secrets go straight into Render and GitHub, never into chat or the repository.

| When | What |
|---|---|
| M1 | A Supabase project (run `supabase/schema.sql` in its SQL editor) and a Render web service on this repo. Render variables: `DASHBOARD_PASSWORD`, `SESSION_SECRET`, `SUPABASE_URL`, `SUPABASE_SERVICE_KEY`, `APP_URL` |
| M2 | Render variable `TOKEN_KEY` (encrypts the Coros tokens). Then sign in to Coros from the app |
| M3 | `CRON_SECRET` on Render and as a GitHub repository secret |
| M7 | A Gmail app password. GitHub repository secrets: `SMTP_USERNAME`, `SMTP_PASSWORD`, `EMAIL_TO` (not Render variables; see M7's notes) |

## Milestones

### M1 Skeleton, password, deployed

A locked app that runs on Render and opens on a phone, with empty screens and bottom
navigation.

- **Files (14):** `package.json`, `.gitignore`, `.env.example`, `server.js`, `src/auth.js`,
  `src/db.js`, `supabase/schema.sql`, `public/index.html`, `public/app.css`, `public/app.js`,
  `tests/auth.test.js`, `tests/db.test.js`, `.github/workflows/tests.yml`, `README.md`, plus
  the generated `package-lock.json`
- **Verified by:** `npm test` (session cookie, wrong password, lockout after repeated wrong
  attempts, every `/api` route refusing without a session). A browser run at phone width with
  screenshots. Ryan: acceptance check 1 on the Render URL.
- **Routing:** sonnet, medium effort, main thread

### M2 Coros sign-in and connection check

Prove the Coros connection before anything depends on it. Settings gets a **Connect Coros**
button and a connection check that lists the tools Coros offers and one sample from each
read-only tool.

- **Files (10 new):** `src/coros/oauth.js`, `src/coros/client.js`, `src/coros/check.js`,
  `src/crypto.js`, `public/api.js`, `public/views/settings.js`, `tests/oauth.test.js`,
  `tests/client.test.js`, `tests/helpers/fake-coros.js`; edits to `server.js`, `src/db.js`,
  `supabase/schema.sql`, `public/app.js`, `public/app.css`, `README.md`, `.env.example`
- **Verified by:** tests against a stand-in Coros server (discovery, client registration,
  sign-in with PKCE, token refresh that replaces both tokens, one refresh at a time, write
  tools refused). Ryan: acceptance check 2 up to "marked as connected", then **Download sample
  pack** and attach it to the chat so the parsers in M3 are built on real response shapes. The
  pack is his own data and stays out of the repository.
- **Routing:** sonnet, high effort, main thread. Switch to opus if the live sign-in fails twice.
- **Checked against the real service on 2026-12-30:** `mcp.coros.com` and `mcpus.coros.com`
  are allowed for this cloud session. Discovery of the sign-in settings and app registration
  both work with the official client library. `mcp.coros.com` hands a US caller on to
  `mcpus.coros.com`, which the app then uses. The sign-in itself and the data calls need
  Ryan's account, so they are tested against a stand-in server until he connects.
- **Stop point:** if Coros does not behave as its guides say, the build stops here and the
  scope is revisited before more is built.

### M3 Sync and storage

Twelve months of activities, daily health, sleep, HRV and training load in Supabase, kept
current every hour.

- **Files (8):** `src/coros/parsers.js`, `src/sync.js`, `.github/workflows/sync.yml`,
  `tests/parsers.test.js`, `tests/sync.test.js`, `tests/fixtures/` (made-up numbers in the
  real shapes); edits to `server.js`, `supabase/schema.sql`, `public/views/settings.js`
- **Verified by:** parser tests on the fixtures. Sync tests with a stand-in client: backfill
  resumes after an interruption, a second sync adds no duplicates, a full window is split, the
  call budget holds. Ryan: acceptance check 3, and the per-month activity counts on Settings
  match the Coros app.
- **Routing:** sonnet, medium effort, main thread
- **As built (2026-12-30):** 7 new files and 11 edited, against 9 planned. The plan left out
  the storage functions (`src/db.js`), the hourly job's secret (`src/auth.js`), a two-line
  change to `src/coros/client.js`, styles, the stand-in Coros account for the sync tests
  (`tests/fixtures/fake-account.js`), storage tests and the docs. No feature was added.
- **Learned from the real responses:**
  - Coros's long-term load is a **6-week** figure, not 28-day. M7's first rule uses Coros's own
    ratio, so only its wording changes.
  - Training load and recovery history come a whole year per call, so they load on the first
    run. This is documented by Coros but was not in the sample pack, so the first live sync
    is where it is confirmed.
  - How Coros answers for a week with no activities, and what a climbing activity's list
    entry looks like, were not in the sample pack either. The parsers accept the likely
    forms and report anything else under Settings → Sync instead of dropping it.
  - Coros gives its current resting heart rate once per response, not per day. The sync notes
    it against today at every run, so that series starts on the day of the first sync. Sleep
    heart rate and the daily "test" resting heart rate do go back the full year (for M6).
  - Each activity's training load and climb need one call per activity. New activities get
    theirs at the next sync; the year's older ones fill in over about a day of hourly runs.

### M4 Home screen and consistency calendar

- **Files (8):** `src/metrics.js`, `config/sports.js`, `public/views/home.js`,
  `public/views/calendar.js`, `public/charts.js`, `tests/metrics.test.js`; edits to `server.js`,
  `public/app.css`, `public/views/settings.js` (weekly targets)
- **Definitions to confirm:** an *active day* has at least one recorded activity. *Day streak*
  is consecutive active days. *Weeks on target* is consecutive weeks that met the weekly
  target, which starts at 5 active days and can be changed in Settings. Weeks run Monday to
  Sunday.
- **Verified by:** tests for streaks across month and year ends, two workouts in one day,
  rest days, and the account time zone. Screenshots at phone and desktop widths. Ryan:
  acceptance checks 4 and 8.
- **Routing:** sonnet, medium effort, main thread
- **As built (2026-12-30):** 5 new code files, `LATER.md`, and 8 edited, against 9 planned.
  - `public/charts.js` was not needed yet: the calendar and the by-sport bars are plain HTML
    and CSS. It moves to M5, where the lap charts need it.
  - The definitions above are built as written. Two additions: today does not break the day
    streak until it is over, and the week in progress never counts against weeks on target.
  - "Today" comes from the viewer's device, checked against the server's clock, so the account
    time zone never has to be stored.
  - The five sport colours are a custom set. No five of a standard chart palette could be told
    apart, pair by pair, by colour-blind readers, so the set was searched for and checked.
  - Home leaves the over-reaching status for M7.
  - Distances follow the device's region (miles in the US). A setting for it is in
    [LATER.md](LATER.md).

### M5 Activity deep-dives

- **Files (5):** `src/activity.js`, `public/views/activity.js`, `public/charts.js` (moved here
  from M4), `tests/activity.test.js`; edits to `server.js`
- **Definitions to confirm:** *heart-rate drift* compares pace per heartbeat in the first and
  second half of a session. *Similar workouts* are the same sport within 15% of the distance
  (or of the duration, for sports without distance), from the last 12 months, newest five.
- **Verified by:** tests for drift and for matching similar workouts. Screenshots. Ryan:
  acceptance check 5.
- **Routing:** sonnet, medium effort, main thread
- **As built (2026-12-30):** 4 new code files and 13 edited, against 5 planned. The extra
  edits are small: a lap parser, lap storage (`src/db.js`, `supabase/schema.sql`), the route,
  links from Home and Calendar, unit helpers and styles.
  - A workout's laps are fetched from Coros the first time it is opened (one read-only request,
    two if the sync has not summarised it yet), then kept in `activity_laps`. After a failed
    fetch that workout is not asked about again for an hour.
  - *Heart-rate drift* is built as defined, measured as distance per heartbeat. The session is
    split at half its lap time, and a lap that crosses the half-way point is shared out by
    time. It needs at least 4 laps with distance and heart rate on every one.
  - *Similar workouts* are built as defined. "Same sport" means the same Coros sport (outdoor
    run and treadmill are separate), and only workouts before the one on screen count.
  - Pace and heart rate are two charts on the same lap axis, not one chart with two scales.
    Cycling shows speed; everything else with distance shows pace.
  - Chart.js is installed as a dependency and served from the app itself, so the page loads
    nothing from outside addresses.
  - Checked against one real response (a ride). The lap format of runs and climbing sessions
    was not in the sample pack, so those are built from the same format and need Ryan's check.
  - Weather and recovery heart rate from Coros's activity detail are not shown; see
    [LATER.md](LATER.md).
  - After Ryan's check (runs and rides matched; a bouldering session showed laps but not the
    grade of each climb): laps without distance now show every column Coros sends, and each
    workout page can download Coros's raw answers.
  - A real bouldering session then showed the format: each problem is a lap with its grade,
    followed by a separate rest lap. Climbing sessions now get their own table, one row per
    problem with the rest after it, and a count by grade. The style code is left out at
    Ryan's request.

### M6 Recovery trends

- **Files (4):** `public/views/recovery.js`, `tests/baseline.test.js`; edits to
  `src/metrics.js`, `server.js`
- **Definition to confirm:** the *normal range* for each signal is the average of the previous
  60 days, plus or minus one standard deviation, skipping days with no reading.
- **Verified by:** baseline tests, including missing nights and the first weeks of data.
  Screenshots. Ryan: acceptance check 7.
- **Routing:** sonnet, medium effort, main thread
- **As built (2026-12-30):** 2 new code files and 7 edited, against 4 planned. The extras are a
  read of the stored daily values (`src/db.js` and its test), the trend chart
  (`public/charts.js`), and wiring and styles (`public/app.js`, `public/app.css`).
  - The *normal range* is built as defined, with two details added: the day itself is not part
    of its own range, and a range needs at least 14 readings in the 60 days.
  - Each signal is shown as daily readings, a 7-day average and the normal range. "This week
    against your normal" compares the 7-day average with today's range. Because an average of
    seven days moves less than single days do, it leaves the range less often than single
    days would. M7 uses the same comparison, so this is the definition to confirm.
  - Training load is Coros's own 7-day and 6-week load, on its own chart above the others on
    the same days. Touching any chart marks that day on all of them.
  - Resting heart rate is Coros's daily resting reading; sleep is time asleep in the main
    sleep. Days Coros gave no reading for are left empty.

### M7 Over-reaching status and email

- **Files (9):** `src/status.js`, `config/thresholds.js`, `src/mailer.js`,
  `tests/status.test.js`, `tests/mailer.test.js`; edits to `src/sync.js`, `server.js`,
  `supabase/schema.sql`, `public/views/home.js`, `public/views/settings.js`
- **Starting rules.** Every number lives in `config/thresholds.js`.

  | Signal | Yellow | Red |
  |---|---|---|
  | Load ratio (7-day vs 6-week, from Coros) | above 1.3 | above 1.5 |
  | This week's training time vs the previous 4-week average, overall and per sport | 25% higher | 50% higher |
  | HRV, 7-day average | below normal range | counts as a recovery flag |
  | Resting HR, 7-day average | above normal range | counts as a recovery flag |
  | Sleep | 3 of the last 5 nights under 6 hours | counts as a recovery flag |
  | Days without a rest day | 10 or more | no |
  | Climbing or bouldering | 3 days in a row | no |

  (The training-time row was changed after the replay; see the as-built notes and the README
  for the rules in force.)

  Overall: **red** if any load signal is red, or a load signal is yellow with at least one
  recovery flag, or all three recovery flags are up. **Yellow** if anything else is flagged.
  Otherwise **green**. Email when the status gets worse, at most once a day.
- **Verified by:** one test per row of the table and per combination rule. A replay of the
  rules over Ryan's stored 12 months, showing which weeks would have been yellow or red, so he
  can compare them with how those weeks felt and the thresholds can be adjusted once. Ryan:
  acceptance check 6.
- **Routing:** sonnet, medium effort, main thread
- **As built (2026-12-30):** 7 new files and 11 edited, against 9 planned: double the plan. The rules are built
  as in the table. What differs from the plan:
  - **The email is sent by the hourly GitHub job, not from Render.** Render's free web
    services block the mail ports. The dashboard decides when an email is due and writes it;
    the job collects it, sends it through Gmail and reports back
    (`.github/scripts/send_alerts.py` in place of `src/mailer.js`). The Gmail settings are
    GitHub repository secrets, the same three names Ryan's other apps use.
  - A test email therefore goes out with the next hourly run, or at once when the job is run
    by hand.
  - `CRON_SECRET` now also guards the text of waiting emails. Nothing about an email is
    printed in the job's public log.
  - No `status_history` table and no schema change. The last status and the waiting emails
    are one `settings` entry; the replay works the year out from the stored data.
  - *This week's training time* is the last 7 days against the average of the four 7-day
    periods before them, so the check does not reset every Monday. It needs five weeks of
    history and ignores small totals.
  - The load ratio uses Coros's latest figure if it is at most 3 days old.
  - The first status ever recorded counts as coming from green, so a first status of yellow
    or red sends an email. If the status gets worse twice in one day, the second change is
    emailed the next day if it still holds.
  - The replay is a screen (**How the last 12 months look** on the Home card) instead of a
    one-off report, so it can be looked at again after a threshold changes.
  - **Rules changed after the replay over Ryan's real year (2026-12-31).** The starting rules
    made most weeks red. Nearly all of it came from the training-time checks, which count
    hours and cannot tell a recovery hike from a long trail run; rotating between sports set
    the per-sport check off most weeks. Coros's load ratio on its own picked out the weeks
    Ryan named as too much. Now: only the load ratio can lead to red; training time is one
    overall check, yellow only, at double the 4-week average and at least 5 hours; the
    per-sport check is gone (noted in [LATER.md](LATER.md)); and sessions Coros scores lightly
    are recovery, left out of training time and counted as rest days. On his year red is now
    rare and includes every week he named.
  - After Ryan's first run on GitHub failed with only "disconnected": the email script now
    signs in with one method so a refusal shows as itself, retries a dropped connection,
    tries Gmail's second port, ignores pasted spaces and line breaks, and prints the step and
    reply code.
  - Checked with made-up data in a phone-sized browser, and the email script end to end
    against a local mail server. Not yet run against Gmail or on GitHub: that is Ryan's check.

### M8 Hardening and handover

- **Files (about 6, edits only):** `README.md` (full setup and troubleshooting), `server.js`,
  `src/coros/client.js`, `public/app.js`, `public/app.css`, tests
- **Covers:** a **Reconnect Coros** prompt when the token lapses, a visible note on Home when
  the last sync failed, empty states for sports with little data, and a final pass at phone
  width.
- **Verified by:** Ryan runs all eight acceptance checks. A browser run at phone and desktop
  widths. A test with an expired token showing the reconnect prompt.
- **Routing:** sonnet, medium effort, main thread
- **As built (2026-12-31):** 9 files edited, against about 6 planned. No new files.
  - Home shows one card when something needs doing: **Coros needs reconnecting** (with a
    **Reconnect Coros** button), the last sync did not finish, or no sync for 12 hours. The
    last of these was not in the plan; it covers the hourly job stopping without an error.
  - `src/coros/client.js` needed no change: a lapsed sign-in was already detected there. The
    change is in `src/coros/oauth.js`, which now tells a lapsed sign-in from one that was
    never made or was disconnected on purpose.
  - The status card says how many checks have no data today.
  - Narrow phones: three screens scrolled sideways at 375 pixels wide and under. Fixed, and
    checked at 320, 360, 375 and 390 pixels and at desktop width.
  - Screens were checked with an account holding one week of data in two sports.
  - The README has **Looking after it** and **Troubleshooting** sections.
  - `main` was created at handover on 2026-12-31, with Ryan's go-ahead. Still open: Ryan's run of the
    eight acceptance checks.

### M9 Chart upgrade

Added on 2026-12-31. Ryan asked for time on the graph views before the review: "make the best
graphic views you can". It adds no new Coros requests and no new stored data; every chart is
drawn from what M3 already stores. SCOPE.md notes it under must-haves 3, 4 and 5.

- **Files (13):** `src/insights.js` (new), `public/views/insights.js` (new),
  `tests/insights.test.js` (new), `public/charts.js`, `public/app.js`, `public/app.css`,
  `public/index.html`, `public/api.js`, `public/views/status.js`, `public/views/activity.js`,
  `public/views/recovery.js`, `server.js`, `README.md`
- **Covers:**
  - A fifth tab, **Insights**: weekly training time by sport with a four-week average;
    distance per heartbeat for running and cycling, workout by workout, with a six-week
    median line; and the next morning's HRV and resting heart rate after rest, light,
    moderate and hard days.
  - The **load ratio drawn over its yellow and red zones**: the last 8 weeks on the Home
    status card, the last 12 months on the status screen.
  - **Lap charts drawn to scale** on workout pages: each lap as wide as it was long, pace and
    heart rate on one distance axis, one touch reading the lap on both.
  - One chart toolkit (`public/charts.js`) for all of it: shared selection between charts, a
    text readout above each chart that follows the finger, a table behind each new chart,
    colours chosen separately for light and dark.
  - A fix found on the way: on a phone, lifting the finger cleared the selected day on the
    Recovery charts straight away. The selection now stays until the next touch elsewhere.
- **Verified by:** tests for every calculation and the three addresses. A browser run on a
  made-up year at phone width in light and dark, at 320 pixels and at desktop width: no
  sideways scrolling, no console errors, readouts follow a touch, charts redraw when the
  device changes between light and dark. The same screens checked privately on Ryan's own
  year, which never enters the repository.
- **Routing:** fable, high effort, main thread (the session Ryan asked in)
- **Then Phase 4:** one reviewer on opus with fresh context, given SCOPE.md and the diff only.

### M10 Run and ride analysis on the workout page

Planned on 2026-12-31, from two real run files Ryan downloaded (a road run and a trail run;
they stay out of the repository). Asked for on 2026-12-30: Coros's separate figures "are
clunky because they are separate and confuse me when reading them". The aim is one analysis
that reads them together, the way heart-rate drift does.

**What Coros sends, as seen in those files**

| Asked for | Where it comes from | Notes |
|---|---|---|
| Effort pace | every lap, and the run's summary ("Adjusted Pace") | pace corrected for slope |
| Cadence, stride length, power | every lap, and the run's summary | running power is the watch's estimate |
| Ground time | every lap of the road run | missing from the trail run, so it shows only when sent |
| Heart-rate recovery | the activity detail: start and end, one- and two-minute readings, and 120 one-second readings | sent for the ride as well |
| Zones | not sent per workout | Coros sends threshold pace and threshold heart rate by day, already stored (M11) |
| Power and cadence on rides | columns exist, empty | Ryan rides without a power meter |

- **Files (about 15):** `src/analysis.js` (new), `tests/analysis.test.js` (new),
  `src/coros/parsers.js`, `src/activity.js`, `src/db.js`, `supabase/schema.sql`, `server.js`,
  `public/views/activity.js`, `public/charts.js`, `public/api.js`, `public/app.css`,
  `tests/parsers.test.js`, `tests/activity.test.js`, `tests/fixtures/` (made-up run answers
  in the real shapes), `README.md`
- **Covers:**
  - **One analysis card** on a run's page, in place of the drift card. A headline sentence,
    then four reads, each a plain finding with its numbers:
    1. **Hills.** Actual pace beside effort pace, and how much the route cost or gave back.
    2. **Heart-rate drift, corrected for hills.** Runs use effort pace per heartbeat, first
       half against second half, so a climb in the second half no longer looks like fading.
       Power per heartbeat is given as a cross-check: the two agree, or the card says they
       do not. Rides and hikes keep today's calculation.
    3. **Form.** Cadence, stride length and ground time, first half against second half, and
       whether a change went with a change in effort pace or against it. A change is only
       called out past a starting threshold kept in one place in `src/analysis.js`.
    4. **Recovery.** Heart rate at stop, the fall after one and two minutes, and the
       120-second curve. Shown for any sport Coros sends it for.
  - **Lap charts.** Effort pace drawn with actual pace on the pace chart (same unit, one
    axis). Under pace and heart rate, a third to-scale chart with a chooser: cadence, stride
    length, ground time or power. One touch still reads the lap on all of them. The lap
    table gains the same columns.
  - **Similar workouts** for runs compare by effort pace, so a hilly run is judged against
    flat ones fairly. The figures come from summaries the sync already stores.
  - **Recovery curve storage.** One more read-only request per workout
    (`queryActivityDetail`, already on the allowlist), made the first time the workout is
    opened and kept. Only the recovery readings are stored from it. Ryan runs one short
    statement in Supabase to add the columns; until then the page works without the
    recovery read.
  - Every read appears only when its numbers were sent, so a run recorded without the chest
    strap, or a ride, shows fewer reads and no empty boxes.
- **Verified by:** tests for the parsers and every calculation, on made-up runs in the real
  shapes (including a run with no ground time, a ride, and a workout with no recovery
  reading). A browser run at phone width in light and dark, at 320 pixels and at desktop
  width: no sideways scrolling, no console errors, the chooser and touch readouts work. The
  figures checked privately against Ryan's two run files. Then Ryan runs acceptance check 9.
- **Routing:** sonnet, medium effort, main thread
- **As built (2026-12-31):** 17 files against about 15 planned. 253 tests pass. On Ryan's two runs the
  effort pace, cadence, stride length, power and recovery figures match what Coros reports
  for them. Two things differ from the plan as written:
  - Power is not a read of its own. It sits inside the drift read as the cross-check, so the
    card has four reads and not five figures side by side.
  - Stride length is shown in the form read but not judged, because it follows the slope as
    much as the effort. Form is judged on cadence and ground time at the same effort.
  - Also fixed on the way: Home printed the word "null" above the status card when nothing
    needed doing, and Settings printed "false" while Coros was not connected.

### M11 Zones, and comparisons across runs

- **Files (about 14):** `src/zones.js` (new), `tests/zones.test.js` (new), `src/activity.js`,
  `src/insights.js`, `src/sync.js`, `src/db.js`, `server.js`, `public/views/activity.js`,
  `public/views/insights.js`, `public/charts.js`, `public/app.css`,
  `tests/insights.test.js`, `tests/sync.test.js`, `README.md`
- **Covers:**
  - **Zones worked out the way the Coros app does.** Six zones from the threshold heart
    rate and threshold pace Coros sends (the latest on or before the day of the run), using
    the percentage bands on the Coros app's Heart Rate Zone (lactate threshold) and Pace
    Zone screens. The edges are shown on the page so they can be checked against the app.
    The bands, as shares of the threshold (for pace, of threshold speed):

    | Zone | Heart rate | Pace |
    |---|---|---|
    | 1 Recovery | under 80% | under 73% |
    | 2 Aerobic Endurance | 80 to 90% | 73 to 86% |
    | 3 Aerobic Power | 91 to 95% | 87 to 93% |
    | 4 Threshold | 96 to 102% | 94 to 102% |
    | 5 Anaerobic Endurance | 103 to 106% | 103 to 113% |
    | 6 Anaerobic Power | over 106% | over 113% |
  - **A fifth read on the run's analysis card: do the zones agree?** Each lap is placed in a
    pace zone by its effort pace and in a heart-rate zone by its average heart rate. Time in
    each zone by pace and by heart rate sits side by side, with a sentence such as "pace
    read one zone higher than heart rate for most of this run". Judged lap by lap, because
    that is what Coros sends; the card says so.
  - **Insights, running efficiency by effort pace.** The distance-per-heartbeat chart for
    running uses effort pace, and includes trail runs, so hilly and flat runs compare.
  - **Insights, pace against heart rate.** One dot per run: effort pace and average heart
    rate, each as a share of that day's threshold, over the zone grid. Runs where the two
    agree sit on the diagonal. Road and trail are marked apart, because footing costs heart
    rate that effort pace does not see. A sentence says which way they have leaned lately.
  - **Insights, recovery over time.** The one-minute fall in heart rate after runs and rides,
    workout by workout. For this the hourly sync asks Coros for the recovery reading of new
    workouts, and works back through the last 90 days a few at a time, inside the existing
    limit on requests per run.
- **Verified by:** tests for the zone edges (against made-up thresholds), the zone read, the
  three Insights calculations and the sync's extra requests staying inside its limit. The
  same browser run as M10. Zone edges checked privately against Ryan's two Coros
  screenshots. Then Ryan runs acceptance checks 10 and 11.
- **Routing:** sonnet, medium effort, main thread
- **As built (2026-12-31):** 19 files against about 14 planned (the extra ones are tests and
  the schema). 270 tests pass. On Ryan's two runs the heart-rate zone edges match his Coros
  screenshot exactly, the road run reads as "agree" and the trail run as heart rate higher,
  which is what the laps show. Differences from the plan as written:
  - The zone grid on Insights gives every zone the same size, so the six "same zone" boxes
    sit on a true diagonal. Drawn to the real percentages, zones 2 to 5 were too narrow to
    read on a phone.
  - "Lately" is the last 10 runs of a kind, and needs 3 before it says which way they lean.
  - Recovery readings: the sync asks for up to 5 per run, tries a failing one 3 times, and
    needs one more new column (`detail_tries`), so `supabase/schema.sql` is run once more.
  - Found on the way: the real database did not send the thresholds with the daily rows, so
    zones would have been empty on the deployed app. Fixed, with a test of what is asked for.
- **Then a second review:** one reviewer on opus with fresh context, given SCOPE.md and the
  diff of M10 and M11 only.

### M12 Insights: pace against heart rate as lines, and a cadence trend

- **Size:** S
- **Files (about 10):** `src/insights.js`, `src/zones.js`, `server.js`,
  `public/views/insights.js`, `public/charts.js`, `public/views/settings.js`,
  `public/app.css`, `tests/insights.test.js`, `tests/zones.test.js`, `README.md`
- **Covers:**
  - **Pace against heart rate as a line graph.** Time runs across; the six zones run up,
    each the same height, with a hairline at every zone edge. Two lines on that one scale:
    each run's pace zone (by effort pace) and its heart-rate zone (by average heart rate),
    with a mark for every run. Where the lines sit apart, the two disagreed. A chooser
    switches between road runs and trail runs, so there are never more than two lines. The
    count of the last 10 runs and which way they lean stays above it, and the table stays
    below. The six-by-six grid and its chart code are removed.
  - **Cadence trend.** One mark per run of 20 minutes or more at its average steps a
    minute, the middle of each six weeks drawn through them, and the figure now against
    twelve weeks earlier, as on the efficiency chart. Road runs and trail runs are marked
    apart and the line is drawn from road runs, because trails lower cadence. The readout
    gives the run's pace beside its cadence, since cadence rises with pace.
  - **A cadence target.** Set in Settings (blank for none), kept with the weekly target, and
    drawn on the chart as a dashed line with its name and number.
  - No new Coros requests: cadence is already in each run's stored summary.
- **Verified by:** tests for the cadence trend and the points behind the zone lines, on
  made-up runs. A browser run at phone width in light and dark, at 320 pixels and at desktop
  width: no sideways scrolling, no console errors, the chooser and the touch readouts work,
  the target line appears and goes when the setting is cleared. Then Ryan runs acceptance
  checks 12 and 13.
- **Routing:** sonnet, medium effort, main thread
- **As built (2026-12-31):** 11 files against about 10 planned. 273 tests pass. As planned,
  with two details worth knowing: the pace line is drawn in the sport's colour and the
  heart-rate line in the text colour, the same pairing as the zone bars on a workout page;
  and a cleared cadence target is stored as 0, because the settings table takes no empty
  values.

### M13 Time in zone for every workout, and zone intensity in the status

- **Size:** M
- **Files (about 16):** `src/zones.js`, `src/sync.js`, `src/activity.js`, `src/db.js`,
  `supabase/schema.sql`, `src/status.js`, `config/thresholds.js`, `src/alerts.js`,
  `src/insights.js`, `server.js`, `public/views/insights.js`, `public/views/status.js`,
  `public/views/home.js`, `tests/zones.test.js`, `tests/sync.test.js`,
  `tests/status.test.js`, `tests/alerts.test.js`, `README.md`
- **Covers:**
  - **Time in each heart-rate zone, per workout.** Each lap's time goes to the zone of its
    average heart rate, using the threshold heart rate Coros held that day. A workout with
    no usable laps (one long lap, or none) goes whole to the zone of its average heart
    rate. The six totals are stored on the workout, so nothing has to re-read laps to draw
    a week. A workout without heart rate is not counted.
  - **The sync fetches laps itself.** Up to 5 workouts a run, newest first, back through the
    stored twelve months, each asked once (three tries if Coros cannot answer). It runs
    after summaries and recovery readings and inside the existing budget of 40 requests a
    run. A workout page that is opened first still fetches its own, as today. Three new
    columns on `activities`, so `supabase/schema.sql` is run once more; until then nothing
    is fetched and the app works as before.
  - **Intensity on Insights.** Week by week, the share of training time in Z3 and above as
    a line, with the limit drawn as a dashed line, and a table giving the time in every
    zone for each week. It follows the 3, 6 or 12 months chooser.
  - **A new status reason: too much time in the hard zones.** Flagged when Z3 and above
    hold more than half of the last 7 days' workout time with heart rate, and at least 90
    minutes were counted. It makes the day yellow by itself, and red when the load ratio is
    yellow too, the same weight HRV, resting heart rate and sleep have. Both numbers live
    in `config/thresholds.js`. The reason is spelled out on Home, on the Status page with
    the 7-day figure, and in the alert email.
  - **The 12-month replay includes the new reason,** marking the weeks it would have
    changed, so the rule can be judged against weeks Ryan remembers before he relies on it.
    The replay fills in as the sync works back through the year's laps.
- **Verified by:** tests for time in zone (laps, the one-lap fallback, no heart rate, a
  threshold that changes mid-year), for the sync's lap fetch (budget, order, failures, a
  database without the new columns), for the status rule at and around its limits, and for
  the email text. A browser run as in M12. Time in zone checked privately on Ryan's two run
  files. Then Ryan runs acceptance check 14 and looks at the replay.
- **Routing:** sonnet, medium effort, main thread. If the replay marks many more weeks than
  Ryan expects, tuning the rule is a judgement call: opus for that step.
- **As built (2026-12-31):** 19 files against about 16 planned. `src/activity.js`,
  `src/alerts.js` and `public/views/home.js` needed no change: the sync reuses the lap
  reader as it is, and Home and the email already print whatever reasons the status gives.
  `public/charts.js` changed instead (the weekly line needed a dashed limit and a fixed
  0 to 100% scale), and `tests/db.test.js` and `tests/insights.test.js` gained tests. Three
  columns, not two: the zone times, when they were worked out, and a count of failed lap
  requests. The status download now carries each workout's zone times, so the rule can be
  tuned against a real year. 296 tests pass. Browser run on a phone in light and dark, at
  320 px and on a desktop: no sideways scroll, no console errors. Time in zone checked
  privately on Ryan's two run files: every lap's time was counted and the totals match the
  workout's length. Not checked: the Coros app's own time-in-zone figures (acceptance check
  14), and the Supabase versions of the new database calls against a real database.

### M14 Planned workouts on the calendar

- **Size:** M
- **Files (about 13):** `src/plans.js` (new), `tests/plans.test.js` (new),
  `supabase/schema.sql`, `src/db.js`, `server.js`, `public/views/calendar.js`,
  `public/views/home.js`, `public/api.js`, `public/app.css`, `tests/db.test.js`,
  `tests/auth.test.js`, `README.md`, `LATER.md`
- **Covers:**
  - **A plan is a day, a sport, a size and a zone.** Sport is one of the dashboard's five
    groups (running, trail and hiking, cycling, climbing, strength and other). Size is a
    distance, entered in miles or kilometres to suit the device, or a time for sports
    without distance. Zone is Z1 to Z6, or none for climbing and strength. Up to three
    plans a day.
  - **Planning from the calendar.** Tap a day today or ahead, then **Plan a workout**. A
    short form made for one thumb. A planned day shows an outlined mark in the sport's
    colour on the month view, where a recorded day is filled. Tapping a plan opens it to
    change or delete.
  - **Home** shows today's plan and the next one after it.
  - **After the day:** each plan is set against what Coros recorded that day.
    - **Done:** a workout of the same sport group, within 15% of the planned distance or
      time, whose busiest heart-rate zone (from M13) is the planned zone.
    - **Changed:** a workout was recorded but the sport, the size or the zone differs. It
      says which, with both values ("planned Z2, mostly Z3").
    - **Missed:** nothing was recorded that day.
    - A plan with no zone is judged on sport and size only. Today's plan waits until a
      workout arrives or the day ends.
  - **Stored in the dashboard's own database** (a new `planned_workouts` table, so
    `supabase/schema.sql` is run once more). Four new addresses to list, add, change and
    delete plans, each behind the password and with every field checked. Nothing is sent
    to Coros; the read-only tool list is untouched.
- **Verified by:** tests for the checks on each field, for done, changed and missed
  (including two plans in a day and a plan with no zone), and for the new addresses
  refusing a request without a session. A browser run at phone width that adds, changes
  and deletes a plan, in light and dark, at 320 pixels and at desktop width. Then Ryan runs
  acceptance check 15.
- **Routing:** sonnet, medium effort, main thread
- **As built (2026-12-31):** 13 files against about 13 planned. `tests/auth.test.js` needed
  no change: its test already walks every `/api` address the app has, so the four new ones
  are covered there, and `tests/plans.test.js` checks them again by name, including with the
  hourly job's secret. `PLAN.md` and `tests/db.test.js` aside, the list is as planned.
  Decisions made while building:
  - Running, trail and hiking, and cycling can be planned by distance **or** by time;
    climbing and strength by time only, and without a zone.
  - A plan can be made up to a year ahead, so the month view now steps forward that far.
  - Today, a workout of another sport does not answer a plan: the planned one may still
    come. After the day, a spare workout of another sport makes the plan "changed".
  - Each workout answers one plan. With two plans of the same sport, each takes the
    workout closest to it.
  - A past plan can be removed but not changed, so the record of what was planned cannot be
    edited to match what was done.
  - Every change answers with the whole list of plans, so the calendar redraws without a
    second request. Without the new table, plans read as empty and saving says to run the
    schema; Settings shows the database as needing the schema.
  314 tests pass. Browser run on a phone in light and dark, at 320 px and on a desktop:
  added, changed and deleted plans, filled a day to three, saw done, changed and missed on
  past days; no sideways scroll, no console errors. Not checked: the Supabase versions of
  the plan calls against a real database, and acceptance check 15 with a real workout.
- **Then a third review:** one reviewer on opus with fresh context, given SCOPE.md and the
  diff of M12 to M14 only.

## Phase 4 review (2026-12-31)

One reviewer with fresh context read SCOPE.md and the whole build as a single diff. It found
no secrets or real data in the repository, no way to write to Coros, and no training data
reachable without the password. It reported eight problems.

Fixed:

1. **The hourly job's public log showed how many Coros requests each run made,** which is one
   more for every new workout, so it showed when training happened. The dashboard now tells
   the job only whether the run worked, and the log prints nothing else.
2. **The email step failed, or printed an extra line, only when an email existed.** It now
   signs in to the mail server and reports back on every run, so its log is the same with or
   without an email. A failure at the `send` step itself still shows; see the README.
3. **The Recovery tab could not load** when every stored load figure was older than the
   period shown.
5. **Start coordinates were kept inside stored Coros responses,** although the README said
   they were not stored. They are now removed before a response is stored, and the README has
   one SQL statement to clear the earlier ones.
6. **Scheduled syncs could start 55 minutes apart.** The limit is now a full hour.
8. **Two copies of the server refreshing the sign-in at once** (during a deploy) could wipe
   the stored sign-in. The loser now keeps the winner's tokens.

Left as built, with the reason:

4. **The first 12 months take about eight sync runs, not "a few minutes"** as acceptance
   check 2 says. Each run keeps to a fixed number of Coros requests, as the scope's own risk
   list expected ("may take a few hours"). Loading faster means asking Coros for more per
   run. It matters only on a first connect; the stored year is already loaded.
7. **"Today" comes from the phone's date** when it is within a day of the server's, not from
   the account's date at the last sync. The last sync can be an hour old, so just after
   midnight the account's date would still be yesterday. Away from the home time zone, today's
   marker can be a day off until the watch syncs.

Tests tightened: the hourly job's answer is now checked field for field, so a count cannot
come back unnoticed. Still without tests: the screens in `public/` (checked by browser runs)
and the email script (checked against a local mail server, with and without an email
waiting).

## Open decisions

Each has a default the build will follow unless Ryan says otherwise.

1. **Branch.** The repository was empty, so the working branch became its default branch.
   Render deployed from it during the build. At handover on 2026-12-31, with Ryan's go-ahead,
   `main` was created from it. Render's branch setting is Ryan's to change.
2. **Definitions** of streaks, weekly target, similar workouts and normal range, as written
   under M4 to M6.
3. **Starting thresholds** in M7. They are a first guess, to be checked against his own year
   in the replay.
4. **Zone check, lap by lap** (M11). Coros does not send time in zone, so each lap counts
   whole towards one pace zone and one heart-rate zone. Finer zones need the raw workout
   file and are in LATER.md.
5. **Recovery readings** (M10, M11). One more read-only request per workout, once. The sync
   fetches them for new workouts and the last 90 days only; older workouts get theirs when
   opened.
6. **Zone bands** (M11) are the ones the Coros app shows by default. If Ryan edits them in
   Coros, the dashboard will not follow until the setting in LATER.md is built.

7. **What counts toward the hard-zone share** (M13). Every recorded workout with heart rate,
   recovery sessions included, because easy time is what balances hard time. Zones come from
   the one threshold heart rate Coros sends, which is a running figure, so rides and climbs
   land low. If that hides hard rides, the fix later is a threshold per sport.
8. **The starting rule** (M13): more than half of the last 7 days in Z3 and above, with at
   least 90 minutes counted. To be checked against the replay before Ryan relies on it.
9. **"Done" needs the busiest zone to equal the planned zone** (M14), not merely to be next
   to it. Lap-by-lap zones are coarse, so an easy run with a hilly middle may read as
   changed. If that happens often, loosen it to "the planned zone or the one beside it".
10. **Plans use the dashboard's sport groups** (M14), not Coros's forty-odd sport names, so
    "running" matches a road, track or treadmill run.

## Second review, M10 and M11 (2026-12-31)

One reviewer with fresh context read SCOPE.md and the diff of M10 and M11 only. It found no
real data or secrets in the diff and nothing that writes to Coros. It raised seven points.

Fixed:

1. **A run could be drawn in one zone and described as another** on the Insights zone grid.
   Heart-rate zones start on whole beats, and the grid placed runs by percentage alone, which
   can differ by one zone right at an edge. The mark is now always drawn in the box the text
   names.
2. **A ride recorded with a cadence sensor would have got a Form read and "steps a minute".**
   Form is now read only for sports on foot, and a ride's lap cadence is labelled as pedal
   turns (rpm).
3. **A second the watch missed in the recovery curve shifted every later reading** one second
   early. Missed readings are now kept as gaps.
4. **The opening line could say "heart rate held" while the read below called it unclear,**
   when pace and power disagreed. The opening line now says they disagree.

Checked and not a problem:

5. Recovery readings reach the workout page in the real database (the workout is read whole).
6. The threshold columns the zones need have been in the database since M3, and the sync has
   been writing them since then.
7. Bar widths set from script are allowed by the content security policy; the browser runs
   log no violations.

Left as built, for Ryan to decide: the reviewer counted comparing similar runs by cadence,
stride length and power as beyond the scope, which names effort pace only. It was built in
M10 and is described in the README.

Acceptance checks 9, 10 and 11 need Ryan's own data and the Coros app beside the dashboard.

## Third review, M12 to M14 (2026-12-31)

One reviewer on opus with fresh context, given SCOPE.md and the diff of M12 to M14 only.

**Fixed:**

- **Time in zone week by week on the Status page.** The scope asks for it on Insights and on
  the Status page; the Status page had only today's 7-day figure. Each week in the year
  strip's readout and in the list of yellow and red weeks now gives its share of workout
  time in zone 3 and above.
- **Before the schema is re-run, Insights said time in zone was "still being worked out".**
  Nothing can be worked out without the new columns. The card now says the database needs
  updating instead.
- **A test that proved nothing about plans.** It only read the names of the Coros tools. It
  now adds, lists, changes and deletes a plan and checks that no request leaves the server.
- **A redundant date check** in the plan rules, removed. It could not fail, but read as if
  it could throw.

**Checked and not a problem:**

- Saving zone times writes `updated_at`; the `activities` table has had that column since
  the first schema.
- A missing `planned_workouts` table makes the database check say the schema needs running.
  Only the Settings screen reads that answer, and it shows it as a prompt.
- An impossible date in a plan (day 32, month 13) is refused with "The day is not a date",
  not a server error; the tests cover both.

**Left for Ryan to decide:**

- **Runs and rides can be planned by time as well as distance.** Decided 2027-01-01: Ryan
  wants time as an option in place of distance, so this stays as built and SCOPE.md now
  says so.
- **Headline figures on the Cadence and Time in zone cards** (the latest trend value, the
  four-week hard-zone share) are not asked for in the scope; they follow the other cards.
- The cadence chart leaves out runs under 20 minutes, so check 13 needs runs longer than
  that.

## Check 12 fix: Insights reads runs the way their workout pages do (2027-01-01)

Ryan chose this as the one update to build before the next push to `main`. The third review
found that acceptance check 12 could fail on a borderline run: Insights placed each run by
its whole-run averages, while the workout page reads lap by lap.

**As built:**

- **One reading, stored once.** When the sync works out a run's time in zone (M13) it now
  also keeps the run's lap-by-lap reading of pace zone against heart-rate zone: the verdict,
  the share of the run in each state, the busiest zone by each, and where the run sat on
  the zone scale on average. It is the same function the workout page calls, with the same
  thresholds (both look back 120 days from the run), in one more column, `zone_read`. No
  extra requests to Coros.
- **Insights draws from that reading.** Each run's verdict, the count of the last 10 runs
  and the two lines all come from it. "Only partly agreed" is now counted on its own. A run
  not yet read falls back to its whole-run averages and is marked as such in its readout
  and with a dash in the table.
- **Runs already worked out are read again.** Running `supabase/schema.sql` adds the column
  and marks those runs to be done again. Their laps are already stored, so this is 5 runs
  per hourly sync with no requests to Coros.
- **Older databases keep working.** The activity list is asked for with both zone columns,
  then without `zone_read`, then without either; saving a reading falls back the same way.
- **Tested in code.** A test syncs the made-up account and compares every run on Insights
  with its own workout page: verdict, shares, zones and place on the scale all match.

**Not changed:**

- The chart is still two lines. A run that disagreed one way for half and the other way for
  half can have its two marks close together while its reading says "partly agreed"; the
  readout and the table carry the reading.
- A reading is kept as worked out on the day. If Coros later sends a different threshold
  for a day already read, the stored reading is not redone; the workout page would show the
  new one. This has the same limit as time in zone.

**Files:** `src/zones.js`, `src/sync.js`, `src/db.js`, `supabase/schema.sql`, `server.js`,
`public/views/insights.js`, tests, `README.md`.
