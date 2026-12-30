// The connection check: asks Coros which tools it offers and takes one small sample from
// each read-only tool this app uses. The result (the "sample pack") shows the real response
// formats, which the sync is then built on.
//
// The pack holds personal health data. It is kept in the database and offered as a download
// from Settings; it never goes in the repository.

import { READ_ONLY_TOOLS, textOf } from './client.js';

export const CHECK_SETTING = 'coros_last_check';

// Finds the activity ID and sport code in a querySportRecords reply, whichever form it takes.
export function firstActivity(result) {
  const haystack = JSON.stringify(result?.structuredContent ?? '') + '\n' + textOf(result);
  const labelId = haystack.match(/\\?"?labelId\\?"?\s*[:=]\s*\\?"?([A-Za-z0-9_-]+)/i);
  const sportType = haystack.match(/\\?"?sportType\\?"?\s*[:=]\s*\\?"?(\d+)/i);
  const start = haystack.match(/\\?"?startTimestamp\\?"?\s*[:=]\s*\\?"?(\d{9,13})/i);
  const end = haystack.match(/\\?"?endTimestamp\\?"?\s*[:=]\s*\\?"?(\d{9,13})/i);
  if (!labelId || !sportType) return null;
  return {
    labelId: labelId[1],
    sportType: Number(sportType[1]),
    startTimestamp: start ? Number(start[1]) : null,
    endTimestamp: end ? Number(end[1]) : null,
  };
}

const yyyymmdd = date => date.toISOString().slice(0, 10).replaceAll('-', '');

export async function runConnectionCheck({ client, db, now = Date.now }) {
  const pack = { createdAt: new Date(now()).toISOString(), tools: [], samples: [] };

  await client.withSession(async session => {
    pack.tools = await session.listTools();

    async function sample(tool, args) {
      const entry = { tool, args, ok: false };
      pack.samples.push(entry);
      try {
        entry.result = await session.callTool(tool, args);
        entry.ok = true;
      } catch (err) {
        entry.error = err.message;
      }
      return entry;
    }

    await sample('queryUserInfo', {});
    await sample('queryDevices', {});

    // The last week of activities, or the last month if the week was empty.
    let records = await sample('querySportRecords', { limit: 5 });
    let activity = records.ok ? firstActivity(records.result) : null;
    if (records.ok && !activity) {
      const today = new Date(now());
      const monthAgo = new Date(now() - 30 * 86_400_000);
      records = await sample('querySportRecords', { startDate: yyyymmdd(monthAgo), endDate: yyyymmdd(today), limit: 5 });
      activity = records.ok ? firstActivity(records.result) : null;
    }

    if (activity) {
      const id = { labelId: activity.labelId, sportType: activity.sportType };
      await sample('queryActivitySummary', id);
      await sample('queryActivityDetail', id);
      await sample('queryActivityLapData', id);
      if (activity.startTimestamp && activity.endTimestamp) {
        // The first half of the workout, as the heart-rate drift calculation will ask for it.
        const seconds = t => (t > 1e11 ? Math.round(t / 1000) : t);
        const start = seconds(activity.startTimestamp);
        const end = seconds(activity.endTimestamp);
        await sample('queryCustomActivityLapData', {
          ...id, startTimestamp: start, endTimestamp: start + Math.floor((end - start) / 2),
        });
      }
    }

    await sample('queryDailyHealthData', { days: 3 });
    await sample('querySleepOverview', { days: 3 });
    await sample('querySleepHrv', { days: 3 });
    await sample('queryStressTimeSeries', { days: 1 });
    await sample('queryEvoLab', { section: 'overview' });
    await sample('queryEvoLab', { section: 'overview', days: 7 });
    await sample('queryEvoLab', { section: 'recovery' });
    await sample('queryEvoLab', { section: 'recovery', days: 7 });
    await sample('queryEvoLab', { section: 'trainingLoad', days: 7 });

    pack.foundActivity = Boolean(activity);
  });

  const offered = new Set(pack.tools.map(tool => tool.name));
  pack.missingTools = READ_ONLY_TOOLS.filter(name => !offered.has(name));

  await db.setSetting(CHECK_SETTING, pack);
  return pack;
}

// What Settings shows: enough to see that each call worked, without the data itself.
export function summarize(pack) {
  return {
    createdAt: pack.createdAt,
    toolsOffered: pack.tools.length,
    missingTools: pack.missingTools,
    foundActivity: pack.foundActivity,
    samples: pack.samples.map(({ tool, args, ok, error, result }) => ({
      tool,
      args,
      ok,
      error,
      format: !result ? null : result.structuredContent ? 'structured' : /^\s*[[{]/.test(textOf(result)) ? 'JSON text' : 'plain text',
      length: result ? (textOf(result) || JSON.stringify(result.structuredContent || '')).length : 0,
    })),
  };
}
