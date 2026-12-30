// Every number the over-reaching status uses. Change them here; nothing else needs editing.
// The rules themselves are in src/status.js and explained in the README.

export const THRESHOLDS = {
  // Coros's short-term (7-day) load divided by its long-term (6-week) load.
  loadRatio: {
    yellow: 1.3,        // above this
    red: 1.5,           // above this
    maxAgeDays: 3,      // a reading older than this is not used
  },

  // Training time in the last 7 days against the average of the four 7-day periods before.
  trainingTime: {
    yellowPct: 25,      // this much higher, or more
    redPct: 50,
    minBaselineMin: 120,   // not judged when the 4-week average is under this many minutes a week
    minCurrentMin: 120,    // or when the last 7 days hold less than this
  },

  // The same comparison for each sport group on its own.
  sportTime: {
    yellowPct: 25,
    redPct: 50,
    minBaselineMin: 60,
    minCurrentMin: 90,
  },

  // Short nights.
  sleep: {
    shortNightMin: 360,   // under 6 hours asleep
    nights: 5,            // looking at the last 5 nights
    shortNights: 3,       // flagged when this many were short
  },

  noRestDays: { yellow: 10 },     // this many active days in a row, or more
  climbingDays: { yellow: 3 },    // climbing or bouldering this many days in a row, or more
};
