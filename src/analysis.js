// One workout read as a whole: what the hills cost, whether heart rate drifted, whether form
// held, and how fast heart rate came down afterwards.
//
// Coros shows effort pace, cadence, stride length, ground time, power and recovery heart rate
// as separate figures. Here they answer four questions together. Everything is plain
// arithmetic on the laps (see readLaps in src/activity.js) and the stored recovery reading;
// nothing here asks Coros for anything. Each read is null when its numbers were not sent.
//
// A lap: { distanceM, timeS, speedMps, avgHr, effortSpeedMps, powerW, cadence, strideM, groundMs }
// Speeds are metres per second, so "effort speed" is effort pace the other way up.

export const MIN_LAPS_FOR_DRIFT = 4;

// Starting values, kept in one place. A change smaller than these is called "held".
export const READ_THRESHOLDS = {
  hillsPct: 2,      // effort pace within 2% of actual pace: the route reads as flat
  steadyPct: 2,     // effort within 2% between halves: the same effort
  cadencePct: 2,    // cadence down 2% or more: called out
  groundPct: 3,     // ground time up 3% or more: called out
  agreePct: 2,      // pace and power drift both within 2%: both say "steady"
};

// Laps shorter than this are left out of ranges across laps: a 15-second tail at the end of
// a run has figures of its own that say little about the run.
export const SHORT_LAP_S = 60;

const round1 = value => Math.round(value * 10) / 10;
const has = value => typeof value === 'number' && Number.isFinite(value) && value > 0;
const pctChange = (first, second) => round1(((second - first) / first) * 100);

// How many seconds of each lap fall in the first half of the session and how many in the
// second. A lap that crosses the half-way point is shared out by time.
function halfShares(laps) {
  const half = laps.reduce((sum, lap) => sum + lap.timeS, 0) / 2;
  let elapsed = 0;
  return laps.map(lap => {
    const first = Math.max(0, Math.min(lap.timeS, half - elapsed));
    elapsed += lap.timeS;
    return [first, lap.timeS - first];
  });
}

// The time-weighted average of one lap figure in each half: [first, second].
function halfMeans(laps, shares, read) {
  return [0, 1].map(index => {
    let total = 0;
    let seconds = 0;
    laps.forEach((lap, at) => {
      total += read(lap) * shares[at][index];
      seconds += shares[at][index];
    });
    return total / seconds;
  });
}

// ── Heart-rate drift ────────────────────────────────────────────────────────

// Compares the distance covered per heartbeat in the first half of the session (by time) with
// the second half. drift 5 means 5% less distance per heartbeat in the second half.
//
// basis 'effort' uses each lap's effort pace in place of its real pace, so a climb in the
// second half does not look like fading. It needs effort pace on every lap.
// Returns { pct, basis, first, second } or { pct: null, reason }.
export function heartRateDrift(laps, { basis = 'actual' } = {}) {
  const distanceOf = lap => (basis === 'effort'
    ? (has(lap.effortSpeedMps) && has(lap.timeS) ? lap.effortSpeedMps * lap.timeS : null)
    : (has(lap.distanceM) ? lap.distanceM : null));
  const usable = laps.filter(lap => distanceOf(lap) && has(lap.timeS) && has(lap.avgHr));
  if (usable.length < MIN_LAPS_FOR_DRIFT || usable.length < laps.length) {
    return {
      pct: null,
      reason: laps.length === 0 ? 'no_laps'
        : (usable.length < laps.length ? 'missing_values' : 'too_few_laps'),
    };
  }
  const shares = halfShares(usable);
  const halves = [0, 1].map(index => {
    const part = { distanceM: 0, timeS: 0, beats: 0 };
    usable.forEach((lap, at) => {
      const seconds = shares[at][index];
      part.distanceM += distanceOf(lap) * (seconds / lap.timeS);
      part.timeS += seconds;
      part.beats += (lap.avgHr * seconds) / 60;
    });
    return {
      speedMps: part.distanceM / part.timeS,
      avgHr: Math.round((part.beats * 60) / part.timeS),
      metresPerBeat: part.distanceM / part.beats,
    };
  });
  const [first, second] = halves;
  const pct = ((first.metresPerBeat - second.metresPerBeat) / first.metresPerBeat) * 100;
  return { pct: round1(pct), basis, first, second };
}

// The same question asked of power: watts per heartbeat in each half. Positive means less
// power for each heartbeat in the second half, which is drift seen another way.
function powerDrift(laps) {
  if (laps.length < MIN_LAPS_FOR_DRIFT || !laps.every(lap => has(lap.powerW) && has(lap.avgHr) && has(lap.timeS))) return null;
  const shares = halfShares(laps);
  const [firstW, secondW] = halfMeans(laps, shares, lap => lap.powerW);
  const [firstHr, secondHr] = halfMeans(laps, shares, lap => lap.avgHr);
  const first = firstW / firstHr;
  const second = secondW / secondHr;
  return {
    pct: round1(((first - second) / first) * 100),
    first: { powerW: Math.round(firstW), avgHr: Math.round(firstHr) },
    second: { powerW: Math.round(secondW), avgHr: Math.round(secondHr) },
  };
}

// ── Hills ───────────────────────────────────────────────────────────────────

// Effort pace against real pace over the whole session. pct 4 means the effort was worth a
// pace 4% faster than the watch showed: the climbing cost that much.
//   finding: 'cost' | 'gave' | 'flat'
function hills(laps) {
  if (laps.length === 0 || !laps.every(lap => has(lap.effortSpeedMps) && has(lap.timeS) && has(lap.distanceM))) return null;
  const seconds = laps.reduce((sum, lap) => sum + lap.timeS, 0);
  const speedMps = laps.reduce((sum, lap) => sum + lap.distanceM, 0) / seconds;
  const effortSpeedMps = laps.reduce((sum, lap) => sum + lap.effortSpeedMps * lap.timeS, 0) / seconds;
  const pct = round1((effortSpeedMps / speedMps - 1) * 100);
  let finding = 'flat';
  if (pct >= READ_THRESHOLDS.hillsPct) finding = 'cost';
  else if (pct <= -READ_THRESHOLDS.hillsPct) finding = 'gave';
  return { speedMps, effortSpeedMps, pct, finding };
}

// ── Form ────────────────────────────────────────────────────────────────────

// The spread of a lap figure, as a share of its average, weighted by lap time.
function spread(laps, read) {
  const seconds = laps.reduce((sum, lap) => sum + lap.timeS, 0);
  const mean = laps.reduce((sum, lap) => sum + read(lap) * lap.timeS, 0) / seconds;
  const variance = laps.reduce((sum, lap) => sum + ((read(lap) - mean) ** 2) * lap.timeS, 0) / seconds;
  return Math.sqrt(variance) / mean;
}

// Cadence, stride length and ground time, first half against second half, beside the change
// in effort over the same halves (effort pace when sent, real pace otherwise).
//   verdict:
//     'held'     the same effort, and cadence and ground time held
//     'slipped'  the same effort, but cadence fell or ground time rose
//     'pushed'   the second half was run harder
//     'slowed'   the second half was easier, and cadence and ground time held
//     'slowed_and_slipped'
//   driver: which of stride length and cadence moved more from lap to lap, so which one the
//     changes of pace came from: 'stride' | 'cadence' | 'both' (null without stride length)
function form(laps, drift) {
  if (laps.length < MIN_LAPS_FOR_DRIFT || drift.pct === null) return null;
  if (!laps.every(lap => has(lap.cadence) && has(lap.timeS))) return null;
  const shares = halfShares(laps);
  const halves = read => {
    const [first, second] = halfMeans(laps, shares, read);
    return { first, second, pct: pctChange(first, second) };
  };
  const cadence = halves(lap => lap.cadence);
  const stride = laps.every(lap => has(lap.strideM)) ? halves(lap => lap.strideM) : null;
  const ground = laps.every(lap => has(lap.groundMs)) ? halves(lap => lap.groundMs) : null;
  const effortPct = pctChange(drift.first.speedMps, drift.second.speedMps);

  const slipped = cadence.pct <= -READ_THRESHOLDS.cadencePct || (ground !== null && ground.pct >= READ_THRESHOLDS.groundPct);
  let verdict;
  if (effortPct >= READ_THRESHOLDS.steadyPct) verdict = 'pushed';
  else if (effortPct <= -READ_THRESHOLDS.steadyPct) verdict = slipped ? 'slowed_and_slipped' : 'slowed';
  else verdict = slipped ? 'slipped' : 'held';

  const whole = laps.filter(lap => lap.timeS >= SHORT_LAP_S);
  const range = read => (whole.length ? { low: Math.min(...whole.map(read)), high: Math.max(...whole.map(read)) } : null);
  let driver = null;
  if (stride && whole.length >= MIN_LAPS_FOR_DRIFT) {
    const strideSpread = spread(whole, lap => lap.strideM);
    const cadenceSpread = spread(whole, lap => lap.cadence);
    if (strideSpread >= cadenceSpread * 2) driver = 'stride';
    else if (cadenceSpread >= strideSpread * 2) driver = 'cadence';
    else driver = 'both';
  }
  return {
    verdict, effortPct, effortBasis: drift.basis, cadence, stride, ground, driver,
    cadenceRange: range(lap => lap.cadence),
    strideRange: stride ? range(lap => lap.strideM) : null,
  };
}

// ── Recovery ────────────────────────────────────────────────────────────────

// How far heart rate fell after stopping. `stored` is what parseActivityDetail read.
function recovery(stored) {
  if (!stored || !has(stored.startHr) || !has(stored.oneMinHr)) return null;
  return {
    startHr: stored.startHr,
    oneMinHr: stored.oneMinHr,
    twoMinHr: has(stored.twoMinHr) ? stored.twoMinHr : null,
    dropOne: stored.startHr - stored.oneMinHr,
    dropTwo: has(stored.twoMinHr) ? stored.startHr - stored.twoMinHr : null,
    // A missed reading stays as a gap, so every other one keeps its own second.
    samples: Array.isArray(stored.samples) ? stored.samples.map(value => (has(value) ? value : null)) : [],
  };
}

// ── All four ────────────────────────────────────────────────────────────────

// -> { hills, drift, form, recovery }
//   drift is always an object: { pct, basis, first, second, power, powerAgrees } or
//   { pct: null, reason }. power is the cross-check from watts per heartbeat, or null.
export function analyse(laps, { recovery: stored = null, onFoot = true } = {}) {
  const hilly = hills(laps);
  const drift = heartRateDrift(laps, { basis: hilly ? 'effort' : 'actual' });
  if (drift.pct !== null) {
    drift.power = powerDrift(laps);
    const steady = value => Math.abs(value) < READ_THRESHOLDS.agreePct;
    drift.powerAgrees = drift.power === null ? null
      : (steady(drift.pct) && steady(drift.power.pct)) || (!steady(drift.pct) && !steady(drift.power.pct) && Math.sign(drift.pct) === Math.sign(drift.power.pct));
  }
  // Form is about steps. A bike's cadence sensor counts pedal turns, which say nothing of it.
  return { hills: hilly, drift, form: onFoot ? form(laps, drift) : null, recovery: recovery(stored) };
}
