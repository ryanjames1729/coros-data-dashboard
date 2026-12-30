// Line charts for the workout and recovery screens, drawn with Chart.js (served from this app
// at /vendor/chart.js and loaded the first time a chart is needed).
//
// One measure per chart: two measures on different scales get two charts that share the same
// horizontal axis, never two scales on one chart.
//
//   lineChart(spec)    one series against laps, with a tooltip (workout page)
//   trendChart(spec)   a value day by day with its 7-day average and normal range; charts in
//                      one chartGroup() share a selected day (recovery page)

import { el } from './api.js';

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

// A dashed line across the chart at a reference value, with its name and number written on it.
const referenceLine = {
  id: 'referenceLine',
  afterDatasetsDraw(chart, unused, options) {
    if (options.value === null || options.value === undefined) return;
    const { ctx, chartArea: { left, right }, scales: { y } } = chart;
    const at = y.getPixelForValue(options.value);
    ctx.save();
    ctx.strokeStyle = options.colour;
    ctx.lineWidth = 1.5;
    ctx.setLineDash([5, 4]);
    ctx.beginPath();
    ctx.moveTo(left, at);
    ctx.lineTo(right, at);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.font = '600 11px -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif';
    ctx.textAlign = 'right';
    ctx.textBaseline = 'bottom';
    ctx.lineJoin = 'round';
    ctx.lineWidth = 4;
    ctx.strokeStyle = options.surface;
    ctx.strokeText(options.label, right - 2, at - 3);   // a halo, so the label reads over the line
    ctx.fillStyle = options.colour;
    ctx.fillText(options.label, right - 2, at - 3);
    ctx.restore();
  },
};

const live = new Set();

function colours(spec) {
  return {
    series: cssColour(spec.colourVar || '--accent'),
    surface: cssColour('--surface'),
    text: cssColour('--text'),
    muted: cssColour('--muted'),
    line: cssColour('--line'),
  };
}

function settings(spec) {
  const c = colours(spec);
  const many = spec.values.length > 24;
  return {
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
        x: {
          grid: { display: false },
          border: { color: c.line },
          ticks: { color: c.muted, font: { size: 11 }, maxRotation: 0, autoSkipPadding: 12 },
          title: spec.xTitle ? { display: true, text: spec.xTitle, color: c.muted, font: { size: 11 } } : undefined,
        },
        y: {
          reverse: Boolean(spec.reverse),
          grace: '8%',
          grid: { color: c.line, lineWidth: 1 },
          border: { display: false },
          afterFit: scale => { scale.width = 44; },   // the same on every chart, so stacked charts line up
          ticks: { color: c.muted, font: { size: 11 }, maxTicksLimit: 5, callback: value => spec.formatTick(value) },
        },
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
        referenceLine: spec.reference
          ? { value: spec.reference.value, label: spec.reference.label, colour: c.muted, surface: c.surface }
          : { value: null },
      },
    },
    plugins: [referenceLine],
  };
}

// lineChart(spec) → a <figure> to place on the page. The chart is drawn once the figure is on
// the page and the library has loaded.
//   spec: { name, labels, values, formatTick, formatValue, tooltipTitle, summary,
//           colourVar?, reverse?, xTitle?, reference?: { value, label } }
// `summary` is the chart in one sentence, for screen readers; the lap table has every value.
export function lineChart(spec) {
  const canvas = el('canvas', { role: 'img', ariaLabel: spec.summary });
  const status = el('p', { className: 'muted small chart-status' }, 'Loading chart…');
  const figure = el('figure', { className: 'chart' }, el('div', { className: 'chart-plot' }, canvas), status);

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
      live.add({ chart: new Chart(canvas, settings(spec)), build: () => settings(spec) });
      status.remove();
    } catch (err) {
      status.textContent = `${err.message} The table below has every value.`;
    }
  })();

  return figure;
}

// Colours are chosen separately for light and dark, so charts are redrawn when the device
// switches between them.
window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => {
  for (const entry of [...live]) {
    const { canvas } = entry.chart;
    entry.chart.destroy();
    live.delete(entry);
    if (canvas && canvas.isConnected) {
      const chart = new window.Chart(canvas, entry.build());
      live.add({ chart, build: entry.build });
      if (entry.member) entry.member.chart = chart;
    }
  }
});

// ── Trends over time ────────────────────────────────────────────────────────

// Charts in one group show the same selected day: touching one marks that day on all of them
// and each chart's readout gives its value for it. With nothing selected, readouts show the
// latest day.
export function chartGroup() {
  const members = new Set();
  return {
    members,
    select(index) {
      for (const member of members) {
        member.readout.textContent = member.spec.readout(index);
        if (member.chart) {
          member.chart.$selected = index;
          member.chart.draw();
        }
      }
    },
  };
}

// A vertical hairline at the selected day, and a ringed point where each line crosses it.
const selectedDay = {
  id: 'selectedDay',
  afterDatasetsDraw(chart, unused, options) {
    const index = chart.$selected;
    if (index === null || index === undefined) return;
    const { ctx, chartArea: { top, bottom }, scales: { x, y } } = chart;
    const at = x.getPixelForValue(index);
    ctx.save();
    ctx.strokeStyle = options.colour;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(at, top);
    ctx.lineTo(at, bottom);
    ctx.stroke();
    chart.data.datasets.forEach(dataset => {
      const value = dataset.data[index];
      if (!dataset.$marked || value === null || value === undefined) return;
      ctx.beginPath();
      ctx.arc(at, y.getPixelForValue(value), 4, 0, Math.PI * 2);
      ctx.fillStyle = dataset.borderColor;
      ctx.fill();
      ctx.lineWidth = 2;
      ctx.strokeStyle = options.surface;
      ctx.stroke();
    });
    ctx.restore();
  },
  afterEvent(chart, args, options) {
    if (args.event.type === 'mouseout') options.group.select(null);
  },
};

const withAlpha = (hex, alpha) => {
  const value = hex.replace('#', '');
  const [r, g, b] = [0, 2, 4].map(start => parseInt(value.slice(start, start + 2), 16));
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
};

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
  for (const line of spec.lines) {
    datasets.push({
      data: line.values, borderColor: line.quiet ? c.muted : c.series, borderWidth: line.quiet ? 1.5 : 2,
      borderDash: line.quiet ? [5, 4] : [], pointRadius: 0, pointHoverRadius: 0, tension: 0, spanGaps: false, $marked: true,
    });
  }
  return {
    type: 'line',
    data: { labels: spec.days, datasets },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      animation: false,
      events: ['mousemove', 'mouseout', 'click', 'touchstart', 'touchmove'],
      onHover(event, unused, chart) {
        if (event.x === null || event.type === 'mouseout') return;
        const index = Math.round(chart.scales.x.getValueForPixel(event.x));
        spec.group.select(Math.max(0, Math.min(spec.days.length - 1, index)));
      },
      layout: { padding: { top: 6, right: 6 } },
      scales: {
        x: {
          grid: { display: false },
          border: { color: c.line },
          ticks: {
            color: c.muted, font: { size: 11 }, maxRotation: 0, autoSkip: false,
            callback: (value, index) => spec.tickLabel(index),
          },
        },
        y: {
          grace: '8%',
          grid: { color: c.line, lineWidth: 1 },
          border: { display: false },
          afterFit: scale => { scale.width = 44; },
          ticks: {
            color: c.muted, font: { size: 11 }, maxTicksLimit: 5, stepSize: spec.stepSize,
            callback: value => spec.formatTick(value),
          },
        },
      },
      plugins: {
        legend: { display: false },    // the page has one legend for all the charts
        tooltip: { enabled: false },   // the readout above the chart gives the values
        filler: { propagate: false },
        selectedDay: { colour: c.muted, surface: c.surface, group: spec.group },
      },
    },
    plugins: [selectedDay],
  };
}

// trendChart(spec) → a <figure> with a heading, a readout and the chart.
//   spec: { title, unit, days, values?, low?, high?, lines: [{ values, quiet? }], group,
//           formatTick, tickLabel(index), readout(index | null), summary, stepSize?, colourVar? }
export function trendChart(spec) {
  const canvas = el('canvas', { role: 'img', ariaLabel: spec.summary });
  const readout = el('p', { className: 'readout' }, spec.readout(null));
  const status = el('p', { className: 'muted small chart-status' }, 'Loading chart…');
  const member = { spec, readout, chart: null };
  spec.group.members.add(member);
  const figure = el('figure', { className: 'chart' },
    el('figcaption', { className: 'chart-head' },
      el('h3', {}, spec.title, spec.unit && el('span', { className: 'muted unit' }, ` ${spec.unit}`)),
      readout),
    el('div', { className: 'chart-plot short' }, canvas), status);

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
      member.chart = new Chart(canvas, trendSettings(spec));
      live.add({ chart: member.chart, build: () => trendSettings(spec), member });
      status.remove();
    } catch (err) {
      status.textContent = `${err.message} The figures above the chart still show the latest values.`;
    }
  })();

  return figure;
}
