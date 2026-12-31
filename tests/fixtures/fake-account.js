// A made-up Coros account that answers the sync's questions for any dates, in the real
// response shapes. Every activity and number is generated from the date; none of it is real.
//
//   const account = createFakeAccount({ today: '2030-03-10' });
//   account.answer('querySportRecords', { startDate: '20300301', endDate: '20300307' })
//
// Knobs, all changeable during a test:
//   account.today       the account's current day
//   account.extra       { 'YYYY-MM-DD': n } more activities on that day
//   account.removed     Set of label ids the owner has deleted
//   account.listCap     the most activities one answer holds, whatever limit is asked for
//   account.override    (name, args) => text to send instead, or undefined

import { CorosToolError, textOf } from '../../src/coros/client.js';
import { asSent } from './responses.js';

const DAY = 86_400_000;
const utc = day => Date.UTC(Number(day.slice(0, 4)), Number(day.slice(5, 7)) - 1, Number(day.slice(8, 10)));
const shift = (day, count) => new Date(utc(day) + count * DAY).toISOString().slice(0, 10);
const dashed = compact => `${compact.slice(0, 4)}-${compact.slice(4, 6)}-${compact.slice(6, 8)}`;
const dayNumber = day => Math.round(utc(day) / DAY);

const SPORTS = [
  [100, 'Outdoor Run', 'Riverside Run'],
  [200, 'Cycling', 'Lakeside Road Bike'],
  [104, 'Hike', 'Ridge Trail Hike'],
  [801, 'Bouldering', 'Indoor Wall'],
  [402, 'Strength', 'Home Gym'],
];

// Runs and hikes: the sports Coros adds effort pace, cadence, stride length and power for.
const onFoot = activity => [100, 104].includes(activity.sportType) && Boolean(activity.distanceKm);

const clock = seconds => {
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = String(seconds % 60).padStart(2, '0');
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${s}` : `${m}:${s}`;
};

export function createFakeAccount({ today = '2030-03-10', firstDay = '2028-01-01' } = {}) {
  const account = {
    today,
    firstDay,
    extra: {},
    removed: new Set(),
    listCap: Infinity,
    override: null,

    // The activities recorded on one day, newest first.
    activitiesOn(day) {
      if (day < account.firstDay || day > account.today) return [];
      const n = dayNumber(day);
      const usual = [0, 2, 4].includes(n % 7) ? 1 : (n % 7 === 5 ? 2 : 0);   // five a week
      const count = usual + (account.extra[day] || 0);
      const list = [];
      for (let index = count; index >= 1; index -= 1) {
        const [sportType, sportName, location] = SPORTS[(n + index) % SPORTS.length];
        const startTs = utc(day) / 1000 + 6 * 3600 + index * 1200;
        const durationS = 1800 + ((n * 37 + index * 11) % 60) * 60;
        const hasDistance = sportType < 400;
        list.push({
          labelId: `9000${day.replace(/-/g, '')}${String(index).padStart(6, '0')}`,
          sportType, sportName, location, day, startTs, durationS,
          distanceKm: hasDistance ? (3 + ((n + index) % 20) + 0.25).toFixed(2) : null,
          avgHr: 100 + ((n + index * 7) % 60),
          calories: 200 + ((n * 13 + index) % 700),
          trainingLoad: 40 + ((n * 5 + index) % 150),
        });
      }
      return list.filter(activity => !account.removed.has(activity.labelId));
    },

    activitiesBetween(start, end) {
      const list = [];
      for (let day = end; day >= start; day = shift(day, -1)) list.push(...account.activitiesOn(day));
      return list;
    },

    find(labelId) {
      const day = dashed(String(labelId).slice(4, 12));
      return account.activitiesOn(day).find(activity => activity.labelId === labelId) || null;
    },

    // The text Coros would send, before it is wrapped as a quoted string.
    text(name, args = {}) {
      const range = () => (args.startDate
        ? [dashed(args.startDate), dashed(args.endDate || args.startDate)]
        : [shift(account.today, -((args.days || 7) - 1)), account.today]);
      const daysNewestFirst = () => {
        const [start, end] = range();
        const days = [];
        for (let day = earliest(end, account.today); day >= start && day >= account.firstDay; day = shift(day, -1)) days.push(day);
        return days;
      };

      switch (name) {
        case 'querySportRecords': {
          const [start, end] = range();
          const shown = account.activitiesBetween(start, end).slice(0, Math.min(args.limit || 20, account.listCap));
          const blocks = shown.map((a, index) => [
            `${index + 1}. ${a.sportName} — ${a.day}`,
            `   Location: ${a.location}`,
            '   Start Coordinates: 10.000000, 20.000000',
            `   Time Window: startTimestamp=${a.startTs} | endTimestamp=${a.startTs + a.durationS}`,
            a.distanceKm
              ? `   Duration: ${clock(a.durationS)} | Distance: ${a.distanceKm} km`
              : `   Duration: ${clock(a.durationS)} | Sets: 12`,
            `   Avg HR: ${a.avgHr} bpm | Calories: ${a.calories} kcal`,
            `   LabelId: ${a.labelId} | SportType: ${a.sportType}`,
          ].join('\n'));
          return [`Sport Records — ${start} to ${end} (${shown.length} records)`, '========================', '', blocks.join('\n\n')]
            .join('\n').trimEnd();
        }

        case 'queryActivitySummary': {
          const a = account.find(args.labelId);
          if (!a) return null;
          return [
            `🏃 ${a.sportName} Activity Details`, '========================================', '',
            `Workout Time: ${clock(a.durationS)}`,
            a.distanceKm && `Distance: ${a.distanceKm} km`,
            a.sportType === 801 && 'Hardest Grade: V3',
            `Calories: ${a.calories} kcal`,
            `Average Heart Rate: ${a.avgHr} bpm`,
            a.sportType === 801 && 'Total Ascent: 21 m',
            onFoot(a) && `Adjusted Pace: ${clock(Math.round((a.durationS / a.distanceKm) * 0.96))} /km`,
            onFoot(a) && `Average Cadence: ${168 + (a.avgHr % 9)} spm`,
            onFoot(a) && `Average Stride Length: ${((Number(a.distanceKm) * 1000 * 60) / a.durationS / (168 + (a.avgHr % 9))).toFixed(2)} m`,
            onFoot(a) && `Average Power: ${210 + (a.avgHr % 50)} W`,
            a.distanceKm && `Elevation Gain / Loss: ${a.trainingLoad * 2} m / ${a.trainingLoad * 2 - 5} m`,
            `Training Load: ${a.trainingLoad}`,
            'Aerobic TE: 2.9', 'Anaerobic TE: 0.4', 'Training Focus: Base',
          ].filter(Boolean).join('\n');
        }

        // Laps arrive as data, not prose. One lap per kilometre, a little slower and a little
        // higher in heart rate as the session goes on. Sports without distance get the total only.
        case 'queryActivityLapData': {
          const a = account.find(args.labelId);
          if (!a) return null;
          const total = {
            lapIndex: 1, distance: a.distanceKm ? Math.round(a.distanceKm * 100_000) : 0, time: a.durationS,
            totalLength: a.durationS, avgHr: a.avgHr, maxHr: a.avgHr + 22, elevGain: a.trainingLoad * 2,
            totalDescent: a.trainingLoad * 2 - 5, mode: a.sportType,
          };
          const laps = [];
          if (a.distanceKm) {
            const whole = Math.floor(a.distanceKm);
            const lengths = [...Array(whole).fill(1), Number((a.distanceKm - whole).toFixed(2))].filter(km => km > 0);
            const weights = lengths.map((km, index) => km * (1 + index * 0.01));
            const weightSum = weights.reduce((sum, weight) => sum + weight, 0);
            let elapsed = 0;
            lengths.forEach((km, index) => {
              const time = Number(((a.durationS * weights[index]) / weightSum).toFixed(2));
              elapsed += time;
              const lap = {
                lapIndex: index + 1, distance: Math.round(km * 100_000), time, totalLength: Number(elapsed.toFixed(2)),
                avgSpeedV2: Math.round((km / time) * 3600 * 100), avgHr: a.avgHr - 6 + index, maxHr: a.avgHr + index + 5,
                elevGain: 4 + (index % 3) * 3, totalDescent: 3 + (index % 2) * 4, mode: a.sportType,
              };
              // On foot, Coros adds effort pace (seconds per kilometre), power, cadence and
              // stride length (centimetres). Ground time (milliseconds) comes with a road run
              // and not with a hike, the way a real trail run leaves it out.
              if (onFoot(a)) {
                const pace = time / km;
                const cadence = 172 + (index % 4) - Math.floor(index / 6);
                Object.assign(lap, {
                  avgPace: Math.round(pace),
                  adjustedPace: Math.round(pace * (1 - (lap.elevGain - lap.totalDescent) * 0.006)),
                  avgPower: 230 + (a.avgHr % 40) + (index % 5) * 3,
                  avgCadence: cadence, maxCadence: cadence + 8,
                  avgStrideLength: Math.round((km * 1000 * 60 * 100) / time / cadence),
                });
                if (a.sportType === 100) lap.groundTime = 228 + index * 2;
              }
              laps.push(lap);
            });
          }
          // Climbing: a lap per attempt, with a column only that sport has. The column here is
          // invented; it stands for whatever Coros lists.
          // Bouldering: a lap for each problem (with its grade, when one was picked) followed
          // by a lap of mode 3 for the rest after it. Style is a code number.
          if (a.sportType === 801) {
            const made = ['V0', 'V1', null, 'V2', 'V1', 'V3', 'V2', null];
            let elapsed = 0;
            made.forEach((grade, index) => {
              const climb = 20 + index * 7;
              const rest = 90 + (index % 3) * 40;
              elapsed += climb;
              laps.push({ mode: 0, grade, style: grade ? index % 2 : 255, time: climb, totalLength: elapsed, pauseTime: 0,
                avgHr: a.avgHr + index, maxHr: a.avgHr + 9 + index, elevGain: 2 + (index % 3) * 0.5 });
              elapsed += rest;
              laps.push({ mode: 3, grade: null, style: grade ? index % 2 : 0, time: rest, totalLength: elapsed, pauseTime: 0,
                avgHr: a.avgHr - 6, maxHr: a.avgHr + 2, elevGain: 0 });
            });
            return {
              source: 'activityDetail', labelId: a.labelId, sportType: a.sportType,
              columns: [
                { name: 'routeIndex', label: 'Problems' }, { name: 'time', label: 'Time' }, { name: 'totalLength', label: 'Total Time' },
                { name: 'pauseTime', label: 'Pause Time' }, { name: 'avgHr', label: 'Avg. HR' }, { name: 'maxHr', label: 'Max Heart Rate' },
                { name: 'grade', label: 'Grade' }, { name: 'style', label: 'Style' }, { name: 'elevGain', label: 'Elev Gain' },
              ],
              lapGroups: [{ type: 2, fastLapIndexList: [], laps }],
              sportDataDetails: [],
            };
          }
          return {
            source: 'activityDetail', labelId: a.labelId, sportType: a.sportType,
            columns: [
              { name: 'lapIndex', label: 'Lap' }, { name: 'distance', label: 'Distance (cm)' }, { name: 'time', label: 'Time' },
              { name: 'avgHr', label: 'Avg. HR' }, { name: 'maxHr', label: 'Max Heart Rate' },
              { name: 'exampleExtra', label: 'Example extra' }, { name: 'avgPower', label: 'Avg. Power' },
              ...(onFoot(a) ? [
                { name: 'avgPace', label: 'Avg. Pace' }, { name: 'groundTime', label: 'Ground Time' },
                { name: 'avgCadence', label: 'Avg. Cadence' }, { name: 'maxCadence', label: 'Max. Cadence' },
                { name: 'avgStrideLength', label: 'Avg. Stride Length' }, { name: 'adjustedPace', label: 'Effort Pace' },
              ] : []),
            ],
            lapGroups: [
              ...(laps.length ? [{ type: 2, fastLapIndexList: [], laps }] : []),
              { type: -1, lapDistance: 0, laps: [total] },
            ],
            sportDataDetails: [],
          };
        }

        case 'queryActivityDetail': {
          const a = account.find(args.labelId);
          if (!a) return null;
          // Heart rate after stopping: a quick fall that levels off, one reading a second for
          // two minutes. Sports without distance have none, as Coros reports for a climb.
          const start = a.avgHr + 6;
          const fall = 24 + (a.avgHr % 14);
          const curve = Array.from({ length: 120 }, (unused, second) => Math.round(start - fall * (1 - Math.exp(-(second + 1) / 45))));
          return [
            `Activity detail ${a.labelId} (${a.sportName})`, 'Devices: Made-up Watch, type 1', 'Gear: not available',
            'Weather: not recorded',
            a.distanceKm
              ? `Recovery heart rate: stopped ${a.day} 07:00:00 +00:00, ${start} → ${curve[119]} bpm; 1 min ${curve[59]} bpm, 2 min ${curve[119]} bpm (120 samples)\n  Seconds 1–120 (bpm): ${curve.join(' ')}`
              : 'Recovery heart rate: not available',
          ].join('\n');
        }

        case 'queryDailyHealthData': {
          const blocks = daysNewestFirst().map(day => {
            const n = dayNumber(day);
            const lines = [
              `--- ${day.replace(/-/g, '')} ---`,
              `Steps: ${(4000 + (n % 9) * 1111).toLocaleString('en-US')} | Calories: ${300 + (n % 5) * 100} kcal | Exercise: ${n % 3 === 0 ? '0 min' : '1h 5min'} | Floors: ${n % 30}`,
              `Average Stress: ${25 + (n % 40)}`,
              `Heart Rate: Avg ${60 + (n % 20)} bpm | Min ${44 + (n % 6)} bpm | Max ${120 + (n % 50)} bpm`,
              `Test RHR: ${n % 4 === 0 ? 'No data' : `${50 + (n % 6)} bpm`}`,
            ];
            if (day !== account.today) {
              lines.push('Sleep Summary:',
                `  Total: ${7 + (n % 2)}h ${n % 60}min | Deep: 1h ${n % 50}min | Light: 4h ${n % 40}min | REM: 1h ${n % 30}min | Awake: ${10 + (n % 30)} min`,
                `  Sleep HR: Avg ${52 + (n % 8)} bpm | Min ${45 + (n % 6)} bpm | Max ${70 + (n % 15)} bpm`);
            }
            return lines.join('\n');
          });
          return [`Daily Health Data — Last ${blocks.length} days | Resting HR (current): 52 bpm | HRV Baseline: 40 ms`,
            'Note: sleep entries are dated by their wake-up day.', '', blocks.join('\n\n')].join('\n').trimEnd();
        }

        case 'querySleepOverview': {
          const blocks = daysNewestFirst().reverse().map(day => {
            const n = dayNumber(day);
            if (day === account.today) return `${day}\nSleep Score: 0\nSleep detail for this day is not available yet.`;
            return [
              day, `Sleep Score: ${60 + (n % 38)}`, `Daily Sleep: ${7 + (n % 2)}h ${n % 60}min (incl. naps)`,
              `Main Sleep (asleep): ${6 + (n % 2)}h ${n % 60}min`, `Main Sleep Period (incl. awake): ${7 + (n % 2)}h ${n % 60}min`,
              'Sleep metrics scope: daily', 'Deep Sleep Ratio: 20%', `Awake Time: ${10 + (n % 30)} min`,
              `Awake Count (>5 min): ${n % 3}`, `Main Sleep Window: ${shift(day, -1)} 22:30 - ${day} 06:30`, 'Naps Total: 0 min',
            ].join('\n');
          });
          return ['Sleep Overview', '========================',
            'Note: each record below is dated by its wake-up day.', '', blocks.join('\n\n')].join('\n').trimEnd();
        }

        case 'querySleepHrv': {
          const [start, end] = range();
          const nights = daysNewestFirst().filter(day => day !== account.today);
          const assessed = nights.map(day => {
            const n = dayNumber(day);
            return `${day}:\n  HRV Avg: ${45 + (n % 30)} ms — ${n % 30 < 5 ? 'Low' : 'Normal'}\n  Normal Range: 50 - 78 ms\n  Baseline: 64 ms`;
          });
          const series = nights.map(day => `${day}:\n  timestamp=${utc(day) / 1000}, timezone=-20, hrv=55 ms, status=4, confidence=100000`);
          return [`Sleep HRV — ${start} to ${end}`, '========================',
            'Note: dates are wake-up days (each value comes from the night that ended that morning).', '',
            `HRV Assessment — Last ${nights.length} days`, '========================', '', assessed.join('\n'), '',
            `Sleep HRV Time Series — Last ${nights.length} days`, '========================', '', series.join('\n')].join('\n').trimEnd();
        }

        case 'queryEvoLab': {
          const [start, end] = range();
          if (args.section === 'recovery') {
            return [`Recovery — ${start} to ${end}`,
              ...daysNewestFirst().map(day => `${day}: ${55 + (dayNumber(day) % 45)} %`)].join('\n');
          }
          return [`EvoLab — ${start} to ${end}`, ...daysNewestFirst().map(day => {
            const n = dayNumber(day);
            const long = 60 + (n % 30);
            const short = long + (n % 40) - 10;
            const fitness = n % 2 === 0 ? 'VO2max 51, running level 84.5, threshold pace 4:20 /km, threshold HR 168 bpm, ' : '';
            return `${day}: ${fitness}load 6-week ${long}, load 7-day ${short}, ratio ${(short / long).toFixed(2)}`;
          })].join('\n');
        }

        default:
          return `${name} sample`;
      }
    },

    // The whole tool result, as the Coros connection hands it over.
    answer(name, args = {}) {
      const custom = account.override ? account.override(name, args) : undefined;
      const text = custom !== undefined ? custom : account.text(name, args);
      if (text === null) return { isError: true, content: [{ type: 'text', text: 'Activity not found.' }] };
      // Prose is wrapped as a quoted string; data (an object here) is sent as it is.
      return { content: [{ type: 'text', text: typeof text === 'string' ? asSent(text) : JSON.stringify(text) }] };
    },
  };
  return account;
}

const earliest = (a, b) => (a < b ? a : b);

// Stands in for src/coros/client.js: same shape, but the answers come from the fake account.
//   client.calls        every call made: { name, args, keep }
//   client.failOnCall   the call number that fails as if the network dropped (null = never)
export function standInClient(account, db) {
  const client = {
    calls: [],
    failOnCall: null,
    async withSession(work) {
      return work({
        async callTool(name, args = {}, { keep = false } = {}) {
          client.calls.push({ name, args, keep });
          if (client.calls.length === client.failOnCall) throw new Error('fetch failed');
          const result = account.answer(name, args);
          await db.saveRawResponse({ tool: name, args, isError: Boolean(result.isError), body: result, keep });
          if (result.isError) throw new CorosToolError(name, textOf(result));
          return result;
        },
      });
    },
  };
  return client;
}
