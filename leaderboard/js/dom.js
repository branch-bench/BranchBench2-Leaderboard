/* Shared helpers for the leaderboard page: DOM building, number formats, design tokens, tables and the
   small controls every board reuses. The page loads plain scripts in order (dom, details, scenes, micro,
   macro, matrix, insights, analysis, app). They share one global scope and, unlike ES modules, still run from a file:// preview. */
const el = id => document.getElementById(id);
function node(tag, className = '', text) {
    const element = document.createElement(tag);
    element.className = className;
    if (text !== undefined) element.textContent = text;
    return element;
}
function svgNode(tag, attributes = {}, text) {
    const element = document.createElementNS('http://www.w3.org/2000/svg', tag);
    for (const [key, value] of Object.entries(attributes)) element.setAttribute(key, String(value));
    if (text !== undefined) element.textContent = text;
    return element;
}

// One number format for every viewer: a locale must never turn 1,000 rows into "1.000".
const fmt = n => n.toLocaleString('en-US');
const plural = (n, word, many = `${word}s`) => `${fmt(n)} ${n === 1 ? word : many}`;
const seconds = value => value === null ? 'Failed' : `${value.toLocaleString('en-US', {minimumFractionDigits: 3, maximumFractionDigits: 6, useGrouping: false})}s`;
const ordinal = n => `${n}${n % 100 >= 11 && n % 100 <= 13 ? 'th' : ['th', 'st', 'nd', 'rd'][n % 10] || 'th'}`;
const gib = (bytes, digits) => typeof bytes === 'number' ? `${(bytes / 2 ** 30).toFixed(digits)} GiB` : null;
const uniq = values => [...new Set(values)].sort((a, b) => a.localeCompare(b, undefined, {numeric: true}));
const PROFILE_LABELS = {
    local_single_host: 'Single host',
    economic_single_vm: 'Economic single-VM',
    paper_separated_vms: 'Separate driver and server VMs',
};

// Colors are defined once, as tokens in styles.css. Code that paints pixels itself (the Canvas scenes) reads them from there.
const tokenCache = new Map();
function token(name) {
    if (!tokenCache.has(name)) tokenCache.set(name, getComputedStyle(document.documentElement).getPropertyValue(name).trim());
    return tokenCache.get(name);
}

const ICON = {
    check: ['M3.5 8.4l3 3 6-6.6'], chevron: ['M6 3.5L10.5 8 6 12.5'],
    sortable: ['M5 6.5L8 3.5l3 3', 'M5 9.5l3 3 3-3'], up: ['M8 12.5v-9', 'M4.5 7L8 3.5 11.5 7'], down: ['M8 3.5v9', 'M4.5 9L8 12.5 11.5 9'],
    macro: ['M4.5 5v6', 'M4.5 8h4a2.5 2.5 0 0 0 2.5-2.5V5', 'M4.5 3.5a1.75 1.75 0 1 0 0 3.5a1.75 1.75 0 1 0 0-3.5', 'M4.5 9a1.75 1.75 0 1 0 0 3.5a1.75 1.75 0 1 0 0-3.5', 'M11 3.5a1.75 1.75 0 1 0 0 3.5a1.75 1.75 0 1 0 0-3.5'],
    micro: ['M8.8 2L3.8 8.8h3.9l-.5 5.2l5-6.8H8.3L8.8 2Z'],
};
function icon(paths, className = 'icon') {
    const svg = svgNode('svg', {class: className, viewBox: '0 0 16 16', 'aria-hidden': 'true', focusable: 'false'});
    for (const d of paths) svg.append(svgNode('path', {d}));
    return svg;
}
function bestMark(text = 'Fastest') {
    const mark = node('span', 'best-mark'); mark.setAttribute('role', 'img'); mark.setAttribute('aria-label', text);
    mark.append(icon(ICON.check));
    return mark;
}
// Raw durations use a zero-based linear scale. Exact values remain beside the bars.
function durationBar(time, maximum) {
    const track = node('span', 'duration-track'), fill = node('span', 'duration-fill');
    track.setAttribute('aria-hidden', 'true');
    fill.style.width = `${(time / maximum * 100).toFixed(3)}%`;
    track.append(fill);
    return track;
}
// Meta lines wrap between items, never inside one: a date or a machine name stays whole, and a line never ends on a separator.
function parts(items, className = '') {
    const line = node('span', className);
    items.filter(Boolean).forEach((text, i) => { if (i) line.append(' '); line.append(node('span', 'nowrap', i ? `· ${text}` : text)); });
    return line;
}
// D3 maps each comparable row or column to ColorBrewer Blues. Missing results have no tint.
const compared = times => times.filter(t => t !== null).length >= 2;
function heatScale(times) {
    if (!compared(times)) return null;
    const domain = BBUI.extent(times);
    return BBUI.scaleQuantize(domain, domain[0] === domain[1] ? [5] : [5, 4, 3, 2, 1]);
}
function shade(cell, scale, value) {
    cell.classList.add('heat');
    const level = scale(value);
    cell.setAttribute('data-heat', String(level));
    cell.style.setProperty('--cell-fill', BBUI.heatColors[level - 1]);
}
// The key to the five performance tints, shown beside each comparison.
function heatKey(label, dimension) {
    const key = node('span', 'heat-key'); key.setAttribute('role', 'img'); key.setAttribute('aria-label', label);
    const ramp = node('span', 'heat-ramp');
    ramp.setAttribute('aria-hidden', 'true');
    for (const level of [1, 2, 3, 4, 5]) {
        const sample = node('span', 'heat');
        sample.setAttribute('data-heat', String(level));
        ramp.append(sample);
    }
    key.append(node('span', 'heat-scope', `Per ${dimension}`), node('span', '', 'Slower'), ramp, node('span', '', 'Faster'));
    return key;
}

// Tables: an accessible name, one row of column headings, and a body to fill.
function colHead(content, className = '') { const th = node('th', className); th.scope = 'col'; th.append(content); return th; }
function rowHead(content, className = '') { const th = node('th', className); th.scope = 'row'; th.append(...[content].flat()); return th; }
function dataTable(className, label, headings) {
    const table = node('table', className); table.setAttribute('aria-label', label);
    const head = table.createTHead().insertRow();
    head.append(...headings.map(h => typeof h === 'string' ? colHead(h) : h));
    return {table, head, body: table.createTBody()};
}
// A wide table scrolls inside its own region; its hint shows only while the region overflows.
let scrollers = [];
function scrolling(table, hintText = 'Scroll sideways to see every column.') {
    const box = node('div', 'scroll'); box.tabIndex = -1; box.setAttribute('role', 'region');
    box.setAttribute('aria-label', table.getAttribute('aria-label')); box.append(table);
    const hint = node('p', 'scroll-hint', hintText); hint.hidden = true; scrollers.push([box, hint]);
    const wrap = node('div', 'scroll-wrap'); wrap.append(box, hint);
    return wrap;
}
// Only a region that actually scrolls is a tab stop, so a keyboard can scroll it without visiting every table that fits.
// A region left behind by a closed dialog's body is dropped rather than kept alive.
function syncScrollHints() {  // every width is read before any hint is written, so the check costs one layout
    scrollers = scrollers.filter(([box]) => box.isConnected !== false);
    const overflowing = scrollers.map(([box]) => box.scrollWidth > box.clientWidth);
    scrollers.forEach(([box, hint], i) => { hint.hidden = !overflowing[i]; box.tabIndex = overflowing[i] ? 0 : -1; });
}

// Filter menus stay beside their trigger, but shift inward when the viewport edge is closer than the menu width.
function fitChipMenu(chip) {
    if (!chip.open) return;
    const menu = chip.querySelector('.chip-menu'), left = chip.getBoundingClientRect().left, width = menu.getBoundingClientRect().width;
    menu.style.setProperty('--menu-left', `${Math.max(16 - left, Math.min(0, window.innerWidth - 16 - left - width))}px`);
}
function wireChips(chips) {
    for (const chip of chips) chip.addEventListener('toggle', () => {
        if (!chip.open) return;
        for (const other of chips) if (other !== chip) other.open = false;
        fitChipMenu(chip);
    });
    document.addEventListener('click', event => { for (const chip of chips) if (chip.open && !chip.contains(event.target)) chip.open = false; });
    document.addEventListener('keydown', event => { if (event.key === 'Escape') for (const chip of chips) if (chip.open) { chip.open = false; chip.querySelector('summary').focus(); } });
    window.addEventListener('resize', () => chips.forEach(fitChipMenu));
}

// Controls change state, re-render and keep focus on the control the viewer used.
function selector(text, active, onclick, id) {
    const button = node('button', 'selector' + (active ? ' selector-active' : ''), text);
    button.type = 'button'; button.id = id; button.setAttribute('aria-pressed', String(active));
    button.addEventListener('click', () => { onclick(); render(); el(id).focus(); });
    return button;
}
function choice(container, options, key, after) {
    container.replaceChildren(...Object.entries(options).map(([k, title]) => selector(title, state[key] === k, () => { state[key] = k; if (after) after(); }, `choice-${key}-${k}`)));
}
// A sortable column, as in any data table: the whole header sorts, fastest first; sorting the sorted column again flips
// the order. A neutral icon marks every sortable header until it is the sorted one. The label stays within two lines.
function sortHeader(text, active, descending, sort, id) {
    const button = node('button', 'sort-button'); button.type = 'button'; button.id = id; button.title = text;
    button.append(node('span', 'sort-label', text), icon(active ? (descending ? ICON.down : ICON.up) : ICON.sortable, 'icon sort-icon'));
    button.setAttribute('aria-label', active ? `${text}, sorted ${descending ? 'slowest' : 'fastest'} first; sort ${descending ? 'fastest' : 'slowest'} first` : `Sort by ${text}, fastest first`);
    button.addEventListener('click', () => { sort(active && !descending); render(); el(id).focus(); });
    const th = colHead(button, 'sort-col' + (active ? ' sorted' : ''));
    if (active) th.setAttribute('aria-sort', descending ? 'descending' : 'ascending');
    return th;
}
// The rows a sort shows: those with a value in the sorted order, either way round, then those without one.
const sortedRows = (ranked, rest, descending) => [...(descending ? [...ranked].reverse() : ranked), ...rest];
// Tied values share a rank and the next rank skips, as in a competition.
function ranksOf(sorted, key, value) {
    const rank = new Map();
    sorted.forEach((x, i) => rank.set(x[key], i && sorted[i - 1][value] === x[value] ? rank.get(sorted[i - 1][key]) : i + 1));
    return rank;
}

const systemSlug = e => e.system.toLowerCase().replace(/\s+/g, '-');
const slug = (...words) => words.map(w => encodeURIComponent(w)).join(':');  // a stable id from a row's identity; distinct identities never share one
// A shared marker shape keeps chart legends and plots readable without category hues.
function seriesShape(e) {
    const entries = [...data, ...(typeof macroCampaigns === 'undefined' ? [] : macroCampaigns)];
    return ['circle', 'square', 'diamond', 'triangle'][Math.max(0, entries.indexOf(e)) % 4];
}
function systemIcon(e) {
    const mark = node('span', 'system-icon', e.system.slice(0, 1));
    mark.setAttribute('data-system', systemSlug(e)); mark.setAttribute('aria-hidden', 'true');
    return mark;
}
const HOSTING = {no: 'Self-hosted', yes: 'Managed service'};
function hostingBadge(e) {
    const hosted = e && e.hosted === 'yes' ? 'yes' : 'no';
    const badge = node('span', 'hosting-badge', HOSTING[hosted]);
    badge.setAttribute('data-hosted', hosted);
    return badge;
}
function specBadge(e) {
    const env = e && e.environment || {};
    const spec = e && e.hosted === 'yes' ? e.region || null
        : [typeof env.cpus === 'number' ? `${env.cpus} logical CPUs` : null, gib(env.memory_bytes, 0)].filter(Boolean).join(' · ') || null;  // the machine is on the meta line already
    return spec ? node('span', 'spec-badge', spec) : null;
}
// The row header of every board: rank, mark, name, hosting & hardware badges, and one line of context. A board that never ranks passes rank false.
// The rank badge is drawn for the eye; a screen reader hears "Rank 2" or "Not ranked" before the name instead.
function systemHeader(rank, e, name, meta) {
    const text = node('span', 'system-text'), title = node('span', 'system-title'), identity = node('span', 'system-identity');
    if (rank !== false) {
        const badge = node('span', 'rank-number' + (rank === 1 ? ' rank-leader' : ''), rank ? String(rank) : '—'); badge.setAttribute('aria-hidden', 'true');
        identity.append(badge); text.append(node('span', 'sr-only', rank ? `Rank ${rank}, ` : 'Not ranked, '));
    }
    const spec = specBadge(e);
    title.append(node('span', 'system-name', name), hostingBadge(e), ...spec ? [spec] : []);
    text.append(title, parts(meta, 'system-meta'));
    identity.append(systemIcon(e), text);
    return rowHead(identity, 'system-cell');
}

// The final column opens the whole run. Individual measurement cells open their selected evidence.
function detailsButton(name, open, id) {
    const button = node('button', 'details-button', 'Details'); button.type = 'button'; button.id = id;
    button.setAttribute('aria-haspopup', 'dialog'); button.setAttribute('aria-label', `${name} details`);
    button.append(icon(ICON.chevron)); button.addEventListener('click', () => open(button));
    return button;
}
// Measured times on one scale, fastest first; the fastest is marked only when there is another time to beat. A system
// without a time is named after them with its outcome, never drawn as a bar.
function resultName(e, name) { const span = node('span', 'result-name'); span.title = name; span.append(systemIcon(e), node('span', '', name)); return span; }
function resultBars(label, timed, missing = [], nameOf = e => e.system) {
    const chart = node('div', 'duration-comparison'), list = node('ol', 'result-bars');
    const slowest = timed.length ? timed.at(-1).t : 0, comparison = timed.length >= 2, scaled = comparison && slowest > 0;
    list.setAttribute('aria-label', `${label}. Shorter duration is faster.`);
    if (scaled) {
        const axis = node('div', 'duration-axis'), scale = node('span', 'duration-scale');
        axis.setAttribute('aria-hidden', 'true');
        scale.append(node('span', '', seconds(0)), node('span', '', seconds(slowest)));
        axis.append(node('span', 'duration-instruction', 'Shorter is faster'), scale, node('span', 'duration-value-label', 'Time'), node('span'));
        chart.append(axis);
    }
    for (const {e, t} of timed) {
        const li = node('li'); li.append(resultName(e, nameOf(e)), scaled ? durationBar(t, slowest) : node('span'), node('span', 'metric-value', seconds(t)));
        if (comparison && t === timed[0].t) li.append(node('span', 'duration-fastest', 'Fastest'));
        list.append(li);
    }
    for (const {e, word} of missing) { const li = node('li'); li.append(resultName(e, nameOf(e)), node('span'), node('span', 'cell-missing', word)); list.append(li); }
    chart.append(list);
    return chart;
}
// A chart's legend names each configuration beside the same marker used in its plots.
function chartLegend(systems, nameOf = e => e.system) {
    const legend = node('div', 'chart-legend');
    for (const e of systems) { const item = node('span', 'chart-key'), dot = node('span', 'chart-swatch'); dot.setAttribute('data-shape', seriesShape(e)); dot.setAttribute('aria-hidden', 'true'); item.append(dot, node('span', '', nameOf(e))); legend.append(item); }
    return legend;
}
// A dot plot: a track per row and a dot per system on one horizontal axis, where `at(value)` is a position along it. Each
// system keeps one height within every row, so equal values stay apart. Gridlines, tracks and axis share one horizontal
// extent, so a percentage means the same value in each; the rows share whatever height the panel has.
function dotPlot(label, rows, systems, ticks, at) {
    const plot = node('div', 'dotplot'), grid = node('div', 'dotplot-grid'), axis = node('div', 'dotplot-axis');
    plot.setAttribute('role', 'img'); plot.setAttribute('aria-label', label);
    for (const t of ticks) {
        const line = node('span', t.ref ? 'dotplot-line dotplot-ref' : 'dotplot-line'), tick = node('span', 'dotplot-tick', t.text);
        line.style.left = tick.style.left = at(t.value); grid.append(line); axis.append(tick);
    }
    plot.append(grid);
    const n = systems.length, step = n > 1 ? Math.min(8, 12 / (n - 1)) : 0;
    for (const row of rows) {
        const line = node('div', 'dotplot-row'), track = node('span', 'dotplot-track');
        for (const d of row.dots) {
            const dot = node('span', 'dotplot-dot'); dot.title = d.title;
            dot.style.left = at(d.value); dot.style.top = `calc(50% + ${((systems.indexOf(d.e) - (n - 1) / 2) * step).toFixed(1)}px)`;
            dot.setAttribute('data-shape', seriesShape(d.e)); track.append(dot);
        }
        line.append(node('span', 'dotplot-label', row.label), track); plot.append(line);
    }
    plot.append(axis);
    return plot;
}
// A full-width measurement table precedes its paired comparison charts.
function breakdownSection(title, heading, note, table, charts) {
    const section = node('section', 'breakdown-group'), grid = node('div', 'breakdown'), matrix = node('figure', 'panel heatmap-panel'), caption = node('div', 'panel-head'), side = node('div', 'breakdown-side');
    if (title) section.append(node('h2', 'breakdown-title', title));
    caption.append(node('h3', '', heading), heatKey('Deeper shading is closer to the fastest time within each row', 'row'));
    matrix.append(caption, node('p', 'panel-note', note), scrolling(table, 'Scroll sideways to compare systems.'));
    side.append(...charts); grid.append(matrix, side); section.append(grid);
    return section;
}
// One entry of an explorer's picker: the definition's name with a secondary line under it.
function explorerOption(id, name, sub, ariaLabel, active, onclick) {
    const button = selector('', active, onclick, id); button.classList.add('explorer-option'); button.setAttribute('aria-label', ariaLabel);
    button.append(node('span', 'explorer-option-name', name), node('span', 'explorer-option-id', sub));
    return button;
}
// Records the build could not use, each with its reason. It keeps the viewer's open or closed choice across renders.
function excludedPanel(id, title, items, openByDefault = false) {
    const before = el(id), panel = node('details', 'disclosure excluded-panel'), summary = node('summary', '', title), list = node('ul', 'excluded-list');
    panel.id = id; panel.open = before ? before.open : openByDefault;
    summary.append(node('span', 'count-badge', String(items.length)));
    for (const {label, href, reason} of items) {
        const name = node(href ? 'a' : 'span', '', label); if (href) name.href = href;
        const item = node('li', 'excluded-item'); item.append(name, node('span', 'excluded-reason', reason)); list.append(item);
    }
    const content = node('div', 'disclosure-body'); content.append(list); panel.append(summary, content);
    return panel;
}
