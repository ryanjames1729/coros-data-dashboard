// Made-up Coros responses in the real shapes.
//
// The layout of every response here follows what Coros actually sent on 2026-12-30. Every
// name, place, id and number is invented: nothing in this file is anyone's real data.
//
// Coros sends most of its text wrapped as a quoted string, so the examples are wrapped the
// same way with asSent().

export const asSent = text => JSON.stringify(text);

export const sportRecords = asSent(`Sport Records — 2030-03-04 to 2030-03-10 (4 records)
========================

1. Cycling — 2030-03-10
   Location: Lakeside Road Bike
   Start Coordinates: 10.000000, 20.000000
   Time Window: startTimestamp=1899367200 | endTimestamp=1899372000
   Duration: 1:20:00 | Distance: 30.50 km
   Average Speed: 22.9 km/h | Avg HR: 131 bpm | Calories: 812 kcal
   LabelId: 900000000000000004 | SportType: 200

2. Outdoor Run — 2030-03-09
   Location: Riverside Run
   Start Coordinates: 10.000000, 20.000000
   Time Window: startTimestamp=1899280800 | endTimestamp=1899283005
   Duration: 36:45 | Distance: 7.02 km
   Average Pace: 5:14 /km | Avg HR: 149 bpm | Calories: 505 kcal
   LabelId: 900000000000000003 | SportType: 100

3. Hike — 2030-03-07
   Location: Ridge Trail Hike
   Start Coordinates: 10.000000, 20.000000
   Time Window: startTimestamp=1899108000 | endTimestamp=1899113400
   Duration: 1:30:00 | Distance: 6.10 km
   Average Speed: 4.1 km/h | Avg HR: 104 bpm | Calories: 520 kcal
   LabelId: 900000000000000002 | SportType: 104

4. Bouldering — 2030-03-05
   Location: Indoor Wall
   Duration: 1:05:10 | Sets: 14
   Avg HR: 118 bpm | Calories: 430 kcal
   LabelId: 900000000000000001 | SportType: 801`);

export const activitySummary = asSent(`🚴 Cycling Activity Details
========================================

Workout Time: 1:20:00
Distance: 30.50 km
Total Time: 1:24:10
Calories: 812 kcal
Average Speed: 22.9 km/h
Moving Average Speed: 23.4 km/h
Max Speed: 48.2 km/h
Average Heart Rate: 131 bpm
Elevation Gain / Loss: 410 m / 405 m
Training Load: 142
Aerobic TE: 3.2
Anaerobic TE: 0.8
Training Focus: Base`);

export const dailyHealth = asSent(`Daily Health Data — Last 3 days | Resting HR (current): 52 bpm | HRV Baseline: 40 ms
Note: sleep entries are dated by their wake-up day.

--- 20300310 ---
Steps: 2,104 | Calories: 1,210 kcal | Exercise: 1h 20min | Floors: 6
Average Stress: 71
Relaxed: No data
Low: No data
Medium: No data
High: No data
Heart Rate: Avg 118 bpm | Min 80 bpm | Max 150 bpm
Test RHR: No data

--- 20300309 ---
Steps: 12,480 | Calories: 980 kcal | Exercise: 37 min | Floors: 21
Average Stress: 35
Relaxed: No data
Low: No data
Medium: No data
High: No data
Heart Rate: Avg 70 bpm | Min 48 bpm | Max 171 bpm
Test RHR: 54 bpm
Sleep Summary:
  Total: 8h 5min | Deep: 1h 40min | Light: 4h | REM: 1h 55min | Awake: 30 min
  Sleep HR: Avg 55 bpm | Min 47 bpm | Max 76 bpm

--- 20300308 ---
Steps: 6,033 | Calories: 310 kcal | Exercise: 0 min | Floors: 9
Average Stress: 28
Relaxed: No data
Low: No data
Medium: No data
High: No data
Heart Rate: Avg 62 bpm | Min 46 bpm | Max 110 bpm
Test RHR: 53 bpm
Sleep Summary:
  Total: 7h 12min | Deep: 1h 10min | Light: 3h 50min | REM: 1h 42min | Awake: 30 min
  Sleep HR: Avg 54 bpm | Min 46 bpm | Max 70 bpm`);

export const sleepOverview = asSent(`Sleep Overview
========================
Note: each record below is dated by its wake-up day.

2030-03-08
Sleep Score: 82
Daily Sleep: 7h 2min (incl. naps)
Main Sleep (asleep): 6h 42min
Main Sleep Period (incl. awake): 7h 12min
Sleep metrics scope: daily
Deep Sleep Ratio: 17%
Light Sleep Ratio: 55%
REM Ratio: 24%
Awake Ratio: 4%
Awake Time: 30 min
Awake Count (>5 min): 2
Main Sleep Window: 2030-03-07 23:05 - 2030-03-08 06:17
Naps Total: 20 min

2030-03-09
Sleep Score: 88
Daily Sleep: 7h 35min (incl. naps)
Main Sleep (asleep): 7h 35min
Main Sleep Period (incl. awake): 8h 5min
Sleep metrics scope: daily
Deep Sleep Ratio: 22%
Light Sleep Ratio: 53%
REM Ratio: 25%
Awake Ratio: 6%
Awake Time: 30 min
Awake Count (>5 min): 1
Main Sleep Window: 2030-03-08 22:30 - 2030-03-09 06:35
Naps Total: 0 min

2030-03-10
Sleep Score: 0
Sleep detail for this day is not available yet.`);

export const sleepHrv = asSent(`Sleep HRV — 2030-03-08 to 2030-03-10
========================
Note: dates are wake-up days (each value comes from the night that ended that morning).

HRV Assessment — Last 3 days
========================

2030-03-09:
  HRV Avg: 64 ms — Normal
  Normal Range: 52 - 80 ms
  Baseline: 66 ms
2030-03-08:
  HRV Avg: 49 ms — Low
  Normal Range: 52 - 80 ms
  Baseline: 66 ms

Sleep HRV Time Series — Last 3 days
========================

2030-03-08:
  timestamp=1899180000, timezone=-20, hrv=44 ms, status=4, confidence=100000
  timestamp=1899180600, timezone=-20, hrv=51 ms, status=4, confidence=98000
2030-03-09:
  timestamp=1899266400, timezone=-20, hrv=61 ms, status=4, confidence=100000
  timestamp=1899267000, timezone=-20, hrv=67 ms, status=4, confidence=100000`);

export const evoLabHistory = asSent(`EvoLab — 2030-03-07 to 2030-03-10
2030-03-10: load 6-week 70, load 7-day 98, ratio 1.40
2030-03-09: VO2max 51, running level 84.5, threshold pace 4:20 /km, threshold HR 168 bpm, load 6-week 69, load 7-day 90, ratio 1.30
2030-03-08: load 6-week 68, load 7-day 75, ratio 1.10
2030-03-07: VO2max 51, running level 84.4, threshold pace 4:21 /km, threshold HR 168 bpm, load 6-week 68, load 7-day 77, ratio 1.13`);

export const recoveryHistory = asSent(`Recovery — 2030-03-07 to 2030-03-10
2030-03-10: 62 %
2030-03-09: 91 %
2030-03-08: 100 %
2030-03-07: 84 %`);

// The answers Coros gives when no dates are asked for: a different shape, not a history.
export const evoLabNow = asSent(`Fitness Assessment Overview
========================

VO2max: 51
Running Level: 84
Threshold Pace: 4:20 /km`);

export const recoveryNow = asSent(`Recovery Status
========================

Recovery: 62%
Level: Normal
Estimated Full Recovery: 31h`);
