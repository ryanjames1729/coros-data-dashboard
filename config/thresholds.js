// Every number the over-reaching status uses. Change them here; nothing else needs editing.
// The rules themselves are in src/status.js and explained in the README.

export const THRESHOLDS = {
  // Coros's short-term (7-day) load divided by its long-term (6-week) load.
  loadRatio: {
    yellow: 1.3,        // above this
    red: 1.5,           // above this
    maxAgeDays: 3,      // a reading older than this is not used
  },

  // A recovery session, not training: Coros scored it this lightly. Both must hold. An easy
  // hike or walk scores well under the hourly figure; an easy run or ride well over it.
  recovery: {
    maxLoadPerHour: 40,   // training load per hour of the session, at most
    maxLoad: 60,          // and training load in all, at most
  },

  // Training time (recovery sessions left out) in the last 7 days against the average of the
  // four 7-day periods before. Yellow only.
  trainingTime: {
    yellowPct: 100,        // this much higher, or more: 100 means double
    minBaselineMin: 120,   // not judged when the 4-week average is under this many minutes a week
    minCurrentMin: 300,    // or when the last 7 days hold less than this
  },

  // Short nights.
  sleep: {
    shortNightMin: 360,   // under 6 hours asleep
    nights: 5,            // looking at the last 5 nights
    shortNights: 3,       // flagged when this many were short
  },

  // Time in the hard heart-rate zones (zone 3 and above) as a share of all workout time with
  // heart rate in the last 7 days, easy sessions included. Yellow by itself; red together with
  // a yellow load ratio.
  intensity: {
    hardSharePct: 50,     // more than this share in zone 3 and above
    minMinutes: 90,       // not judged when fewer minutes than this were counted
    days: 7,
  },

  noRestDays: { yellow: 10 },     // this many training days in a row, or more
  climbingDays: { yellow: 3 },    // climbing or bouldering this many days in a row, or more
};
