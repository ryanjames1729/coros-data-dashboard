// Training zones, worked out the way the Coros app shows them, and whether a run's pace zone
// and heart-rate zone agree.
//
// Coros sends no zones with a workout. It does send the threshold heart rate and threshold
// pace day by day (stored by the sync), and its app draws six zones from each as bands of
// that threshold. The bands below are the ones on the app's Heart Rate Zone (lactate
// threshold) and Pace Zone screens. If they are edited in the Coros app, this file has to
// follow by hand.

import { sportGroup } from '../config/sports.js';

export const ZONES = [
  { n: 1, name: 'Recovery' },
  { n: 2, name: 'Aerobic Endurance' },
  { n: 3, name: 'Aerobic Power' },
  { n: 4, name: 'Threshold' },
  { n: 5, name: 'Anaerobic Endurance' },
  { n: 6, name: 'Anaerobic Power' },
];

// Where zones 2 to 6 begin, as a share of the threshold. Heart rate: of threshold heart rate.
// Pace: of threshold speed, so 0.86 is a pace 14% slower than threshold.
export const HR_BANDS = [0.80, 0.90, 0.95, 1.02, 1.06];
export const PACE_BANDS = [0.73, 0.86, 0.93, 1.02, 1.13];

export const TRAIL_RUN = 102;            // Coros's sport code; hikes are not judged by pace zone
export const ZONE_AGREE_SHARE = 0.6;     // same zone for this share of the time: they agree
export const ZONE_LEAN_SHARE = 0.5;      // one reads higher for this share: it leans that way
export const ZONE_MIN_COVER = 0.8;       // laps with both figures must cover this much of the time
export const ZONE_RECENT_RUNS = 10;      // "lately" on Insights is this many runs of a kind
export const ZONE_MIN_RUNS = 3;          // fewer runs of a kind than this say nothing about a lean

const PACE_PCT = PACE_BANDS.map(band => Math.round(band * 100));
const HR_PCT = HR_BANDS.map(band => Math.round(band * 100));

const has = value => typeof value === 'number' && Number.isFinite(value) && value > 0;
const round = (value, places = 1) => Math.round(value * 10 ** places) / 10 ** places;

// The first heart rate of zones 2 to 6, in beats per minute. Coros shows whole beats: zone 2
// starts at 80% of threshold, and each later zone one beat above the band before it.
export function hrZoneStarts(thresholdHr) {
  return HR_BANDS.map((band, index) => Math.round(thresholdHr * band) + (index === 0 ? 0 : 1));
}

export function hrZone(hr, thresholdHr) {
  if (!has(hr) || !has(thresholdHr)) return null;
  return 1 + hrZoneStarts(thresholdHr).filter(start => hr >= start).length;
}

// The slowest speed of zones 2 to 6, in metres per second.
export const paceZoneStarts = thresholdSpeedMps => PACE_BANDS.map(band => thresholdSpeedMps * band);

export function paceZone(speedMps, thresholdSpeedMps) {
  if (!has(speedMps) || !has(thresholdSpeedMps)) return null;
  return 1 + PACE_BANDS.filter(band => speedMps / thresholdSpeedMps >= band).length;
}

// The thresholds in force on a day: the latest Coros sent on or before it, or failing that
// the first it sent afterwards. Coros gives threshold pace in seconds per kilometre.
//   -> { hr, speedMps, day } or null when either threshold has never been sent
// How far back a run's zones look for Coros's thresholds. The workout page and the sync's
// stored reading both use it, so the two read a run against the same thresholds.
export const THRESHOLD_LOOKBACK_DAYS = 120;
const thresholdRow = (dailyRows, day, column) => {
  const known = dailyRows.filter(row => has(Number(row[column]))).sort((a, b) => (a.day < b.day ? -1 : 1));
  const before = known.filter(row => row.day <= day);
  return before.length ? before[before.length - 1] : (known[0] || null);
};

// The threshold heart rate alone, for sports that have no pace. -> beats per minute, or null
export function thresholdHrOn(dailyRows, day) {
  const row = thresholdRow(dailyRows, day, 'threshold_hr');
  return row ? Number(row.threshold_hr) : null;
}

export function thresholdsOn(dailyRows, day) {
  const hr = thresholdRow(dailyRows, day, 'threshold_hr');
  const pace = thresholdRow(dailyRows, day, 'threshold_pace_s');
  if (!hr || !pace) return null;
  return { hr: Number(hr.threshold_hr), speedMps: 1000 / Number(pace.threshold_pace_s), day: hr.day > pace.day ? hr.day : pace.day };
}

// ── Time in each heart-rate zone, for any workout ───────────────────────────

export const HARD_ZONE = 3;   // zone 3 and above is "hard" for the intensity rule

// Seconds in each of the six heart-rate zones. Each lap's time goes to the zone of its
// average heart rate. When the laps with a heart rate cover too little of the workout (a
// climbing session's laps leave out the rests; some workouts come as one lap or none), the
// whole workout goes to the zone of its average heart rate instead.
//   -> [seconds × 6], or null when there is no heart rate or no threshold to judge it by
export function hrZoneSeconds({ laps = [], durationS = null, avgHr = null }, thresholdHr) {
  if (!has(thresholdHr)) return null;
  const usable = laps.filter(lap => has(lap.timeS) && has(lap.avgHr));
  const covered = usable.reduce((sum, lap) => sum + lap.timeS, 0);
  const zones = new Array(ZONES.length).fill(0);
  const byLaps = usable.length > 0 && (!has(durationS) || covered >= durationS * ZONE_MIN_COVER);
  if (byLaps) for (const lap of usable) zones[hrZone(lap.avgHr, thresholdHr) - 1] += lap.timeS;
  else if (has(avgHr) && has(durationS)) zones[hrZone(avgHr, thresholdHr) - 1] = durationS;
  else if (usable.length > 0) for (const lap of usable) zones[hrZone(lap.avgHr, thresholdHr) - 1] += lap.timeS;
  else return null;
  return zones.map(seconds => Math.round(seconds));
}

// What a stored zone list says in a few figures.
//   -> { totalS, hardS, hardShare, busiest } or null for a workout with nothing counted
// The share of time in the hard zones as a whole percentage for showing. Rounded down, but
// never to the limit itself when the true share is over it, so the figure and the verdict agree.
//   -> { pct, over }
export function hardSharePct(hardS, totalS, limitPct) {
  const exact = (hardS / totalS) * 100;
  const over = exact > limitPct;
  return { pct: over ? Math.max(Math.floor(exact), limitPct + 1) : Math.floor(exact), over };
}

export function zoneSummary(zoneSeconds) {
  if (!Array.isArray(zoneSeconds) || zoneSeconds.length !== ZONES.length) return null;
  const totalS = zoneSeconds.reduce((sum, seconds) => sum + (has(seconds) ? seconds : 0), 0);
  if (totalS <= 0) return null;
  const hardS = zoneSeconds.slice(HARD_ZONE - 1).reduce((sum, seconds) => sum + (has(seconds) ? seconds : 0), 0);
  return { totalS, hardS, hardShare: round(hardS / totalS, 3), busiest: 1 + zoneSeconds.indexOf(Math.max(...zoneSeconds)) };
}

// ── One run, lap by lap ─────────────────────────────────────────────────────

// Each lap is placed whole in a pace zone by its effort pace and in a heart-rate zone by its
// average heart rate. Coros sends nothing finer than laps.
//   -> { zones: [{ n, name, paceS, hrS }]   seconds in each zone by pace and by heart rate
//        sameShare, paceHigherShare, hrHigherShare    shares of the time
//        verdict: 'agree' | 'pace_higher' | 'hr_higher' | 'mixed'
//        paceZone, hrZone     the zone holding the most time by each
//        paceAt, hrAt         where the run sat on the zone scale by each, averaged over its
//                             laps by time (see zonePosition)
//        thresholds: { hr, speedMps, day }, hrStarts: [bpm ×5], paceStarts: [m/s ×5] }
//      or null without thresholds, or when too few laps carry both figures
export function zoneRead(laps, thresholds) {
  if (!thresholds) return null;
  const total = laps.reduce((sum, lap) => sum + (has(lap.timeS) ? lap.timeS : 0), 0);
  const usable = laps.filter(lap => has(lap.timeS) && has(lap.effortSpeedMps) && has(lap.avgHr));
  const covered = usable.reduce((sum, lap) => sum + lap.timeS, 0);
  if (usable.length === 0 || covered < total * ZONE_MIN_COVER) return null;

  const zones = ZONES.map(zone => ({ ...zone, paceS: 0, hrS: 0 }));
  const seconds = { same: 0, paceHigher: 0, hrHigher: 0 };
  const at = { pace: 0, hr: 0 };
  for (const lap of usable) {
    const byPace = paceZone(lap.effortSpeedMps, thresholds.speedMps);
    const byHr = hrZone(lap.avgHr, thresholds.hr);
    zones[byPace - 1].paceS += lap.timeS;
    zones[byHr - 1].hrS += lap.timeS;
    seconds[byPace === byHr ? 'same' : (byPace > byHr ? 'paceHigher' : 'hrHigher')] += lap.timeS;
    at.pace += zonePosition(byPace, (lap.effortSpeedMps / thresholds.speedMps) * 100, PACE_PCT) * lap.timeS;
    at.hr += zonePosition(byHr, (lap.avgHr / thresholds.hr) * 100, HR_PCT) * lap.timeS;
  }
  const busiest = key => 1 + zones.reduce((best, zone, index) => (zone[key] > zones[best][key] ? index : best), 0);
  const share = value => round(value / covered, 3);
  const shares = { sameShare: share(seconds.same), paceHigherShare: share(seconds.paceHigher), hrHigherShare: share(seconds.hrHigher) };
  let verdict = 'mixed';
  if (shares.sameShare >= ZONE_AGREE_SHARE) verdict = 'agree';
  else if (shares.paceHigherShare >= ZONE_LEAN_SHARE) verdict = 'pace_higher';
  else if (shares.hrHigherShare >= ZONE_LEAN_SHARE) verdict = 'hr_higher';
  return {
    zones: zones.map(zone => ({ ...zone, paceS: Math.round(zone.paceS), hrS: Math.round(zone.hrS) })),
    ...shares, verdict, thresholds,
    paceZone: busiest('paceS'), hrZone: busiest('hrS'),
    paceAt: round(at.pace / covered, 2), hrAt: round(at.hr / covered, 2),
    hrStarts: hrZoneStarts(thresholds.hr),
    paceStarts: paceZoneStarts(thresholds.speedMps),
  };
}

// What the sync keeps of a run's lap-by-lap reading, for the run-by-run chart on Insights:
// the verdict and the figures that chart draws, nothing that can be worked out again later.
export function zoneReadSummary(read) {
  if (!read) return null;
  const { verdict, sameShare, paceHigherShare, hrHigherShare, paceZone: byPace, hrZone: byHr, paceAt, hrAt } = read;
  return { verdict, sameShare, paceHigherShare, hrHigherShare, paceZone: byPace, hrZone: byHr, paceAt, hrAt };
}
const VERDICTS = ['agree', 'pace_higher', 'hr_higher', 'mixed'];
const isStoredRead = value => Boolean(value) && typeof value === 'object' && VERDICTS.includes(value.verdict)
  && [value.paceAt, value.hrAt, value.paceZone, value.hrZone].every(has);

// ── Across runs ─────────────────────────────────────────────────────────────

// Where a value sits on a scale of equal zones, for drawing: the zone number plus how far
// through that zone the percentage is, so 2.5 is the middle of zone 2. The zone is given,
// not worked out again from the percentage, because heart-rate zones start on whole beats
// and a percentage alone can miss by one at an edge. The two open-ended zones are given the
// width of their neighbour, and a value beyond that is held just inside.
export function zonePosition(zone, pct, bands) {
  const edges = [bands[0] - (bands[1] - bands[0]), ...bands, bands[4] + (bands[4] - bands[3])];
  const through = (pct - edges[zone - 1]) / (edges[zone] - edges[zone - 1]);
  return round(zone + Math.max(0.05, Math.min(0.95, through)), 2);
}

// One point per run, saying whether its pace zones and heart-rate zones agreed. Where the sync
// has read the run lap by lap (zone_read, see zoneReadSummary) the point is that reading, the
// same one the run's own page shows. A run not read yet is placed by its whole-run effort pace
// and average heart rate instead, and says so (byLaps: false).
// Road and trail are kept apart: rough footing costs heart rate that effort pace cannot see.
//   rows: activities with zone_read, or with effort_speed_mps set (see buildInsights)
//   -> { points: [{ id, day, kind: 'road' | 'trail', byLaps, verdict, paceZone, hrZone,
//                   paceAt, hrAt (see zonePosition), sameShare, paceHigherShare, hrHigherShare
//                   (null unless byLaps), effortSpeedMps, avgHr }],
//        recent: { road, trail }   the last few runs of each kind:
//                                  { count, same, paceHigher, hrHigher, mixed, verdict } | null
//        bands: { pace: [%×5], hr: [%×5] } }
export function zoneFit(rows, dailyRows, { today, from }) {
  const points = [];
  for (const row of rows) {
    const road = sportGroup(row.sport_type) === 'run';
    if (!road && row.sport_type !== TRAIL_RUN) continue;
    if (!(row.local_date >= from && row.local_date <= today)) continue;
    const common = {
      id: row.label_id, day: row.local_date, kind: road ? 'road' : 'trail',
      effortSpeedMps: has(row.effort_speed_mps) ? row.effort_speed_mps : null, avgHr: has(row.avg_hr) ? row.avg_hr : null,
    };
    if (isStoredRead(row.zone_read)) {
      points.push({ ...common, byLaps: true, ...zoneReadSummary(row.zone_read) });
      continue;
    }
    if (!has(row.effort_speed_mps) || !has(row.avg_hr)) continue;
    const thresholds = thresholdsOn(dailyRows, row.local_date);
    if (!thresholds) continue;
    const byPace = paceZone(row.effort_speed_mps, thresholds.speedMps);
    const byHr = hrZone(row.avg_hr, thresholds.hr);
    points.push({
      ...common, byLaps: false,
      verdict: byPace === byHr ? 'agree' : (byPace > byHr ? 'pace_higher' : 'hr_higher'),
      sameShare: null, paceHigherShare: null, hrHigherShare: null,
      paceZone: byPace, hrZone: byHr,
      paceAt: zonePosition(byPace, (row.effort_speed_mps / thresholds.speedMps) * 100, PACE_PCT),
      hrAt: zonePosition(byHr, (row.avg_hr / thresholds.hr) * 100, HR_PCT),
    });
  }
  points.sort((a, b) => (a.day === b.day ? (a.id < b.id ? -1 : 1) : (a.day < b.day ? -1 : 1)));
  const lately = kind => {
    const last = points.filter(point => point.kind === kind).slice(-ZONE_RECENT_RUNS);
    if (last.length === 0) return null;
    const count = last.length;
    const tally = verdict => last.filter(point => point.verdict === verdict).length;
    const [same, paceHigher, hrHigher, mixed] = VERDICTS.map(tally);
    let verdict = null;   // too few runs to say
    if (count >= ZONE_MIN_RUNS) {
      if (same / count >= ZONE_AGREE_SHARE) verdict = 'agree';
      else if (paceHigher / count >= ZONE_LEAN_SHARE) verdict = 'pace_higher';
      else if (hrHigher / count >= ZONE_LEAN_SHARE) verdict = 'hr_higher';
      else verdict = 'mixed';
    }
    return { count, same, paceHigher, hrHigher, mixed, verdict };
  };
  return {
    points,
    recent: { road: lately('road'), trail: lately('trail') },
    bands: { pace: PACE_PCT, hr: HR_PCT },
  };
}
