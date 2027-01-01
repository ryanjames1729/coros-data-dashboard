// Zones the Coros way, and whether pace and heart rate agree. Every figure here is made up
// for the test.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  ZONES, HR_BANDS, PACE_BANDS, TRAIL_RUN, ZONE_MIN_RUNS,
  hrZoneStarts, hrZone, paceZoneStarts, paceZone, thresholdsOn, zoneRead, zoneReadSummary, zoneFit, zonePosition,
  thresholdHrOn, hrZoneSeconds, zoneSummary, hardSharePct, HARD_ZONE,
} from '../src/zones.js';

const THRESHOLDS = { hr: 170, speedMps: 4, day: '2030-06-01' };   // 4 m/s is 4:10 per kilometre

test('heart-rate zones start on whole beats, each a beat above the band before', () => {
  // 170 × 0.80 = 136; 170 × 0.90 = 153, so zone 3 starts at 154; 161.5 → 162 → 163; 173.4 → 173 → 174; 180.2 → 180 → 181
  assert.deepEqual(hrZoneStarts(170), [136, 154, 163, 174, 181]);
  assert.equal(ZONES.length, 6);
  assert.equal(HR_BANDS.length, 5);
  assert.deepEqual([120, 135, 136, 153, 154, 162, 163, 173, 174, 180, 181, 200].map(hr => hrZone(hr, 170)),
    [1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6]);
  assert.equal(hrZone(null, 170), null);
  assert.equal(hrZone(150, null), null);
});

test('pace zones are bands of threshold speed', () => {
  assert.deepEqual(paceZoneStarts(4).map(speed => Math.round(speed * 100) / 100), [2.92, 3.44, 3.72, 4.08, 4.52]);
  assert.equal(PACE_BANDS.length, 5);
  // as shares of threshold speed: 0.70, 0.73, 0.85, 0.86, 0.95, 1.00, 1.05, 1.20
  assert.deepEqual([2.8, 2.92, 3.4, 3.44, 3.8, 4, 4.2, 4.8].map(speed => paceZone(speed, 4)), [1, 2, 2, 3, 4, 4, 5, 6]);
  assert.equal(paceZone(0, 4), null);
  assert.equal(paceZone(3, undefined), null);
});

test('the thresholds for a day are the latest sent by then, or failing that the first after', () => {
  const daily = [
    { day: '2030-05-01', threshold_hr: 168, threshold_pace_s: 260 },
    { day: '2030-05-02', threshold_hr: null, threshold_pace_s: null },
    { day: '2030-06-01', threshold_hr: 170, threshold_pace_s: 250 },
    { day: '2030-06-10', threshold_hr: 172, threshold_pace_s: null },
  ];
  assert.deepEqual(thresholdsOn(daily, '2030-05-20'), { hr: 168, speedMps: 1000 / 260, day: '2030-05-01' });
  assert.deepEqual(thresholdsOn(daily, '2030-06-15'), { hr: 172, speedMps: 4, day: '2030-06-10' }, 'each threshold is its own latest');
  assert.deepEqual(thresholdsOn(daily, '2030-04-01'), { hr: 168, speedMps: 1000 / 260, day: '2030-05-01' }, 'before any: the first sent');
  assert.equal(thresholdsOn([{ day: '2030-05-01', threshold_hr: 168, threshold_pace_s: null }], '2030-05-20'), null);
  assert.equal(thresholdsOn([], '2030-05-20'), null);
});

// A lap of so many seconds at a share of threshold speed and a heart rate.
const lap = (timeS, paceShare, avgHr) => ({ timeS, effortSpeedMps: paceShare === null ? null : 4 * paceShare, avgHr });

test('a run whose laps sit in the same zone by pace and by heart rate agrees', () => {
  // pace share 0.80 is zone 2; 140 bpm is zone 2. pace share 0.90 is zone 3; 158 bpm is zone 3.
  const read = zoneRead([lap(600, 0.8, 140), lap(600, 0.8, 142), lap(600, 0.9, 158), lap(200, 0.9, 150)], THRESHOLDS);
  assert.equal(read.verdict, 'agree');
  assert.equal(read.sameShare, 0.9);
  assert.equal(read.paceHigherShare, 0.1);
  assert.equal(read.hrHigherShare, 0);
  assert.deepEqual(read.zones.map(zone => [zone.n, zone.paceS, zone.hrS]),
    [[1, 0, 0], [2, 1200, 1400], [3, 800, 600], [4, 0, 0], [5, 0, 0], [6, 0, 0]]);
  assert.deepEqual(read.hrStarts, [136, 154, 163, 174, 181]);
  assert.equal(read.paceStarts.length, 5);
  assert.deepEqual(read.thresholds, THRESHOLDS);
});

test('pace a zone above heart rate for most of a run is said so, and the other way round', () => {
  // zone 3 pace with a zone 1 and zone 2 heart rate: the case the dashboard was asked to catch
  const paceHigh = zoneRead([lap(900, 0.9, 130), lap(900, 0.9, 145), lap(300, 0.9, 156)], THRESHOLDS);
  assert.equal(paceHigh.verdict, 'pace_higher');
  assert.equal(paceHigh.paceHigherShare, 0.857);
  assert.deepEqual(paceHigh.zones.filter(zone => zone.paceS || zone.hrS).map(zone => [zone.n, zone.paceS, zone.hrS]),
    [[1, 0, 900], [2, 0, 900], [3, 2100, 300]]);

  const hrHigh = zoneRead([lap(900, 0.8, 160), lap(900, 0.8, 165), lap(600, 0.8, 140)], THRESHOLDS);
  assert.equal(hrHigh.verdict, 'hr_higher');
  assert.equal(hrHigh.hrHigherShare, 0.75);

  const mixed = zoneRead([lap(500, 0.8, 140), lap(250, 0.9, 140), lap(250, 0.8, 160)], THRESHOLDS);
  assert.equal(mixed.verdict, 'mixed');
  assert.deepEqual([mixed.sameShare, mixed.paceHigherShare, mixed.hrHigherShare], [0.5, 0.25, 0.25]);
});

test('zones are not read without thresholds or when too few laps carry both figures', () => {
  assert.equal(zoneRead([lap(600, 0.8, 140)], null), null);
  assert.equal(zoneRead([], THRESHOLDS), null);
  assert.equal(zoneRead([lap(600, null, 140), lap(600, 0.8, null)], THRESHOLDS), null);
  // 700 of 1000 seconds usable: under the 80% needed
  assert.equal(zoneRead([lap(700, 0.8, 140), lap(300, null, 140)], THRESHOLDS), null);
  // 900 of 1000: read from the laps that have both
  assert.equal(zoneRead([lap(900, 0.8, 140), lap(100, null, 140)], THRESHOLDS).sameShare, 1);
});

let nextId = 1;
const run = (day, paceShare, avgHr, more = {}) => ({
  label_id: String(nextId++), sport_type: 100, local_date: day, avg_hr: avgHr, effort_speed_mps: paceShare === null ? null : 4 * paceShare, ...more,
});
const DAILY = [{ day: '2030-01-01', threshold_hr: 170, threshold_pace_s: 250 }];
const PERIOD = { today: '2030-06-30', from: '2030-01-01' };

test('each run is one point on the zone grid, road and trail apart', () => {
  const fit = zoneFit([
    run('2030-06-01', 0.8, 140),                              // zone 2 and zone 2
    run('2030-06-02', 0.9, 140),                              // pace zone 3, heart-rate zone 2
    run('2030-06-03', 0.8, 165, { sport_type: TRAIL_RUN }),   // a trail run, heart rate two zones up
    run('2030-06-04', 0.8, 140, { sport_type: 104 }),         // a hike: not judged by pace zone
    run('2030-06-05', null, 140),                             // no effort pace
    run('2030-06-06', 0.8, null),                             // no heart rate
    run('2029-12-31', 0.8, 140),                              // before the period
    run('2030-07-01', 0.8, 140),                              // after it
  ], DAILY, PERIOD);
  assert.deepEqual(fit.points.map(point => [point.day, point.kind, point.paceZone, point.hrZone, point.verdict, point.byLaps]), [
    ['2030-06-01', 'road', 2, 2, 'agree', false],
    ['2030-06-02', 'road', 3, 2, 'pace_higher', false],
    ['2030-06-03', 'trail', 2, 4, 'hr_higher', false],
  ]);
  assert.ok(fit.points.every(point => point.sameShare === null), 'whole-run averages carry no share of the run');
  assert.deepEqual(fit.bands, { pace: [73, 86, 93, 102, 113], hr: [80, 90, 95, 102, 106] });
  assert.deepEqual(fit.recent.road, { count: 2, same: 1, paceHigher: 1, hrHigher: 0, mixed: 0, verdict: null }, 'two runs are too few to lean');
  assert.equal(fit.recent.trail.count, 1);
  assert.equal(ZONE_MIN_RUNS, 3);
  assert.deepEqual(zoneFit([run('2030-06-01', 0.8, 140)], [], PERIOD).points, [], 'no thresholds, no points');
});

test('a run is placed on the zone scale inside the zone it was given', () => {
  const pace = [73, 86, 93, 102, 113];
  const hr = [80, 90, 95, 102, 106];
  assert.equal(zonePosition(2, 79.5, pace), 2.5, 'half-way through zone 2');
  assert.equal(zonePosition(3, 93, hr), 3.6);
  // The open-ended zones are as wide as their neighbours, and a value beyond is held inside.
  assert.equal(zonePosition(1, 66.5, pace), 1.5);
  assert.equal(zonePosition(1, 40, pace), 1.05);
  assert.equal(zonePosition(6, 150, hr), 6.95);
  // 153 of 170 bpm is 90%, which a percentage alone would call zone 3; the zone it was given wins.
  assert.equal(zonePosition(2, 90, hr), 2.95);
  const [point] = zoneFit([run('2030-06-01', 0.8, 153)], DAILY, PERIOD).points;
  assert.deepEqual([point.paceZone, point.hrZone, point.paceAt, point.hrAt], [2, 2, 2.54, 2.95]);
});

test('the last ten runs of a kind say which way they lean', () => {
  const days = Array.from({ length: 14 }, (unused, index) => `2030-06-${String(index + 1).padStart(2, '0')}`);
  // four old runs that agree, then ten of which seven read higher by pace
  const rows = days.map((day, index) => (index < 4 || index >= 11 ? run(day, 0.8, 140) : run(day, 0.9, 140)));
  const { recent } = zoneFit(rows, DAILY, PERIOD);
  assert.deepEqual(recent.road, { count: 10, same: 3, paceHigher: 7, hrHigher: 0, mixed: 0, verdict: 'pace_higher' });
  assert.equal(recent.trail, null);

  const agreeing = zoneFit(days.map(day => run(day, 0.8, 140)), DAILY, PERIOD).recent.road;
  assert.equal(agreeing.verdict, 'agree');
  const hot = zoneFit(days.slice(0, 4).map(day => run(day, 0.8, 160, { sport_type: TRAIL_RUN })), DAILY, PERIOD).recent.trail;
  assert.deepEqual(hot, { count: 4, same: 0, paceHigher: 0, hrHigher: 4, mixed: 0, verdict: 'hr_higher' });
  const split = zoneFit([run(days[0], 0.8, 140), run(days[1], 0.9, 140), run(days[2], 0.8, 160), run(days[3], 0.8, 140)], DAILY, PERIOD).recent.road;
  assert.equal(split.verdict, 'mixed');
});

// ── Time in each heart-rate zone ────────────────────────────────────────────

// With a threshold of 170 the zones start at 136, 154, 163, 174 and 181 beats a minute.
test('a run read lap by lap says where it sat by pace and by heart rate', () => {
  // 1,800 s at 80% of threshold pace and 140 bpm (zone 2 both ways), 600 s at 90% and 158 bpm (zone 3 both ways)
  const read = zoneRead([lap(1800, 0.8, 140), lap(600, 0.9, 158)], THRESHOLDS);
  assert.equal(read.paceZone, 2);
  assert.equal(read.hrZone, 2);
  // the place on the scale is each lap's place weighted by its time, so it sits between the two laps
  const pace = [zonePosition(2, 80, [73, 86, 93, 102, 113]), zonePosition(3, 90, [73, 86, 93, 102, 113])];
  assert.equal(read.paceAt, Math.round(((pace[0] * 1800 + pace[1] * 600) / 2400) * 100) / 100);
  assert.ok(read.hrAt > 2 && read.hrAt < 4);

  const summary = zoneReadSummary(read);
  assert.deepEqual(Object.keys(summary), ['verdict', 'sameShare', 'paceHigherShare', 'hrHigherShare', 'paceZone', 'hrZone', 'paceAt', 'hrAt']);
  assert.equal(summary.verdict, read.verdict);
  assert.equal(JSON.stringify(summary).includes('thresholds'), false, 'thresholds are not stored a second time');
  assert.equal(zoneReadSummary(null), null);
});

test('a run whose laps were read is placed by that reading, so Insights and its workout page say the same', () => {
  // By whole-run averages this run agrees (zone 2 and zone 2). Lap by lap, pace read a zone
  // above heart rate for most of it, which is what its workout page says.
  const laps = [lap(1500, 0.9, 140), lap(900, 0.62, 141)];
  const read = zoneRead(laps, THRESHOLDS);
  assert.equal(read.verdict, 'pace_higher');
  const averaged = zoneFit([run('2030-06-01', 0.8, 140)], DAILY, PERIOD).points[0];
  assert.equal(averaged.verdict, 'agree');

  const stored = run('2030-06-01', 0.8, 140, { zone_read: zoneReadSummary(read) });
  const fit = zoneFit([stored], DAILY, PERIOD);
  assert.equal(fit.points.length, 1);
  const point = fit.points[0];
  assert.equal(point.byLaps, true);
  assert.equal(point.verdict, read.verdict);
  assert.equal(point.sameShare, read.sameShare);
  assert.equal(point.paceHigherShare, read.paceHigherShare);
  assert.equal(point.paceAt, read.paceAt);
  assert.equal(point.hrAt, read.hrAt);
  assert.equal(fit.recent.road.paceHigher, 1);

  // A stored reading needs no thresholds and no effort pace on the row: the sync already used them.
  const bare = zoneFit([{ ...stored, effort_speed_mps: null, avg_hr: null }], [], PERIOD).points;
  assert.equal(bare.length, 1);
  assert.equal(bare[0].verdict, 'pace_higher');
  assert.equal(bare[0].effortSpeedMps, null);

  // Anything else in the column is ignored and the run falls back to its averages.
  for (const junk of [{}, { verdict: 'fast' }, 'agree', 7, []]) {
    const fallback = zoneFit([run('2030-06-01', 0.8, 140, { zone_read: junk })], DAILY, PERIOD).points[0];
    assert.equal(fallback.byLaps, false);
    assert.equal(fallback.verdict, 'agree');
  }
});

test('runs that only partly agree are counted as such in the last ten', () => {
  const mixed = zoneReadSummary(zoneRead([lap(500, 0.8, 140), lap(250, 0.9, 140), lap(250, 0.8, 160)], THRESHOLDS));
  assert.equal(mixed.verdict, 'mixed');
  const days = ['2030-06-01', '2030-06-02', '2030-06-03', '2030-06-04'];
  const rows = days.map((day, index) => run(day, 0.8, 140, index < 3 ? { zone_read: mixed } : {}));
  assert.deepEqual(zoneFit(rows, DAILY, PERIOD).recent.road, { count: 4, same: 1, paceHigher: 0, hrHigher: 0, mixed: 3, verdict: 'mixed' });
});

const zoneLap = (timeS, avgHr) => ({ timeS, avgHr });

test('each lap\'s time goes to the zone of its average heart rate', () => {
  const laps = [zoneLap(600, 130), zoneLap(600.4, 140), zoneLap(599.6, 150), zoneLap(300, 160), zoneLap(300, 170), zoneLap(120, 176), zoneLap(60, 185)];
  assert.deepEqual(hrZoneSeconds({ laps, durationS: 2580, avgHr: 150 }, 170), [600, 1200, 300, 300, 120, 60]);
  assert.deepEqual(zoneSummary([600, 1200, 300, 300, 120, 60]), { totalS: 2580, hardS: 780, hardShare: 0.302, busiest: 2 });
  assert.equal(HARD_ZONE, 3);
});

test('a workout whose laps do not cover it counts whole in the zone of its average heart rate', () => {
  // One long lap is the workout itself: the same answer either way.
  assert.deepEqual(hrZoneSeconds({ laps: [zoneLap(3600, 158)], durationS: 3600, avgHr: 158 }, 170), [0, 0, 3600, 0, 0, 0]);
  // No laps at all.
  assert.deepEqual(hrZoneSeconds({ laps: [], durationS: 3600, avgHr: 140 }, 170), [0, 3600, 0, 0, 0, 0]);
  // Laps for the climbs only: twenty minutes of a ninety-minute session.
  assert.deepEqual(hrZoneSeconds({ laps: [zoneLap(600, 165), zoneLap(600, 166)], durationS: 5400, avgHr: 120 }, 170), [5400, 0, 0, 0, 0, 0]);
  // Laps covering four fifths are enough to use.
  assert.deepEqual(hrZoneSeconds({ laps: [zoneLap(2880, 165)], durationS: 3600, avgHr: 120 }, 170), [0, 0, 0, 2880, 0, 0]);
  // Laps without a heart rate are left out; the rest must still cover the workout.
  assert.deepEqual(hrZoneSeconds({ laps: [zoneLap(1800, null), zoneLap(1800, 165)], durationS: 3600, avgHr: 150 }, 170), [0, 3600, 0, 0, 0, 0]);
});

test('a workout without heart rate, or a day without a threshold, has no time in zone', () => {
  assert.equal(hrZoneSeconds({ laps: [zoneLap(600, null)], durationS: 600, avgHr: null }, 170), null);
  assert.equal(hrZoneSeconds({ laps: [], durationS: 600, avgHr: null }, 170), null);
  assert.equal(hrZoneSeconds({ laps: [zoneLap(600, 150)], durationS: 600, avgHr: 150 }, null), null);
  // Laps with heart rate but no total time for the workout: the laps are all there is.
  assert.deepEqual(hrZoneSeconds({ laps: [zoneLap(600, 150)], durationS: null, avgHr: null }, 170), [0, 600, 0, 0, 0, 0]);
  assert.equal(zoneSummary(null), null);
  assert.equal(zoneSummary([0, 0, 0, 0, 0, 0]), null);
});

test('a threshold that changes mid-year moves the zones from that day on', () => {
  const daily = [
    { day: '2030-03-01', threshold_hr: 160 },
    { day: '2030-03-02', threshold_hr: null },
    { day: '2030-06-01', threshold_hr: 176 },
  ];
  assert.equal(thresholdHrOn(daily, '2030-05-31'), 160);
  assert.equal(thresholdHrOn(daily, '2030-06-01'), 176);
  assert.equal(thresholdHrOn(daily, '2030-01-01'), 160, 'before the first, the first known');
  assert.equal(thresholdHrOn([{ day: '2030-03-02', threshold_hr: null }], '2030-06-01'), null);
  // 150 beats a minute is zone 3 against a threshold of 160 (zone 3 starts at 145), zone 2 against 176 (159).
  const workout = { laps: [zoneLap(1800, 150)], durationS: 1800, avgHr: 150 };
  assert.deepEqual(hrZoneSeconds(workout, thresholdHrOn(daily, '2030-05-31')), [0, 0, 1800, 0, 0, 0]);
  assert.deepEqual(hrZoneSeconds(workout, thresholdHrOn(daily, '2030-06-01')), [0, 1800, 0, 0, 0, 0]);
});

test('the hard-zone share is rounded down, but never onto the line when it is over it', () => {
  assert.deepEqual(hardSharePct(50, 100, 50), { pct: 50, over: false });
  assert.deepEqual(hardSharePct(501, 1000, 50), { pct: 51, over: true });
  assert.deepEqual(hardSharePct(599, 1000, 50), { pct: 59, over: true });
  assert.deepEqual(hardSharePct(499, 1000, 50), { pct: 49, over: false });
});
