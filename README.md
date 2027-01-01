# Training dashboard

A private, phone-first dashboard built on my own Coros data: a consistency calendar, workout
deep-dives, recovery trends, and a warning when training load is building toward an overuse
injury.

[SCOPE.md](SCOPE.md) says what v1 includes, [PLAN.md](PLAN.md) records how each part was built
and where it differs from the plan, and [LATER.md](LATER.md) holds ideas that were left out
on purpose.

> This repository is public. Training data, tokens and passwords never go in it. They live in
> Supabase and in Render's environment settings.

## How it runs

- **Render** runs the Node and Express server.
- **Supabase** stores the data.
- **GitHub Actions** runs the tests on every push and starts the hourly Coros sync. The sync
  itself runs on Render; the Action only asks for it and checks that it finished. The same
  hourly job sends the alert emails, because Render's free web services cannot reach a mail
  server.

## Setup

### 1. Supabase

1. Create a project at [supabase.com](https://supabase.com).
2. Open the **SQL editor**, paste in the whole of [`supabase/schema.sql`](supabase/schema.sql)
   and run it. Run it again after any update that changes that file; it skips what already
   exists.
3. From the project's API settings, note the **project URL** (`https://<project-ref>.supabase.co`)
   and the **secret key** (older
   projects call it the `service_role` key). The secret key gives full access to the data, so
   it only ever goes into Render.

### 2. Render

1. Create a **Web Service** from this repository.
2. Use these settings:

   | Setting | Value |
   |---|---|
   | Branch | `main` |
   | Runtime | Node |
   | Build command | `npm install` |
   | Start command | `npm start` |
   | Health check path | `/healthz` |

3. Add the environment variables:

   | Variable | Value |
   |---|---|
   | `DASHBOARD_PASSWORD` | The password you will type to open the dashboard. Make it long. |
   | `SESSION_SECRET` | Any long random string. Render's **Generate** button works. |
   | `SUPABASE_URL` | The project URL from Supabase. It looks like `https://abcdefgh.supabase.co`. Not the dashboard address in your browser's address bar. |
   | `SUPABASE_SERVICE_KEY` | The secret key from Supabase |
   | `APP_URL` | The service's public address, e.g. `https://your-app.onrender.com`, no trailing slash |
   | `TOKEN_KEY` | Any long random string. Encrypts the Coros sign-in before it is stored. Render's **Generate** button works. |
   | `CRON_SECRET` | Any long random string. Lets the hourly job start a sync. The same value goes into GitHub (see step 5). |

4. Deploy, then open the address on your phone.

### 3. Check it

- Before signing in, only the password box shows.
- After signing in, **Settings** lists Password protection and Database, each with a green
  dot. An amber or red dot comes with a line saying what to fix.

Changing `DASHBOARD_PASSWORD` or `SESSION_SECRET` signs every device out. Eight wrong passwords
from one address lock sign-in from that address for 15 minutes.

### 4. Connect Coros

1. In **Settings**, tap **Connect Coros** and sign in on Coros's own page.
2. Back in Settings, the Coros row turns green. Tap **Run connection check**. It lists the
   tools Coros offers and takes one small sample from each one this app reads.
3. **Download sample pack** saves the full responses from that check. They include your own
   health data, so keep the file private.

What the connection can and cannot do:

- **Read-only.** Coros's sign-in grants write access as well; it has no read-only option. The
  app keeps a fixed list of read-only tools in
  [`src/coros/client.js`](src/coros/client.js) and refuses to call anything else.
- **Encrypted at rest.** The Coros tokens are stored in Supabase encrypted with `TOKEN_KEY`.
  Changing `TOKEN_KEY` makes the stored sign-in unreadable, so you would connect again.
- **Long-lived.** The app renews the sign-in by itself. If Coros ever stops accepting it,
  Home shows **Coros needs reconnecting** with a **Reconnect Coros** button, and the hourly
  job fails so that GitHub emails you. Everything already stored is kept.
- **Disconnect** revokes the sign-in at Coros and deletes the stored tokens. Synced data stays.

The app finds your regional Coros server by itself (for US accounts, `mcpus.coros.com`). If
calls fail because your account lives in another region, set `COROS_MCP_URL` on Render to
that region's address, for example `https://mcpeu.coros.com/mcp`, and connect again.

### 5. Sync

1. Run [`supabase/schema.sql`](supabase/schema.sql) in the Supabase SQL editor again. It adds
   the tables the sync fills.
2. In **Settings**, tap **Sync now**. The first run stores the last week and starts on the
   history. Each run makes at most 40 requests to Coros and then stops; the twelve months of
   history load a few weeks per run, then the details of older activities.
3. Turn on the hourly job. Pick a long random string and save it in two places:
   - Render → the service → **Environment** → `CRON_SECRET`
   - GitHub → this repository → **Settings → Secrets and variables → Actions → New repository
     secret** → name `CRON_SECRET`, same value

   The job is [`.github/workflows/sync.yml`](.github/workflows/sync.yml). If the app's address
   is not `https://coros-data-dashboard.onrender.com`, change `DASHBOARD_URL` near the top of
   that file. To run it once by hand: **Actions → Hourly Coros sync → Run workflow**.
4. When the history has finished, **Settings → Sync** lists the number of activities per
   month. Compare a few months with the Coros app.

How the sync behaves:

- **What it stores.** Activities (sport, day, times, distance, heart rate, calories, place
  name, training load, climb), and one row per day of health, sleep, overnight HRV, training
  load and recovery. Start coordinates are not stored: they are taken out of each Coros
  response before it is kept. Responses kept before this was added (2026-12-31) still hold
  them; to clear those, run this once in the Supabase SQL editor:

  ```sql
  update raw_responses
  set body = regexp_replace(body::text, 'Start Coordinates:[^\\"]*', 'Start Coordinates: not stored', 'gi')::jsonb
  where body::text ilike '%Start Coordinates:%';
  ```
- **Safe to repeat.** Running it twice changes nothing. A run that is cut off carries on from
  the same week next time. An activity deleted in Coros is removed here at the next sync.
- **Polite to Coros.** Requests are a second apart, each run has a fixed request budget, and
  scheduled runs are at least an hour apart, as Coros's developer guide asks.
- **Problems are shown, not hidden.** If Coros changes a response so it can no longer be read,
  that week or value is listed under **Settings → Sync** and the rest still loads. The hourly
  job fails, and GitHub emails you, only when a run stops early.
- **The job's log is public** because this repository is. The dashboard tells the job only
  whether the run worked: no times, no counts of requests or skipped items, no details. (A
  run makes one more request for each new workout, so a count would show when you train.)
- **Old responses.** Every Coros response is kept as received for two weeks so it can be read
  again after a format change. Responses from the one-off history load are kept for good.

### 6. Alert emails

Add the three mail secrets on GitHub and send a test email. The steps are under
[Alert emails](#alert-emails) below.

## Home and calendar

Home shows a card at the top when something needs doing before the numbers can be trusted:
Coros needs reconnecting, the last sync did not finish, or no sync has completed for 12 hours.


- **Home** shows this week against the weekly target, the day streak, weeks on target, the
  latest workout, and the last four weeks by sport. When something is planned it also shows
  today's plan and the next one after it.
- **Calendar** has a month view and a twelve-month view, coloured by sport. Tap a day to list
  its activities, tap a sport to show only that sport, and read each week's result in the last
  column of the month view.

### Planning workouts

Tap a day, today or up to a year ahead, then **Plan a workout**. A plan is a sport, a size and
a zone:

- **Sport** is one of the five groups. **Size** is a distance or a time for running, trail and
  hiking, and cycling, and a time for climbing and for strength and other. **Zone** is a
  heart-rate zone, Z1 to Z6, or none; climbing and strength are planned without one.
- A day holds up to three plans. On the month view a plan is an **outlined dot** in the
  sport's colour, where a recorded workout is a filled one. **Change** opens a plan to edit
  or delete it.
- Once the day comes, each plan is set against what Coros recorded that day:
  - **Done:** a workout of the same sport group, within 15% of the planned distance or time,
    with most of its heart-rate time in the planned zone.
  - **Changed:** a workout was recorded, but the sport, the size or the zone differs. It says
    which, with both values ("planned Z2, mostly Z3").
  - **Missed:** the day passed with no workout to set against it.
  - Today's plan waits until a workout of that sport arrives or the day ends. A plan without
    a zone, or a workout whose time in zone is not worked out, is judged on sport and size.
    Each workout answers one plan.
- A past plan can be removed but not changed.
- **Plans stay in the dashboard.** They are kept in its own database table and are never sent
  to Coros or to the watch; the app still only reads from Coros.
- This needs the `planned_workouts` table: run [`supabase/schema.sql`](supabase/schema.sql) in
  the Supabase SQL editor once more after updating. Until then the calendar works as before,
  and saving a plan says the table is missing.

The rules are in [`src/plans.js`](src/plans.js), with the limits at the top.

How the numbers are worked out ([`src/metrics.js`](src/metrics.js)):

- An **active day** has at least one activity, of any sport and any length.
- A **day streak** is consecutive active days. Today does not break it until the day is over.
- **Weeks** run Monday to Sunday. A week is **on target** when its active days reach the weekly
  target (5 to start with; change it under **Settings → Weekly target**). The week in progress
  counts once it reaches the target and never counts against you.
- "Longest" means the longest in the stored history, which starts twelve months before the
  first sync.
- "Today" is the date on the device you are looking at, so a late-evening workout lands on the
  right day wherever the server is.
- Distances show in miles or kilometres according to the device's region setting.

**Sports** are sorted into five groups in [`config/sports.js`](config/sports.js) by Coros's
sport codes. Move a code to change its group; anything unlisted goes to "Strength & other".
The five sport colours are in [`public/app.css`](public/app.css) (`--sport-…`, once for light
and once for dark). They were chosen as a set that any two can be told apart with the common
forms of colour blindness and that stands out from the card background, so change them as a
set, not one at a time.

## Training status and alert emails

The first card on Home is one status for today: **green**, **yellow** or **red**, with the
reasons in plain words. **All checks** lists every check behind it, and **How the last 12
months look** replays the same rules over the stored year, week by week, so the numbers can be
compared with how those weeks felt.

The status has a picture behind it. The Home card draws the **load ratio** for the last 8
weeks, and the status screen draws it for the last 12 months, over a shaded yellow zone (above
1.3) and red zone (above 1.5). Touch either chart to read a day.

| Check | Yellow | Red |
|---|---|---|
| Load ratio: Coros's 7-day load divided by its 6-week load | above 1.3 | above 1.5 |
| HRV, 7-day average | below your normal range | |
| Resting heart rate, 7-day average | above your normal range | |
| Sleep | 3 of the last 5 nights under 6 hours | |
| Training time: the last 7 days against the average of the four weeks before | at least double, and at least 5 hours | |
| Rest days | 10 training days in a row | |
| Climbing or bouldering | 3 days in a row | |
| Hard zones: the share of the last 7 days' workout time in heart-rate zone 3 and above | more than 50%, with at least 90 minutes counted | |

- The day is **red** when the load ratio is red, when it is yellow while HRV, resting heart
  rate, sleep or the hard zones are flagged too, or when HRV, resting heart rate and sleep
  are all flagged at once. It is **yellow** when anything else is flagged, and **green**
  otherwise.
- **Hard zones** uses each workout's time in every heart-rate zone (see *Time in zone* under
  Insights). Every workout with a heart rate counts, easy hikes included, because easy time
  is what balances hard time. The status screen shows today's 7-day figure, and its list of
  yellow and red weeks marks each week this rule changed and what the week would have been
  without it. Older weeks fill in as the sync works back through the year.
- Only the load ratio can lead to red on its own, because it is the one figure that weighs how
  hard each session was. Hours alone cannot tell a recovery hike from a long trail run.
- **Recovery sessions are not training.** A session Coros scores at 40 training load an hour
  or less, and 60 or less in all (an easy hike, a walk, most strength work), is left out of
  training time and counts as a rest day. A climb still counts as climbing. A session Coros
  has not scored yet counts as training until it has.
- The normal range is the one on the Recovery tab. A check Coros gave no data for never raises
  the status.
- Training time needs five weeks of history.
- Every number is in [`config/thresholds.js`](config/thresholds.js). The rules are in
  [`src/status.js`](src/status.js).
- This is a guide worked out from your own numbers. It is not medical advice.

### Alert emails

After each sync the dashboard works out the status. If it has got worse (green to yellow,
green to red, or yellow to red), it writes an email with the reasons, at most one a day. The hourly GitHub job collects the email, sends it through Gmail and tells the dashboard
it went. An email that could not be sent waits for the next run; after two days it is dropped.

To turn the emails on, add three repository secrets on GitHub (**Settings → Secrets and
variables → Actions → New repository secret**), next to `CRON_SECRET`:

| Secret | Value |
|---|---|
| `SMTP_USERNAME` | The Gmail address that sends the email |
| `SMTP_PASSWORD` | A Gmail **app password** for that address (Google Account → Security → 2-Step Verification → App passwords), not the account password |
| `EMAIL_TO` | Where alerts go. Several addresses can be separated by commas |

Optional: `SMTP_HOST` and `SMTP_PORT` for a mail service other than Gmail, and `EMAIL_FROM`.

To check it, tap **Send test email** under **Settings → Alert emails**. The email goes out
with the next hourly run, at 17 minutes past the hour. To send it straight away, run the job
by hand: **Actions → Hourly Coros sync → Run workflow**. Settings then shows when the last
email was sent.

If the job fails at the email step, its log names the step that failed and the mail server's
reply code. `sign in` with `535` means Gmail refused the address and password: the password
must be an app password made for that same address, and a school or work Google account only
accepts one if its administrator allows app passwords. Spaces and line breaks pasted in with a
secret are ignored. A dropped connection is retried, on Gmail's other port as well.

The job's log is public, so nothing about an email is printed there: not its text, and not
whether there was one. To keep that true the job does the same work every hour: it signs in
to the mail server and reports back to the dashboard whether or not an email is waiting, and
prints the same line either way. So a wrong password or an unreachable mail server fails the
job on every run until it is fixed, not only when an alert is due. A failure shows the reply
code only, never the server's words. The one case that cannot be hidden is a failure at the
`send` step after a good sign-in (a refused recipient, a quota), which can only happen when
there was something to send. The dashboard hands emails only to a caller with `CRON_SECRET`.

## Recovery

The Recovery tab charts overnight HRV, resting heart rate, sleep and stress day by day, under
Coros's training load for the same days. Choose 4 weeks, 3 months or 12 months; touch any chart
to read that day on all of them. The day stays marked until you touch somewhere else.

- Each chart shows the **daily reading** (dots), the **7-day average** (line) and **your normal
  range** (shaded).
- The **normal range** for a day is the average of the readings from the 60 days before it,
  plus and minus one standard deviation. It needs at least 14 readings, and days without a
  reading are skipped, never counted as zero.
- **This week against your normal** compares the average of the last 7 days with today's
  normal range. Lower HRV, a higher resting heart rate, shorter sleep and higher stress are
  marked as the directions to watch.
- **Training load** is Coros's own 7-day (short-term) and 6-week (long-term) load.
- Resting heart rate is Coros's daily resting reading; sleep is time asleep in the main sleep.

The calculations are in [`src/metrics.js`](src/metrics.js) (`normalRanges`, `movingAverage`,
`buildRecovery`).

## Insights

The Insights tab shows what the stored year says that single workouts and single days do not.
Choose 3, 6 or 12 months for the first six charts. Every chart has a line of text above it
that follows your finger, and a **Show as a table** link with the same numbers.

- **Training time** is one bar per week, Monday to Sunday, split by sport, with a line for the
  average of each four whole weeks. The week in progress is drawn lighter. The figure above
  the chart is the average of the last four whole weeks, set against the four before.
- **Efficiency** is the distance each heartbeat carried you: a workout's distance divided by
  its heartbeats (average heart rate times minutes), for running and for cycling. Each dot is
  one workout of 20 minutes or more; the line is the middle value (median) of the six weeks
  up to that workout, once there are three. The figure above compares the line now with the
  line twelve weeks earlier. Running is worked out from **effort pace** (Coros's pace with
  the hills taken out) wherever Coros sent one, so hilly runs, flat runs and trail runs
  share one line. Heat, wind, footing and effort still move single workouts, so the line is
  the thing to read. Hikes are left out.
- **Pace against heart rate** answers "do my Coros zones fit me?". Coros draws six zones
  from your threshold pace and six from your threshold heart rate. Each run is read lap by
  lap against the thresholds Coros held that day, the same reading its own workout page
  gives, so the two screens say the same thing about a run: it agrees when pace and heart
  rate share a zone for 6 tenths of it or more, leans one way when one reads higher for half
  or more, and otherwise only partly agrees. The chart has two lines on one scale of six
  zones, marking where each run sat on average by effort pace and by heart rate; touching a
  run gives its reading and a link to its page. Switch between road runs and trail runs
  above the chart: they are kept apart because rough ground costs heartbeats that effort
  pace does not count. The text counts your last 10 runs of that kind and says which way
  they lean: mostly agreeing (6 in 10 or more) means the thresholds fit; half or more
  leaning one way is the pattern of a threshold in Coros being out of date. The sync keeps
  each run's reading when it works out its time in zone, which needs one more column: run
  [`supabase/schema.sql`](supabase/schema.sql) in the Supabase SQL editor once more after
  updating. That also marks the runs already worked out to be read again, from laps already
  stored, so it costs no extra requests to Coros and fills in over the next hourly syncs.
  Until a run has been read it is placed by its whole-run averages, and the table shows a
  dash for it.
- **Cadence** is your average steps a minute on each run of 20 minutes or more, with the
  middle of each six weeks drawn through the road runs and compared with twelve weeks
  earlier. Trail runs are marked apart and left out of the line, because rough ground lowers
  cadence. Cadence also rises with pace, so read the line and not single runs; touching a
  run gives its pace as well. Set a **cadence target** in Settings (140 to 220, or none) and
  it is drawn as a dashed line, with how far the line is from it.
- **Time in zone** is the share of each week's workout time your heart rate spent in zone 3
  and above, as a line, with the status's 50% limit dashed across it. The table gives the
  time in every zone for each week. Coros sends no time in zone, so the app works it out:
  each lap counts in the zone of its average heart rate, against the threshold heart rate
  Coros held that day, and a workout without usable laps counts whole in the zone of its
  average heart rate. A hard effort shorter than a lap is smoothed into the lap, so the true
  share is a little higher than shown, and the Coros app's own figures will differ somewhat.
  A week with under 90 minutes counted is not judged. The hourly sync fetches the laps
  itself: up to 5 workouts a run, newest first, back through the stored twelve months, so a
  first year takes two to three days to fill in. This needs three new columns: run
  [`supabase/schema.sql`](supabase/schema.sql) in the Supabase SQL editor once more after
  updating. Until then nothing is fetched and the rest of the app works as before.
- **Recovery** is how far heart rate fell in the first minute after each run and ride, with
  the same six-week middle line as Efficiency. The hourly sync fetches these readings by
  itself: up to 5 per run, newest first, for workouts from the last 90 days.
- **The morning after** sorts every day by its training load: rest (no workout), then light,
  moderate and hard, which split your own training days into thirds. For each group it shows
  the next morning's HRV and resting heart rate against that morning's normal (the average of
  the 60 days before): a dot for the typical morning (median) and a bar for the middle half.
  It appears once Coros has scored 15 training days, and a group is drawn once it has 5
  mornings. Days with a workout Coros has not scored yet, and mornings without a reading, are
  left out.

The calculations are in [`src/insights.js`](src/insights.js) and
[`src/zones.js`](src/zones.js), with every limit named at the top of its section.

## Workout pages

Tap a workout on Home or in the Calendar to open it. The page shows its figures, its laps as
charts and a table, one analysis card (**How it went**), and the most recent similar
workouts.

- **The lap charts are drawn to scale.** Each lap is as wide as it was long, so a short fast
  repeat and a long recovery look like what they were. Touch any chart to read that lap; the
  same lap is marked on all of them. A run adds **effort pace** to the pace chart (pace with
  the hills taken out, as Coros works it out) and a third chart with a chooser: cadence,
  stride length, ground time or power.
- **How it went** reads Coros's separate figures together. It opens with one line, then up
  to five reads. Each appears only when Coros sent its numbers, so a ride or a run recorded
  without some sensor shows fewer.
  - **Hills:** effort pace beside the pace on the watch, and what the route cost or gave
    back. Within 2% the route reads as flat.
  - **Heart-rate drift:** the distance covered per heartbeat in the first half of the
    session (by time) against the second half. +5% means 5% less in the second half. For a
    run it is worked out from effort pace, so a climb in one half does not count as fading.
    Power per heartbeat is given as a cross-check, and the card says when the two disagree.
    It needs at least 4 laps with heart rate on each. Rides and hikes without effort pace
    use real pace; hills, stops and intervals move that number.
  - **Form:** cadence, stride length and ground time, first half against second half. Form
    "slipped" means cadence fell 2% or more, or ground time rose 3% or more, at the same
    effort. It also says whether your changes of pace came from stride length or cadence.
  - **Zones** (runs and trail runs): time in each zone by effort pace beside time in each
    zone by heart rate, and whether the two agreed. They "agree" when they share a zone for
    60% of the run or more; one "reads higher" when it does for half the run or more. Each
    lap is placed whole in a zone, because laps are the finest thing Coros sends, so this
    is coarser than the Coros app's own time-in-zone. **The zones used** underneath lists
    the edges, to check against the app.
  - **Recovery:** how far heart rate fell one and two minutes after you stopped the watch,
    with the curve. Shown for any sport Coros has a reading for.

  The thresholds are starting values, in one place at the top of
  [`src/analysis.js`](src/analysis.js) and [`src/zones.js`](src/zones.js).
- **Zones are worked out the way the Coros app does**, from the threshold heart rate and
  threshold pace Coros sends each day and the percentage bands on the app's Heart Rate Zone
  (lactate threshold) and Pace Zone screens. Those bands are at the top of
  [`src/zones.js`](src/zones.js); if you change the zones in the Coros app, change them
  there too. Pace edges can sit a second or two from the app's through rounding.
- **Recovery readings** cost one more read-only request per workout. The sync fetches them
  for recent workouts, and a workout page fetches its own the first time it is opened. They
  need three new columns: run [`supabase/schema.sql`](supabase/schema.sql) in the Supabase
  SQL editor once more after updating. Until then everything works as before, without the
  recovery read and the Recovery chart.

- **Laps** are fetched from Coros the first time a workout is opened and then kept, so the
  first visit takes a moment longer. This needs the `activity_laps` table: run
  [`supabase/schema.sql`](supabase/schema.sql) in the Supabase SQL editor once more after
  updating (it is safe to run again; it only adds what is missing).
- **Climbing sessions** show one row per problem or route: its grade, time, the rest that
  followed, heart rate and height, with a count of problems at each grade. Coros's style code
  (a number only its app can read) is left out.
- **Strength** and other workouts without distance show every lap column Coros records for
  that kind of workout, under Coros's own headings.
- If the Coros app shows something a workout page does not, the **Download Coros data** button
  at the foot of the page saves what Coros sends for that workout (three read-only requests). The file holds your
  own data: share it by hand and keep it out of the repository (`*.samplepack.json` is ignored
  by git).
- **Similar workouts** are earlier workouts of the same Coros sport within 15% of the distance
  (or of the time, for sports without distance) from the twelve months before, newest five.
  "Usual" is their average. Runs are also compared by effort pace, cadence, stride length
  and power, so a hilly run is judged fairly against flat ones.
- Units follow the device's region: miles, minutes per mile and feet (stride length too) in
  the US and UK; kilometres and metres elsewhere. Extra figures under "more figures from Coros" are shown as
  Coros reports them.

The logic is in [`src/activity.js`](src/activity.js) and [`src/analysis.js`](src/analysis.js); the charts use
[Chart.js](https://www.chartjs.org/) (MIT licence), served from the app's own copy.

**Which version is running?** On Render, the foot of the Settings screen shows the first seven
characters of the deployed commit, to compare with the latest commit on GitHub.

## Looking after it

- **Nothing to do day to day.** The hourly job keeps the data current. It also keeps the free
  Supabase project from being paused for inactivity.
- **GitHub emails you when the hourly job fails.** The job's log says which step failed. It
  never contains training data.
- **GitHub pauses scheduled jobs after 60 days without a commit** to the repository, and
  emails you first. **Actions → Hourly Coros sync → Enable workflow** turns it back on.
- **To change a threshold**, edit [`config/thresholds.js`](config/thresholds.js) and deploy.
  The year view on the status screen then shows the effect on past weeks.
- **To change the password**, change `DASHBOARD_PASSWORD` on Render. Every device is signed
  out.
- **Updates.** `npm audit` and `npm outdated` show whether a dependency needs attention. The
  tests run on every push.

## Troubleshooting

| What you see | What to do |
|---|---|
| The page takes up to a minute to open | Normal on Render's free plan: the service sleeps when idle and wakes on the first visit. |
| Home: **Coros needs reconnecting** | Tap **Reconnect Coros** and sign in. Stored data is kept, and the next sync fills the gap. |
| Home: **The last sync did not finish** | It is tried again every hour. If it keeps failing, **Settings → Sync** shows the reason. "Coros could not be reached" for a day or more usually means Coros is having trouble or has changed something. |
| Home: **No recent sync** | The hourly job is not running. Check **Actions** on GitHub: the workflow may be paused, or `CRON_SECRET` may differ between Render and GitHub. **Sync now** in Settings works in the meantime. |
| Hourly job: "The dashboard rejected the secret" | `CRON_SECRET` must be the same value on Render and in the repository's Actions secrets. |
| Hourly job fails at the email step | See [Alert emails](#alert-emails): the log names the step and the mail server's reply code. |
| Settings: Database has a red or amber dot | The line beside it says what is wrong. If it mentions missing tables, run [`supabase/schema.sql`](supabase/schema.sql) again in Supabase's SQL editor; running it twice is safe. A project paused by Supabase has to be restored from the Supabase dashboard. |
| A workout page says laps cannot be stored | Run [`supabase/schema.sql`](supabase/schema.sql) again. |
| **Settings → Sync** lists something as skipped | Coros sent a week or value in a form the app could not read. The rest still loads. If it stays there, the reader in [`src/coros/parsers.js`](src/coros/parsers.js) needs updating for Coros's new format. |
| A workout in Coros is missing here | Tap **Sync now**. A workout appears once the watch has synced with the Coros app. |
| The status is yellow or red more often than it should be | Open **How the last 12 months look** from the status card, see which check is behind it, and change that number in [`config/thresholds.js`](config/thresholds.js). |
| Coros stopped working after changing `TOKEN_KEY` | The stored sign-in can no longer be read. Connect Coros again. |
| Settings shows an old **Version** | Render has not deployed the latest commit. Use **Manual Deploy** on Render. |

## Running it locally

Needs Node 22.

```bash
npm install
cp .env.example .env    # then fill in the values
npm run dev             # http://localhost:3000
```

Without the Supabase values the app still starts, and Settings says that nothing is being
saved.

## Tests

```bash
npm test
```
