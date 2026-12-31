# Later

Ideas that came up during the build and are not in [SCOPE.md](SCOPE.md). None of these is built.

- **A miles / kilometres setting.** Distances currently follow the device's region setting
  (miles in the US and UK, kilometres elsewhere).
- **A weekly target per sport,** for example two climbing days and three runs. The target today
  is active days of any sport.
- **Different weekly targets for different periods.** A change to the target currently applies
  to every past week as well.
- **More on the workout page from Coros's activity detail:** weather and recovery heart rate
  after the session.
- **Heart-rate drift from exact halves.** Drift is worked out from laps, sharing out the lap
  that crosses half-way. Coros can also answer for an exact time window, which would be more
  precise for workouts with few, long laps (at the cost of two more requests per workout).
- **Pace and heart rate through a workout second by second,** not only by lap.
- **A fuller run and ride analysis on the workout page** (asked for by Ryan on 2026-12-30,
  after M5). Coros shows these as separate figures that are hard to read together; the aim is
  to fold them into one analysis, the way heart-rate drift does:
  - heart-rate recovery after the session;
  - stride length, cadence, power and ground contact time;
  - effort pace, so sessions at different elevations can be compared;
  - a check on whether pace zones and heart-rate zones agree, for example a run that Coros
    calls zone 3 by pace while the heart rate sat mostly in zones 1 and 2.

  This extends must-have 3 in SCOPE.md, so it needs Ryan's go-ahead as its own milestone.
  Before it can be planned: a real run's answers from Coros (the download link on a workout
  page) to see which of these Coros sends, and in what form.

## A notice when one sport jumps

The first over-reaching rules flagged a sport whose weekly time was well above its own
four-week average. On a year that rotates between running, riding, hiking and climbing it went
off most weeks, so it was removed from the status. A jump in one sport can still matter for
overuse (a week with three long rides after a month of short ones). It could come back as a
plain note on Home, weighted by training load and not counted in the status.

