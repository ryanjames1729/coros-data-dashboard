// Planned workouts: what a plan may hold, and how a plan compares with what was recorded.
//
// A plan is a day, a sport, a size and (for sports on the move) a heart-rate zone. It lives in
// the dashboard's own database and is never sent to Coros. Nothing here talks to Coros or the
// database.
//
//   checkPlan   the plan in a request, with every field checked
//   judgeDay    one day's plans against that day's recorded workouts
//   judgePlans  the same for a list of plans over many days
//
// Once its day has come, a plan is one of:
//   done     a workout of the same sport, within 15% of the planned size, mostly in the planned zone
//   changed  a workout was recorded, but the sport, the size or the zone differs
//   missed   the day has passed with no workout to set against it
//   waiting  it is today and no workout of that sport has arrived yet
// Before its day it is "planned".

import { SPORT_GROUPS, sportGroup } from '../config/sports.js';
import { ZONES, zoneSummary } from './zones.js';
import { addDays, isDay } from './metrics.js';

export const MAX_PLANS_PER_DAY = 3;
export const PLAN_AHEAD_DAYS = 366;          // how far ahead a plan may be made
export const SIZE_TOLERANCE = 0.15;          // "done" is within this share of the planned size
export const DISTANCE_SPORTS = ['run', 'trail', 'bike'];   // these may be planned by distance, and by zone
export const DISTANCE_LIMITS_M = { min: 100, max: 500_000 };
export const DURATION_LIMITS_S = { min: 5 * 60, max: 24 * 3600 };

const SPORT_NAMES = new Map(SPORT_GROUPS.map(group => [group.key, group.name]));
const wholeNumber = value => typeof value === 'number' && Number.isInteger(value);
const real = value => typeof value === 'number' && Number.isFinite(value);

// The plan in a request body, checked. Exactly one of distanceM and durationS is given.
//   -> { ok: true, plan: { day, sport, distance_m, duration_s, zone } } | { ok: false, error }
// `today` is the viewer's day: a plan is for today or later.
export function checkPlan(input, { today }) {
  const fail = error => ({ ok: false, error });
  if (!input || typeof input !== 'object' || Array.isArray(input)) return fail('A plan needs a day, a sport and a size.');
  const { day, sport, zone = null } = input;
  const distanceM = input.distanceM ?? null;
  const durationS = input.durationS ?? null;

  if (typeof day !== 'string' || !isDay(day) || new Date(`${day}T00:00:00Z`).toISOString().slice(0, 10) !== day) {
    return fail('The day is not a date.');
  }
  if (day < today) return fail('That day has passed. A plan is for today or later.');
  if (day > addDays(today, PLAN_AHEAD_DAYS)) return fail('That is more than a year ahead.');
  if (typeof sport !== 'string' || !SPORT_NAMES.has(sport)) return fail('Choose one of the five sports.');

  const byDistance = DISTANCE_SPORTS.includes(sport);
  if ((distanceM === null) === (durationS === null)) {
    return fail(byDistance ? 'Give a distance or a time, not both.' : 'Give a time.');
  }
  if (distanceM !== null) {
    if (!byDistance) return fail(`${SPORT_NAMES.get(sport)} is planned by time, not distance.`);
    if (!real(distanceM) || distanceM < DISTANCE_LIMITS_M.min || distanceM > DISTANCE_LIMITS_M.max) {
      return fail('The distance is from 100 metres to 500 kilometres (310 miles).');
    }
  } else if (!wholeNumber(durationS) || durationS < DURATION_LIMITS_S.min || durationS > DURATION_LIMITS_S.max) {
    return fail('The time is from 5 minutes to 24 hours.');
  }
  if (zone !== null) {
    if (!byDistance) return fail(`${SPORT_NAMES.get(sport)} is planned without a zone.`);
    if (!wholeNumber(zone) || zone < 1 || zone > ZONES.length) return fail(`The zone is from 1 to ${ZONES.length}, or none.`);
  }
  return {
    ok: true,
    plan: { day, sport, distance_m: distanceM === null ? null : Math.round(distanceM), duration_s: durationS, zone },
  };
}

// How one workout differs from one plan of the same sport: a list, empty when it was done as
// planned. A zone is only judged when the workout's time in zone has been worked out.
function differences(plan, row) {
  const list = [];
  const planned = plan.distance_m ?? plan.duration_s;
  const field = plan.distance_m !== null && plan.distance_m !== undefined ? 'distance' : 'time';
  const actual = field === 'distance' ? (row.distance_m > 0 ? row.distance_m : null) : (row.duration_s > 0 ? row.duration_s : null);
  if (actual === null || Math.abs(actual - planned) > planned * SIZE_TOLERANCE) list.push({ field, planned, actual });
  if (plan.zone) {
    const busiest = zoneSummary(row.hr_zone_s)?.busiest ?? null;
    if (busiest !== null && busiest !== plan.zone) list.push({ field: 'zone', planned: plan.zone, actual: busiest });
  }
  return list;
}

const sizeGap = (plan, row) => {
  const planned = plan.distance_m ?? plan.duration_s;
  const actual = plan.distance_m ? row.distance_m : row.duration_s;
  return actual > 0 ? Math.abs(actual - planned) / planned : Infinity;
};

// One day's plans against that day's stored activity rows. Each workout answers one plan at
// most: plans are taken in the order they were made, and each takes the workout of its own
// sport that is closest to it. A plan left without one is set against a workout of another
// sport if any is spare (changed), and is otherwise missed.
//   -> Map(plan.id -> { state, differences: [{ field, planned, actual }], activityId })
export function judgeDay(plans, rows, { day, today }) {
  const verdicts = new Map();
  if (day > today) {
    for (const plan of plans) verdicts.set(plan.id, { state: 'planned', differences: [], activityId: null });
    return verdicts;
  }
  const ordered = [...plans].sort((a, b) => a.id - b.id);
  const spare = new Set(rows);
  for (const plan of ordered) {
    const same = [...spare].filter(row => sportGroup(row.sport_type) === plan.sport)
      .map(row => ({ row, differences: differences(plan, row) }))
      .sort((a, b) => a.differences.length - b.differences.length || sizeGap(plan, a.row) - sizeGap(plan, b.row));
    if (same.length === 0) continue;
    const [{ row, differences: list }] = same;
    spare.delete(row);
    verdicts.set(plan.id, { state: list.length === 0 ? 'done' : 'changed', differences: list, activityId: row.label_id });
  }
  for (const plan of ordered) {
    if (verdicts.has(plan.id)) continue;
    // Today the planned workout may still be to come, whatever else has been recorded.
    if (day === today) {
      verdicts.set(plan.id, { state: 'waiting', differences: [], activityId: null });
      continue;
    }
    const [other] = [...spare].sort((a, b) => (b.duration_s || 0) - (a.duration_s || 0));
    if (!other) {
      verdicts.set(plan.id, { state: 'missed', differences: [], activityId: null });
      continue;
    }
    spare.delete(other);
    verdicts.set(plan.id, {
      state: 'changed', activityId: other.label_id,
      differences: [{ field: 'sport', planned: plan.sport, actual: sportGroup(other.sport_type) }],
    });
  }
  return verdicts;
}

// Stored plans as the screens want them, each with its verdict, in day order.
//   plans: stored rows { id, day, sport, distance_m, duration_s, zone }
//   rows:  stored activity rows covering the plans' days
export function judgePlans(plans, rows, { today }) {
  const plansByDay = new Map();
  for (const plan of plans) plansByDay.set(plan.day, [...(plansByDay.get(plan.day) || []), plan]);
  const rowsByDay = new Map();
  for (const row of rows) rowsByDay.set(row.local_date, [...(rowsByDay.get(row.local_date) || []), row]);

  const list = [];
  for (const [day, dayPlans] of plansByDay) {
    const verdicts = judgeDay(dayPlans, rowsByDay.get(day) || [], { day, today });
    for (const plan of dayPlans) {
      list.push({
        id: plan.id,
        day,
        sport: plan.sport,
        sportName: SPORT_NAMES.get(plan.sport) || plan.sport,
        distanceM: plan.distance_m ?? null,
        durationS: plan.duration_s ?? null,
        zone: plan.zone ?? null,
        ...verdicts.get(plan.id),
      });
    }
  }
  return list.sort((a, b) => (a.day === b.day ? a.id - b.id : (a.day < b.day ? -1 : 1)));
}

// What the plan form needs to know: the sports, which of them take a distance and a zone, the
// zone names and the limits.
export const planRules = () => ({
  sports: SPORT_GROUPS.map(({ key, name }) => ({ key, name, byDistance: DISTANCE_SPORTS.includes(key) })),
  zones: ZONES.map(({ n, name }) => ({ zone: n, name })),
  maxPerDay: MAX_PLANS_PER_DAY,
  aheadDays: PLAN_AHEAD_DAYS,
  tolerancePct: SIZE_TOLERANCE * 100,
});
