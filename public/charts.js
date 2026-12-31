// Every chart in the app, drawn with Chart.js (served from this app at /vendor/chart.js and
// loaded the first time a chart is needed).
//
// One measure per chart: two measures on different scales get two charts that share the same
// horizontal axis, never two scales on one chart.
//
//   lineChart(spec)     one series against a few named points, with a tooltip (problems, laps
//                       of sports without distance)
//   trendChart(spec)    a value day by day with its 7-day average and normal range (Recovery)
//   ratioChart(spec)    the load ratio day by day over its yellow and red zones (Home, Status)
//   stackedBars(spec)   weekly totals split into parts, with an average line (Insights)
//   scatterTrend(spec)  one dot per workout with a trend line through them (Insights)
//   zoneLines(spec)     two zones run by run, as two lines on one zone scale (Insights)
//   lapProfile(spec)    a value lap by lap, each lap as wide as its distance (Workout)
//
// Charts made with the same chartGroup() share a selection: touching one marks the same day,
// week or lap on all of them, and each chart's readout gives its values for it. Nothing is
// shown only on touch: with nothing selected the readouts describe the latest entry.

import { el, formatDay } from './api.js';

let library = null;

function loadLibrary() {
  if (window.Chart) return Promise.resolve(window.Chart);
  library ||= new Promise((resolve, reject) => {
    const script = el('script', { src: '/vendor/chart.js' });
    script.onload = () => resolve(window.Chart);
    script.onerror = () => { library = null; reject(new Error('The chart could not be loaded.')); };
    document.head.append(script);
  });
  return library;
}

const cssColour = name => getComputedStyle(document.documentElement).getPropertyValue(name).trim();

const withAlpha = (hex, alpha) => {
  const value = hex.replace('#', '');
  const [r, g, b] = [0, 2, 4].map(start => parseInt(value.slice(start, start + 2), 16));
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
};

function colours(spec = {}) {
  return {
    series: cssColour(spec.colourVar || '--accent'),
    surface: cssColour('--surface'),
    text: cssColour('--text'),
    muted: cssColour('--muted'),
    line: cssColour('--line'),
    warn: cssColour('--warn'),
    bad: cssColour('--bad'),
  };
}

const FONT = '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif';
const Y_AXIS_WIDTH = 44;   // the same on every chart, so stacked charts line up

// What each chart's own drawing code needs, kept beside the canvas. Chart.js treats functions
// and objects inside its options as settings to resolve, so these stay out of them.
const extras = new WeakMap();
const extraOf = chart => extras.get(chart.canvas) || {};

// ── Drawn on top of Chart.js ────────────────────────────────────────────────

// Horizontal zones behind the data, such as the yellow and red ranges of the load ratio.
const zones = {
  id: 'zones',
  beforeDatasetsDraw(chart) {
    const { bands } = extraOf(chart);
    if (!bands) return;
    const { ctx, chartArea: { left, right, top, bottom }, scales: { y } } = chart;
    ctx.save();
    for (const band of bands) {
      const upper = Math.max(top, Math.min(bottom, band.to === null ? top : y.getPixelForValue(band.to)));
      const lower = Math.max(top, Math.min(bottom, y.getPixelForValue(band.from)));
      if (lower - upper < 1) continue;
      ctx.fillStyle = band.fill;
      ctx.fillRect(left, upper, right - left, lower - upper);
    }
    ctx.restore();
  },
};

// Dashed lines across the chart at reference values, each with its name and number written on
// it, at the right-hand end unless `align` says left.
const referenceLines = {
  id: 'referenceLines',
  afterDatasetsDraw(chart) {
    const { lines, c } = extraOf(chart);
    if (!lines || lines.length === 0) return;
    const { ctx, chartArea: { left, right, top, bottom }, scales: { y } } = chart;
    ctx.save();
    for (const line of lines) {
      const at = y.getPixelForValue(line.value);
      if (at < top - 1 || at > bottom + 1) continue;
      ctx.strokeStyle = c.muted;
      ctx.lineWidth = 1.5;
      ctx.setLineDash([5, 4]);
      ctx.beginPath();
      ctx.moveTo(left, at);
      ctx.lineTo(right, at);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.font = `600 11px ${FONT}`;
      ctx.textAlign = line.align === 'left' ? 'left' : 'right';
      ctx.textBaseline = line.below ? 'top' : 'bottom';
      const x = line.align === 'left' ? left + 2 : right - 2;
      const textAt = line.below ? at + 4 : at - 3;
      ctx.lineJoin = 'round';
      ctx.lineWidth = 4;
      ctx.strokeStyle = c.surface;
      ctx.strokeText(line.label, x, textAt);   // a halo, so the label reads over the data
      ctx.fillStyle = c.muted;
      ctx.fillText(line.label, x, textAt);
    }
    ctx.restore();
  },
};

const ring = (ctx, x, y, colour, surface, radius = 4.5) => {
  ctx.beginPath();
  ctx.arc(x, y, radius, 0, Math.PI * 2);
  ctx.fillStyle = colour;
  ctx.fill();
  ctx.lineWidth = 2;
  ctx.strokeStyle = surface;
  ctx.stroke();
};

// The selected entry. `mark` says how it is shown:
//   'line'    a hairline at that index, with a ringed point where each marked line crosses it
//   'column'  a quiet block behind that bar
//   'point'   a hairline and a ring on that dot
//   'pair'    a hairline and a ring on each of the two lines at that run
//   'span'    a quiet block across that lap's stretch of the axis
// With nothing selected, charts that ask for it ring their latest point.
const selection = {
  id: 'selection',
  beforeDatasetsDraw(chart) {
    const { mark, c, spans } = extraOf(chart);
    const index = chart.$selected;
    if (index === null || index === undefined || (mark !== 'column' && mark !== 'span')) return;
    const { ctx, chartArea: { top, bottom }, scales: { x } } = chart;
    let from;
    let to;
    if (mark === 'span') {
      if (!spans[index]) return;
      from = x.getPixelForValue(spans[index][0]);
      to = x.getPixelForValue(spans[index][1]);
    } else {
      const step = chart.data.labels.length > 1 ? Math.abs(x.getPixelForValue(1) - x.getPixelForValue(0)) : x.width;
      from = x.getPixelForValue(index) - step / 2;
      to = from + step;
    }
    ctx.save();
    ctx.fillStyle = withAlpha(c.muted, 0.16);
    ctx.fillRect(from, top, to - from, bottom - top);
    ctx.restore();
  },
  afterDatasetsDraw(chart) {
    const { mark, c, latest, points } = extraOf(chart);
    const { ctx, chartArea: { top, bottom }, scales: { x, y } } = chart;
    const index = chart.$selected;
    ctx.save();
    if (index === null || index === undefined) {
      if (mark === 'line' && latest !== undefined && latest >= 0) {
        chart.data.datasets.forEach(dataset => {
          if (dataset.$marked && dataset.data[latest] !== null) ring(ctx, x.getPixelForValue(latest), y.getPixelForValue(dataset.data[latest]), dataset.borderColor, c.surface);
        });
      }
      ctx.restore();
      return;
    }
    if (mark === 'line' || mark === 'point' || mark === 'pair') {
      const at = mark === 'line' ? x.getPixelForValue(index) : x.getPixelForValue(points[index].x);
      ctx.strokeStyle = c.muted;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(at, top);
      ctx.lineTo(at, bottom);
      ctx.stroke();
      if (mark === 'point') ring(ctx, at, y.getPixelForValue(points[index].y), points[index].colour || c.series, c.surface, 6);
      else if (mark === 'pair') for (const [value, colour] of points[index].ys) ring(ctx, at, y.getPixelForValue(value), colour, c.surface, 6);
      else {
        chart.data.datasets.forEach(dataset => {
          const value = dataset.data[index];
          if (dataset.$marked && value !== null && value !== undefined) ring(ctx, at, y.getPixelForValue(value), dataset.borderColor, c.surface);
        });
      }
    }
    ctx.restore();
  },
  // Moving the mouse off a chart clears the selection. A finger is different: lifting it sends
  // a "mouse left" of its own straight away, and the selection should stay until the next touch
  // somewhere else.
  afterEvent(chart, args) {
    const { group } = extraOf(chart);
    const { type } = args.event;
    const native = args.event.native ? args.event.native.type : '';   // Chart.js renames touch events
    if (native === 'touchstart' || native === 'touchmove') chart.$touchedAt = Date.now();
    if (group && type === 'mouseout' && !(chart.$touchedAt && Date.now() - chart.$touchedAt < 1500)) group.select(null);
  },
};

// ── Keeping charts alive ────────────────────────────────────────────────────

const live = new Set();

// Draws a chart once its canvas is on the page and the library has loaded. `build` returns
// { config, extra } and is called again when the device switches between light and dark,
// because the colours are chosen separately for each.
function mount(canvas, build, { status, member = null, failText }) {
  (async () => {
    try {
      const Chart = await loadLibrary();
      for (let frame = 0; frame < 120 && !canvas.isConnected; frame += 1) {
        await new Promise(resolve => requestAnimationFrame(resolve));
      }
      if (!canvas.isConnected) return;
      for (const old of live) {
        if (!old.chart.canvas || !old.chart.canvas.isConnected) { old.chart.destroy(); live.delete(old); }
      }
      const make = () => {
        const { config, extra } = build();
        extras.set(canvas, extra);
        const chart = new Chart(canvas, config);
        if (member) {
          member.chart = chart;
          chart.$selected = member.spec.group.selected;
          if (chart.$selected !== null) chart.draw();
        }
        return chart;
      };
      live.add({ chart: make(), make });
      status.remove();
    } catch (err) {
      status.textContent = `${err.message} ${failText}`;
    }
  })();
}

window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => {
  for (const entry of [...live]) {
    const { canvas } = entry.chart;
    entry.chart.destroy();
    live.delete(entry);
    if (canvas && canvas.isConnected) live.add({ chart: entry.make(), make: entry.make });
  }
});

// Charts in one group show the same selection. `listen` is for anything else on the page that
// follows it, such as one readout shared by two charts.
export function chartGroup() {
  const members = new Set();
  const listeners = new Set();
  const group = {
    members,
    selected: null,
    listen(listener) { listeners.add(listener); },
    select(index) {
      if (index === group.selected) return;
      group.selected = index;
      for (const member of members) {
        // A chart that has been swapped off the page (a chooser picked another) is dropped.
        if (member.chart && !(member.chart.canvas && member.chart.canvas.isConnected)) { members.delete(member); continue; }
        if (member.readout) member.readout.replaceChildren(...[member.spec.readout(index)].flat().filter(Boolean));
        if (member.chart) {
          member.chart.$selected = index;
          member.chart.draw();
        }
      }
      for (const listener of listeners) listener(index);
    },
  };
  return group;
}

// The parts every chart figure has: an optional heading and readout, the plot, and a line of
// text that stands in while the chart loads or if it cannot.
function frame(spec, { size = '' } = {}) {
  const canvas = el('canvas', { role: 'img', ariaLabel: spec.summary });
  const status = el('p', { className: 'muted small chart-status' }, 'Loading chart…');
  const readout = spec.readout
    ? el('p', { className: `readout${spec.readoutLines === 1 ? ' one-line' : ''}`, ariaLive: 'off' }, ...[spec.readout(null)].flat().filter(Boolean))
    : null;
  const head = (spec.title || readout) && el('figcaption', { className: 'chart-head' },
    spec.title && el('h3', {}, spec.title, spec.unit && el('span', { className: 'muted unit' }, ` ${spec.unit}`)),
    readout);
  const figure = el('figure', { className: 'chart' }, head, el('div', { className: `chart-plot ${size}`.trim() }, canvas), status);
  return { canvas, status, readout, figure };
}

// Shared axis and behaviour settings.
const TOUCH_EVENTS = ['mousemove', 'mouseout', 'click', 'touchstart', 'touchmove'];
const quietPlugins = { legend: { display: false }, tooltip: { enabled: false } };

const xAxis = (c, more = {}) => ({
  grid: { display: false },
  border: { color: c.line },
  ...more,
  ticks: { color: c.muted, font: { size: 11 }, maxRotation: 0, ...(more.ticks || {}) },
});

const yAxis = (c, spec, more = {}) => ({
  grace: '8%',
  grid: { color: c.line, lineWidth: 1 },
  border: { display: false },
  afterFit: scale => { scale.width = Y_AXIS_WIDTH; },
  ...more,
  ticks: {
    color: c.muted, font: { size: 11 }, maxTicksLimit: 5, stepSize: spec.stepSize,
    callback: value => spec.formatTick(value),
    ...(more.ticks || {}),
  },
});

// Which days get a label under a day-by-day chart: Mondays for a month, the 1st and 15th for
// a quarter, the 1st of every other month for a year.
export function dayTicks(days) {
  const shortDay = day => formatDay(day, { month: 'short', day: 'numeric' });
  return index => {
    const day = days[index];
    const date = Number(day.slice(8));
    if (days.length <= 31) return new Date(`${day}T00:00:00Z`).getUTCDay() === 1 ? shortDay(day) : null;
    if (days.length <= 100) return date === 1 ? shortDay(day) : (date === 15 ? '15' : null);
    return date === 1 && Number(day.slice(5, 7)) % 2 === 1 ? formatDay(day, { month: 'short' }) : null;
  };
}

const clampIndex = (value, length) => Math.max(0, Math.min(length - 1, Math.round(value)));

// ── A few named points ──────────────────────────────────────────────────────

function lineSettings(spec) {
  const c = colours(spec);
  const many = spec.values.length > 24;
  return {
    extra: { c, lines: spec.reference ? [spec.reference] : [] },
    config: {
      type: 'line',
      data: {
        labels: spec.labels,
        datasets: [{
          label: spec.name,
          data: spec.values,
          borderColor: c.series,
          borderWidth: 2,
          pointRadius: many ? 0 : 4,
          pointHoverRadius: 6,
          pointBackgroundColor: c.series,
          pointBorderColor: c.surface,
          pointBorderWidth: 2,
          pointHitRadius: 18,
          spanGaps: false,
          tension: 0,
        }],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        animation: false,
        interaction: { mode: 'index', intersect: false },
        layout: { padding: { top: 6, right: 4 } },
        scales: {
          x: xAxis(c, {
            // `tickEvery` labels every so-manieth point (the 30th, 60th, …) and no others.
            ticks: spec.tickEvery
              ? { autoSkip: false, callback: (value, index) => ((index + 1) % spec.tickEvery === 0 ? spec.labels[index] : null) }
              : { autoSkipPadding: 12 },
            title: spec.xTitle ? { display: true, text: spec.xTitle, color: c.muted, font: { size: 11 } } : undefined,
          }),
          y: yAxis(c, spec, { reverse: Boolean(spec.reverse) }),
        },
        plugins: {
          legend: { display: false },   // one series: the heading names it
          tooltip: {
            displayColors: false,
            backgroundColor: c.text,
            titleColor: c.surface,
            bodyColor: c.surface,
            padding: 10,
            callbacks: {
              title: items => spec.tooltipTitle(items[0].dataIndex),
              label: item => (item.parsed.y === null ? 'No value' : spec.formatValue(item.parsed.y)),
            },
          },
        },
      },
      plugins: [referenceLines],
    },
  };
}

// lineChart(spec) → a <figure> to place on the page.
//   spec: { name, labels, values, formatTick, formatValue, tooltipTitle, summary,
//           colourVar?, reverse?, xTitle?, tickEvery?, reference?: { value, label } }
// `summary` is the chart in one sentence, for screen readers; a table nearby has every value.
export function lineChart(spec) {
  const { canvas, status, figure } = frame({ summary: spec.summary });
  mount(canvas, () => lineSettings(spec), { status, failText: 'The table below has every value.' });
  return figure;
}

// ── A value day by day ──────────────────────────────────────────────────────

function trendSettings(spec) {
  const c = colours(spec);
  const hidden = { borderWidth: 0, pointRadius: 0, pointHoverRadius: 0 };
  const datasets = [];
  if (spec.low && spec.high) {
    datasets.push({ ...hidden, data: spec.low, fill: false });
    datasets.push({ ...hidden, data: spec.high, fill: '-1', backgroundColor: withAlpha(c.muted, 0.2) });   // the normal range
  }
  if (spec.values) {
    datasets.push({   // each day's reading, as a small quiet dot
      data: spec.values, showLine: false, pointRadius: spec.values.length > 120 ? 1 : 2, pointHoverRadius: 0,
      pointBackgroundColor: withAlpha(c.muted, 0.75), pointBorderWidth: 0,
    });
  }
  // `dots` draws a marker at every value, for a line with gaps: a value with a gap on both
  // sides would otherwise not be drawn at all.
  const few = spec.days.length <= 30;
  const dots = spec.dots
    ? { pointRadius: few ? 4 : 2.5, pointBackgroundColor: c.series, pointBorderColor: c.surface, pointBorderWidth: few ? 2 : 0 }
    : { pointRadius: 0 };
  for (const line of spec.lines) {
    datasets.push({
      data: line.values, borderColor: line.quiet ? c.muted : c.series, borderWidth: line.quiet ? 1.5 : 2,
      borderDash: line.quiet ? [5, 4] : [], ...(line.quiet ? { pointRadius: 0 } : dots), pointHoverRadius: 0, tension: 0, spanGaps: false, $marked: true,
    });
  }
  const range = spec.min === undefined ? {} : { grace: 0, min: spec.min, max: spec.max };
  return {
    extra: { c, mark: 'line', group: spec.group, lines: spec.reference ? [spec.reference] : [] },
    config: {
      type: 'line',
      data: { labels: spec.days, datasets },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        animation: false,
        events: TOUCH_EVENTS,
        onHover(event, unused, chart) {
          if (event.x === null || event.type === 'mouseout') return;
          spec.group.select(clampIndex(chart.scales.x.getValueForPixel(event.x), spec.days.length));
        },
        layout: { padding: { top: 6, right: 6 } },
        scales: {
          x: xAxis(c, { ticks: { autoSkip: false, callback: (value, index) => spec.tickLabel(index) } }),
          y: yAxis(c, spec, range),
        },
        plugins: { ...quietPlugins, filler: { propagate: false } },
      },
      plugins: [referenceLines, selection],
    },
  };
}

// trendChart(spec) → a <figure> with a heading, a readout and the chart.
//   spec: { title, unit, days, values?, low?, high?, lines: [{ values, quiet? }], group,
//           formatTick, tickLabel(index), readout(index | null), summary, stepSize?, colourVar?,
//           reference?: { value, label }, min?, max?, dots?, size? }
// `days` can be any evenly spaced entries (weeks, for one); `reference` is a dashed line
// across the chart with its name written on it.
export function trendChart(spec) {
  const { canvas, status, readout, figure } = frame(spec, { size: spec.size ?? 'short' });
  const member = { spec, readout, chart: null };
  spec.group.members.add(member);
  mount(canvas, () => trendSettings(spec), { status, member, failText: 'The figures above the chart still show the latest values.' });
  return figure;
}

// ── The load ratio over its zones ───────────────────────────────────────────

function ratioSettings(spec) {
  const c = colours(spec);
  const known = spec.values.filter(value => value !== null);
  const top = Math.max(spec.red + 0.25, ...known) + 0.05;
  const bottom = Math.min(0.6, ...known) - 0.05;
  let latest = spec.values.length - 1;
  while (latest >= 0 && spec.values[latest] === null) latest -= 1;
  return {
    extra: {
      c, mark: 'line', group: spec.group, latest,
      bands: [
        { from: spec.yellow, to: spec.red, fill: withAlpha(c.warn, 0.14) },
        { from: spec.red, to: null, fill: withAlpha(c.bad, 0.14) },
      ],
      lines: [
        { value: spec.red, label: `Red above ${spec.red}`, align: 'left' },
        { value: spec.yellow, label: `Yellow above ${spec.yellow}`, align: 'left', below: true },
      ],
    },
    config: {
      type: 'line',
      data: {
        labels: spec.days,
        datasets: [{
          data: spec.values, borderColor: c.series, borderWidth: spec.values.length > 200 ? 1.5 : 2, pointRadius: 0, pointHoverRadius: 0,
          tension: 0, spanGaps: false, $marked: true,
        }],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        animation: false,
        events: TOUCH_EVENTS,
        onHover(event, unused, chart) {
          if (event.x === null || event.type === 'mouseout') return;
          spec.group.select(clampIndex(chart.scales.x.getValueForPixel(event.x), spec.days.length));
        },
        layout: { padding: { top: 6, right: 8 } },
        scales: {
          x: xAxis(c, { ticks: { autoSkip: false, callback: (value, index) => spec.tickLabel(index) } }),
          y: yAxis(c, { formatTick: value => value.toFixed(1) }, {
            grace: 0, min: Math.floor(bottom * 10) / 10, max: Math.ceil(top * 10) / 10,
            afterBuildTicks: axis => { axis.ticks = [0.5, 1, 1.5, 2, 2.5, 3].filter(value => value >= axis.min && value <= axis.max).map(value => ({ value })); },
          }),
        },
        plugins: quietPlugins,
      },
      plugins: [zones, referenceLines, selection],
    },
  };
}

// ratioChart(spec) → a <figure>. The yellow and red zones are shaded and named on the chart.
//   spec: { title?, unit?, days, values, yellow, red, group, tickLabel(index), readout(index | null),
//           summary, size? }
export function ratioChart(spec) {
  const { canvas, status, readout, figure } = frame(spec, { size: spec.size || 'short' });
  const member = { spec, readout, chart: null };
  spec.group.members.add(member);
  mount(canvas, () => ratioSettings(spec), { status, member, failText: 'The line above still gives the latest ratio.' });
  return figure;
}

// ── Weekly totals in parts ──────────────────────────────────────────────────

function stackedSettings(spec) {
  const c = colours(spec);
  const count = spec.labels.length;
  const isTop = (seriesIndex, index) => !spec.series.slice(seriesIndex + 1).some(series => series.values[index] > 0);
  const datasets = spec.series.map((series, seriesIndex) => {
    const colour = cssColour(series.colourVar);
    return {
      type: 'bar',
      label: series.name,
      data: series.values,
      order: 1,
      // The entry still filling up (this week so far) is drawn lighter.
      backgroundColor: context => (context.dataIndex === spec.partial ? withAlpha(colour, 0.5) : colour),
      // A gap in the card's own colour between the parts of one bar.
      borderColor: c.surface,
      borderWidth: context => (isTop(seriesIndex, context.dataIndex) ? 0 : { top: 2, right: 0, bottom: 0, left: 0 }),
      borderRadius: 4,   // Chart.js rounds only the end of each whole bar
      maxBarThickness: 24,
      categoryPercentage: 1,
      barPercentage: count > 30 ? 0.72 : 0.8,
    };
  });
  if (spec.line) {
    datasets.push({
      type: 'line', label: spec.line.name, data: spec.line.values, order: 0,
      borderColor: c.text, borderWidth: 2, pointRadius: 0, pointHoverRadius: 0, tension: 0, spanGaps: false,
    });
  }
  return {
    extra: { c, mark: 'column', group: spec.group },
    config: {
      type: 'bar',
      data: { labels: spec.labels, datasets },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        animation: false,
        events: TOUCH_EVENTS,
        onHover(event, unused, chart) {
          if (event.x === null || event.type === 'mouseout') return;
          spec.group.select(clampIndex(chart.scales.x.getValueForPixel(event.x), count));
        },
        layout: { padding: { top: 6, right: 6 } },
        scales: {
          x: xAxis(c, { stacked: true, ticks: { autoSkip: false, callback: (value, index) => spec.tickLabel(index) } }),
          y: yAxis(c, spec, { stacked: true, beginAtZero: true, grace: '5%' }),
        },
        plugins: quietPlugins,
      },
      plugins: [selection],
    },
  };
}

// stackedBars(spec) → a <figure>. Bars grow from zero; each part keeps its series' colour.
//   spec: { title?, unit?, labels, series: [{ name, colourVar, values }], line?: { name, values },
//           partial?: index, group, formatTick, stepSize?, tickLabel(index), readout(index | null), summary }
export function stackedBars(spec) {
  const { canvas, status, readout, figure } = frame(spec, { size: 'tall' });
  const member = { spec, readout, chart: null };
  spec.group.members.add(member);
  mount(canvas, () => stackedSettings(spec), { status, member, failText: 'The table below has every value.' });
  return figure;
}

// ── One dot per workout ─────────────────────────────────────────────────────

function scatterSettings(spec) {
  const c = colours(spec);
  const dense = spec.points.length > 60;
  // The axis hugs the dots: a zero baseline would squash every difference worth seeing.
  // A reference value (a target) is kept in view, however far the dots sit from it.
  const values = [...spec.points, ...spec.trend].map(point => point.y).concat(spec.reference ? [spec.reference.value] : []);
  const low = Math.min(...values);
  const high = Math.max(...values);
  const pad = Math.max((high - low) * 0.12, high * 0.02);
  // Dots of a second kind (`other: true`) are triangles in their own colour.
  const otherColour = spec.otherColourVar ? cssColour(spec.otherColourVar) : c.series;
  const colourOf = point => (point.other ? otherColour : c.series);
  const radius = dense ? 3.5 : 4.5;
  return {
    extra: {
      c, mark: 'point', group: spec.group, lines: spec.reference ? [spec.reference] : [],
      points: spec.points.map(point => ({ ...point, colour: colourOf(point) })),
    },
    config: {
      type: 'line',
      data: {
        datasets: [
          {   // the trend, on top
            data: spec.trend, order: 0, borderColor: c.series, borderWidth: 2, pointRadius: 0, pointHoverRadius: 0,
            tension: 0, spanGaps: false,
          },
          {   // each workout
            data: spec.points, order: 1, showLine: false,
            pointStyle: spec.points.map(point => (point.other ? 'triangle' : 'circle')),
            pointRadius: spec.points.map(point => (point.other ? radius + 1.5 : radius)),
            pointHoverRadius: spec.points.map(point => (point.other ? radius + 1.5 : radius)),
            pointBackgroundColor: spec.points.map(point => withAlpha(colourOf(point), 0.5)),
            pointBorderColor: spec.points.map(point => withAlpha(colourOf(point), 0.9)), pointBorderWidth: 1,
          },
        ],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        animation: false,
        parsing: false,
        events: TOUCH_EVENTS,
        onHover(event, unused, chart) {
          if (event.x === null || event.type === 'mouseout' || spec.points.length === 0) return;
          // The dot nearest the finger, counting sideways distance most.
          let nearest = 0;
          let best = Infinity;
          spec.points.forEach((point, index) => {
            const dx = chart.scales.x.getPixelForValue(point.x) - event.x;
            const dy = chart.scales.y.getPixelForValue(point.y) - event.y;
            const distance = dx * dx + (dy * dy) / 16;
            if (distance < best) { best = distance; nearest = index; }
          });
          spec.group.select(nearest);
        },
        layout: { padding: { top: 8, right: 8 } },
        scales: {
          x: xAxis(c, {
            type: 'linear', min: 0, max: spec.span - 1,
            afterBuildTicks: axis => { axis.ticks = spec.ticks.map(tick => ({ value: tick.at })); },
            ticks: { autoSkip: false, callback: value => spec.ticks.find(tick => tick.at === value)?.label ?? '' },
          }),
          y: yAxis(c, spec, { grace: 0, min: low - pad, max: high + pad, ticks: { includeBounds: false } }),
        },
        plugins: quietPlugins,
      },
      plugins: [referenceLines, selection],
    },
  };
}

// scatterTrend(spec) → a <figure>. `points` and `trend` are [{ x, y }] with x counted in days
// from the left edge; `span` is how many days the axis covers. A point with `other: true` is
// drawn as a triangle in `otherColourVar`.
//   spec: { title?, unit?, points, trend, span, ticks: [{ at, label }], group, colourVar,
//           otherColourVar?, reference?: { value, label }, formatTick, readout(pointIndex | null), summary }
export function scatterTrend(spec) {
  const { canvas, status, readout, figure } = frame(spec, { size: 'tall' });
  const member = { spec, readout, chart: null };
  spec.group.members.add(member);
  mount(canvas, () => scatterSettings(spec), { status, member, failText: 'The line above still gives the latest value.' });
  return figure;
}

// ── Two zones, run by run ───────────────────────────────────────────────────

const ZONE_COUNT = 6;

// A hairline at every zone edge. The zones are the same height, numbered at their middles.
const zoneEdges = {
  id: 'zoneEdges',
  beforeDatasetsDraw(chart) {
    const { c, zoneScale } = extraOf(chart);
    if (!zoneScale) return;
    const { ctx, chartArea: { left, right }, scales: { y } } = chart;
    ctx.save();
    ctx.strokeStyle = c.line;
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let edge = 2; edge <= ZONE_COUNT; edge += 1) {
      const at = Math.round(y.getPixelForValue(edge)) + 0.5;
      ctx.moveTo(left, at);
      ctx.lineTo(right, at);
    }
    ctx.stroke();
    ctx.restore();
  },
};

function zoneLinesSettings(spec) {
  const c = colours(spec);
  const dense = spec.points.length > 40;
  const line = (key, colour) => ({
    data: spec.points.map(point => ({ x: point.x, y: point[key] })),
    borderColor: colour, borderWidth: 2, tension: 0,
    clip: false,   // a run at the very top or bottom of the scale keeps its whole mark
    pointRadius: dense ? 2 : 4, pointHoverRadius: dense ? 2 : 4,
    pointBackgroundColor: colour, pointBorderColor: c.surface, pointBorderWidth: dense ? 0 : 1.5,
  });
  return {
    extra: {
      c, mark: 'pair', group: spec.group, zoneScale: true,
      points: spec.points.map(point => ({ x: point.x, ys: [[point.first, c.series], [point.second, c.text]] })),
    },
    config: {
      type: 'line',
      data: { datasets: [line('second', c.text), line('first', c.series)] },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        animation: false,
        parsing: false,
        events: TOUCH_EVENTS,
        onHover(event, unused, chart) {
          if (event.x === null || event.type === 'mouseout' || spec.points.length === 0) return;
          // The run nearest the finger, by date.
          let nearest = 0;
          let best = Infinity;
          spec.points.forEach((point, index) => {
            const distance = Math.abs(chart.scales.x.getPixelForValue(point.x) - event.x);
            if (distance < best) { best = distance; nearest = index; }
          });
          spec.group.select(nearest);
        },
        layout: { padding: { top: 8, right: 8 } },
        scales: {
          x: xAxis(c, {
            type: 'linear', min: 0, max: spec.span - 1,
            afterBuildTicks: axis => { axis.ticks = spec.ticks.map(tick => ({ value: tick.at })); },
            ticks: { autoSkip: false, callback: value => spec.ticks.find(tick => tick.at === value)?.label ?? '' },
          }),
          y: {
            type: 'linear', min: 1, max: ZONE_COUNT + 1,
            grid: { display: false },
            border: { display: false },
            afterFit: scale => { scale.width = Y_AXIS_WIDTH; },
            afterBuildTicks: scale => { scale.ticks = Array.from({ length: ZONE_COUNT }, (unused, zone) => ({ value: zone + 1.5 })); },
            ticks: { color: c.muted, font: { size: 11 }, autoSkip: false, callback: value => `Z${Math.floor(value)}` },
          },
        },
        plugins: quietPlugins,
      },
      plugins: [zoneEdges, selection],
    },
  };
}

// zoneLines(spec) → a <figure>: two lines on one scale of six equal zones, one mark per run
// on each. Where the lines sit apart, the two ways of reading the run disagreed.
//   spec: { points: [{ x, first, second }]   x in days from the left edge; first and second
//                                            from 1 to 7: the zone plus how far through it
//           span, ticks: [{ at, label }], group, colourVar (the first line; the second is
//           drawn in the text colour), readout(pointIndex | null), summary }
export function zoneLines(spec) {
  const { canvas, status, readout, figure } = frame(spec, { size: 'tall' });
  const member = { spec, readout, chart: null };
  spec.group.members.add(member);
  mount(canvas, () => zoneLinesSettings(spec), { status, member, failText: 'The table below still has every run.' });
  return figure;
}

// ── A value lap by lap, to scale ────────────────────────────────────────────

function lapSettings(spec) {
  const c = colours(spec);
  // Each lap is a level stretch from where it starts to where it ends.
  const steps = read => spec.laps.flatMap(lap => [{ x: lap.from, y: read(lap) }, { x: lap.to, y: read(lap) }]);
  const line = (data, colour) => ({ data, borderColor: colour, borderWidth: 2, pointRadius: 0, pointHoverRadius: 0, tension: 0, spanGaps: false });
  const datasets = [line(steps(lap => lap.value), c.series)];
  // A second measure in the same unit (effort pace beside pace), drawn in the text colour so
  // the two are told apart by more than hue. The page shows the key.
  if (spec.laps.some(lap => lap.second !== null && lap.second !== undefined)) {
    datasets.unshift(line(steps(lap => lap.second ?? null), c.text));
  }
  const end = spec.laps[spec.laps.length - 1].to;
  return {
    extra: {
      c, mark: 'span', group: spec.group, spans: spec.laps.map(lap => [lap.from, lap.to]),
      lines: spec.reference ? [spec.reference] : [],
    },
    config: {
      type: 'line',
      data: { datasets },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        animation: false,
        parsing: false,
        events: TOUCH_EVENTS,
        onHover(event, unused, chart) {
          if (event.x === null || event.type === 'mouseout') return;
          const at = chart.scales.x.getValueForPixel(event.x);
          let index = spec.laps.findIndex(lap => at >= lap.from && at < lap.to);
          if (index < 0) index = at < spec.laps[0].from ? 0 : spec.laps.length - 1;
          spec.group.select(index);
        },
        layout: { padding: { top: 6, right: 8 } },
        scales: {
          x: xAxis(c, {
            type: 'linear', min: 0, max: end,
            ticks: { maxTicksLimit: 7, includeBounds: false, callback: value => spec.formatX(value) },
            title: spec.xTitle ? { display: true, text: spec.xTitle, color: c.muted, font: { size: 11 } } : undefined,
          }),
          y: yAxis(c, spec, { reverse: Boolean(spec.reverse), grace: '12%' }),
        },
        plugins: quietPlugins,
      },
      plugins: [referenceLines, selection],
    },
  };
}

// lapProfile(spec) → a <figure>. Laps are drawn as wide as they were long, so a short fast
// repeat and a long recovery look like what they were.
//   spec: { title, unit, laps: [{ from, to, value | null, second? }], group, colourVar, reverse?,
//           formatTick, formatX, xTitle?, reference?: { value, label }, summary }
// `second` is another measure in the same unit, drawn as a second line on the same axis.
export function lapProfile(spec) {
  const { canvas, status, figure } = frame(spec, { size: 'short' });
  const member = { spec, readout: null, chart: null };
  spec.group.members.add(member);
  mount(canvas, () => lapSettings(spec), { status, member, failText: 'The table below has every value.' });
  return figure;
}
