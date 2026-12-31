# Scope: Coros training dashboard

Status: **approved by Ryan** on 2026-12-30

## Problem

The Coros app records good data but does not show training consistency on a calendar, make
individual workouts easy to compare, show how the body is responding to training, or warn
when load is building toward an overuse injury. This app pulls Ryan's own Coros data into a
private, phone-first dashboard that does those four things.

## Who uses it

Ryan only. One Coros account, one password-protected dashboard, mostly viewed on a phone.

## Sports covered

Road running, trail running and hiking, cycling, climbing and bouldering, strength and other.
Every sport counts toward consistency and total load. Running and cycling get the most detail
because Coros records the most for them.

## v1 must-haves

Six, one over the usual cap of five, at Ryan's request.

1. **Coros connection and sync.** Sign in to Coros once from the app (official OAuth, no
   partner application). The app then syncs new data about once an hour, has a "Sync now"
   button, and backfills the last 12 months on first connect. The app only ever reads from
   Coros; it never changes anything in the account.
2. **Consistency calendar.** Month view and year heatmap, coloured by sport. Current and
   longest streaks, weekly targets hit or missed, and a tap on any day opens that day's
   activities.
3. **Activity deep-dives.** A page per workout: summary numbers, lap table, pace and heart
   rate by lap, heart-rate drift across the session, and a comparison with similar past
   workouts in the same sport. Climbing sessions show whatever Coros records for them.
4. **Over-reaching status with email.** One green / yellow / red status built from short-term
   vs long-term load, week-over-week ramp, and HRV, resting heart rate and sleep against
   Ryan's own baseline. The reasons are spelled out in plain words. An email goes out through
   Gmail when the status gets worse.
5. **Recovery trends.** HRV, resting heart rate, sleep and stress charted over time against
   training load, each with Ryan's own normal range marked, so it is clear how the body
   responds to hard weeks and easy ones.
6. **Phone-first home screen behind a password.** Today's status, this week against target,
   the latest workout, and a breakdown by sport. Works one-handed on a phone and also on a
   desktop.

**Added after approval, at Ryan's request (2026-12-31):** better charts across the app, built
as milestone M9 in [PLAN.md](PLAN.md). It deepens must-haves 3, 4 and 5 from data already
stored: an **Insights** tab (weekly training time by sport, distance per heartbeat for running
and cycling, and how HRV and resting heart rate answer the morning after hard days), the load
ratio drawn behind the status, and lap charts drawn to scale. No new Coros requests.

**Added after approval, at Ryan's request (2026-12-30, planned 2026-12-31):** a fuller run
and ride analysis, built as milestones M10 and M11 in [PLAN.md](PLAN.md). It extends
must-have 3. Coros shows effort pace, cadence, stride length, ground time, power, recovery
heart rate and zones as separate figures; here they become one analysis on the workout page,
read the way heart-rate drift already is:

- **Hills:** effort pace beside actual pace, for the run and for each lap.
- **Heart-rate drift corrected for hills,** with running power as a cross-check.
- **Form:** whether cadence, stride length and ground time held through the run.
- **Recovery:** how far heart rate fell one and two minutes after stopping, with the curve.
- **Zones:** whether the pace zone and the heart-rate zone agree, lap by lap, using the zone
  bands Coros shows and the thresholds Coros sends.
- **Across runs,** on the Insights tab: running efficiency by effort pace, so hilly and flat
  runs compare; pace against heart rate, each relative to threshold; and recovery over time.

Each read appears only when Coros sends its numbers. Rides get drift and recovery; power and
cadence would appear on rides if a sensor ever records them. It costs one more read-only
request per workout (the recovery curve), asked once and kept.

**Also built beyond the six must-haves.** The Phase 4 review listed these as outside the
scope as written. Each was in the plan Ryan approved or was asked for during the build:

- The **status replay** (the last 12 months, week by week, with the rules) and the **status
  data download**: how the starting thresholds were checked against a real year in M7.
- The **Download Coros data** button on a workout page: asked for in M5 to find what the page
  leaves out. It makes three read-only requests per tap.
- The **connection check and sample pack** in Settings: the M2 connection test, kept as a
  way to see whether Coros has changed its answers.

## Not in v1

- Full history older than 12 months (needs the bulk export from Coros Training Hub).
- Second-by-second charts and route maps from FIT files.
- Writing to Coros: training plans, workouts, weight entries.
- AI-written summaries or coaching advice.
- Phone push notifications, an installable app, Google Chat alerts.
- More than one user, or other sources such as Strava or Garmin.
- Personal records, race predictions, gear tracking, weight tracking.

## Constraints

- **Hosting:** Node and Express on Render, data in Supabase, an hourly sync triggered by a
  GitHub Action. Same pattern as the IT Ticket Board.
- **Data source:** the official COROS MCP server (`mcp.coros.com`), with OAuth sign-in to
  Ryan's own account.
- **Privacy:** this repository is public. No health data, tokens or secrets are ever
  committed. Tokens live in Supabase and are only used server-side.
- **Sync manners:** COROS asks for at least an hour between scheduled polls and for narrow
  queries. The app follows both.

## Acceptance checks

Ryan can run each of these himself on the deployed app.

1. Open the site on a phone without the password: nothing about training is visible.
2. Enter the password, tap **Connect Coros**, sign in, and land back on the dashboard marked
   as connected. The last 12 months of activities appear within a few minutes.
3. Finish a workout and sync the watch. It appears in the dashboard within about an hour, or
   straight away after **Sync now**.
4. Compare the last 90 days of the calendar with the Coros app: the same days are filled, and
   the streak count is right.
5. Tap a day, open a run, and check the lap table against the Coros app. The pace and heart
   rate chart and the comparison with similar past runs both show.
6. The home screen shows a green, yellow or red status with its reasons. **Send test email**
   delivers an email, and a status that gets worse sends one on its own.
7. The recovery page charts HRV, resting heart rate, sleep and stress for the last 12 months
   with training load alongside. Last night's sleep and HRV match the Coros app.
8. On a phone-width screen there is no sideways scrolling and every screen is reachable with
   one thumb.
9. Open a hilly run. One analysis card says what the hills cost, whether heart rate drifted,
   whether form held and how fast heart rate came down. Effort pace, cadence, stride length
   and power for the run and for each lap match the Coros app, and the one- and two-minute
   recovery figures match Coros's recovery heart rate.
10. On the same run, time in each zone by pace and by heart rate sits side by side, with a
    sentence saying whether they agree. The zone edges match the Coros app's Heart Rate Zone
    and Pace Zone screens.
11. On Insights, a road run and a trail run at a similar effort sit near each other on the
    running efficiency chart, and the pace-against-heart-rate chart shows on which runs the
    two disagreed.

## Open risks

- **The Coros connection is built for AI assistants, not for apps like this.** COROS says it
  may change the tools and that some return text, not structured data. All Coros calls will
  sit in one module that keeps the raw responses, so a change means fixing one place.
- **No "give me everything" call.** Activity queries have no paging or totals, so the backfill
  walks through the year in small date windows, and HRV and stress come at most a week per
  request. The first backfill may take a few hours to stay within COROS's limits. Anything
  older than 12 months needs the bulk export.
- **Raw workout files are capped at 50 a day.** v1 deep-dives use lap data, which is not
  capped, and leave second-by-second data for later.
- **The login token changes on every refresh.** Only the server refreshes it, one request at a
  time. If it ever lapses, the dashboard asks Ryan to reconnect.
- **The sign-in grants read and write access;** there is no read-only option. The app keeps a
  fixed list of read-only tools and refuses to call anything else.
- **The over-reaching status is a rule of thumb, not medical advice.** Load figures come from
  heart rate, which undercounts climbing and strength work. For those, v1 leans on session
  count and duration.
- **Render's free tier sleeps when idle.** The GitHub Action wakes it for each sync, as on the
  Ticket Board.
- **Not yet tested against the live service.** The plan rests on COROS's published guides.
  The first build milestone is a small connection test that records real responses before
  anything is built on top of them.

## Size

**M: several sessions, at the upper end.** There are six separate pieces (sign-in and sync,
storage, calendar, deep-dives, recovery trends, alert rules and email) and a deployment,
likely 25 to 30 files. None is hard on
its own, but the Coros connection is new and unproven, so it gets its own milestone first.
