// Which Coros sport codes belong to which of the dashboard's five sport groups.
//
// The codes are Coros's own (100 outdoor run, 200 outdoor bike, 801 bouldering, …). To move a
// sport to another group, move its code. Anything not listed lands in the last group.
//
// Each group's colour is set in public/app.css as --sport-<key>, once for light and once for
// dark. Those five colours were checked together so that any two can be told apart with the
// common forms of colour blindness; change one and the set needs checking again.

export const SPORT_GROUPS = [
  { key: 'run',   name: 'Running',          codes: [100, 101, 103] },             // road, treadmill, track
  { key: 'trail', name: 'Trail & hiking',   codes: [102, 104, 105] },             // trail run, hike, mountain climb
  { key: 'bike',  name: 'Cycling',          codes: [200, 201, 202, 203, 204, 205, 299] },
  { key: 'climb', name: 'Climbing',         codes: [106, 800, 801, 802, 10003] }, // indoor, bouldering, outdoor, multi-pitch
  { key: 'other', name: 'Strength & other', codes: [] },                          // strength, gym, swim, ski, walk, …
];

export const OTHER_GROUP = 'other';

const groupByCode = new Map(SPORT_GROUPS.flatMap(group => group.codes.map(code => [code, group.key])));

export const sportGroup = sportType => groupByCode.get(Number(sportType)) || OTHER_GROUP;
