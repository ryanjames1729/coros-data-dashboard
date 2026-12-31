# Later

Ideas that came up during the build and are not in [SCOPE.md](SCOPE.md). None of these is built.

- **A miles / kilometres setting.** Distances currently follow the device's region setting
  (miles in the US and UK, kilometres elsewhere).
- **A weekly target per sport,** for example two climbing days and three runs. The target today
  is active days of any sport.
- **Different weekly targets for different periods.** A change to the target currently applies
  to every past week as well.
- **Heart-rate drift from exact halves.** Drift is worked out from laps, sharing out the lap
  that crosses half-way. Coros can also answer for an exact time window, which would be more
  precise for workouts with few, long laps (at the cost of two more requests per workout).
- **Pace and heart rate through a workout second by second,** not only by lap.
- **More of what Coros sends for a run.** Left out of the run analysis (M10, M11) because
  Ryan did not ask for them: stride ratio, stride height, form power, leg stiffness,
  left/right balance, landing angle and ground reaction force.
- **How each climb was sent.** Coros's activity detail gives each climb's style in words
  (onsight, redpoint, attempt) and its falls. The lap table only has a code number for
  style, which is why that column was dropped in M7.
- **Weather beside the workout.** Coros sends temperature, humidity and wind with each
  workout. Heat raises heart rate at the same pace, so it could explain some drift and some
  slow days.
- **Zone edges set by hand.** M11 works zones out from the thresholds Coros sends and the
  percentage bands the Coros app shows. If Ryan changes the bands in the Coros app, the
  dashboard would need its own setting to follow.
- **Zones second by second.** M11 judges zones lap by lap, because that is what Coros sends.
  Time in zone from the raw workout file would be finer.
- **Power and cadence on rides.** Coros has the columns; they are empty without a sensor.

- **Sending planned workouts to the watch.** Plans made in the calendar stay in the dashboard.
  Coros can take structured workouts, but the dashboard only ever reads from Coros.
- **Suggested training plans.** The calendar records what Ryan plans; it does not propose
  workouts or build a schedule.
- **Repeating plans and templates,** such as "easy run every Tuesday".
- **Notes on a plan,** such as the route or the session ("6 x 800 m"). A plan is a sport, a
  size and a zone only.
- **A link from a plan to the workout that answered it,** and the plan shown on that
  workout's page.
- **Plans in the weekly target and the alert email:** counting planned days toward the
  week's outlook, or a reminder on the morning of a planned workout.
- **Zones by pace or power.** A plan's zone is a heart-rate zone, because that is what M13
  works out for every workout.
- **A warning when the plan itself is too hard,** from the planned zones of the week ahead,
  before any of it is run.
- **Cadence at a like-for-like pace.** Cadence rises with speed, so the trend would be fairer
  compared at the same effort pace.

## A notice when one sport jumps

The first over-reaching rules flagged a sport whose weekly time was well above its own
four-week average. On a year that rotates between running, riding, hiking and climbing it went
off most weeks, so it was removed from the status. A jump in one sport can still matter for
overuse (a week with three long rides after a month of short ones). It could come back as a
plain note on Home, weighted by training load and not counted in the status.

