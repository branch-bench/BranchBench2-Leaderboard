/* Charts consume the same filtered comparison groups as the matrix. No chart has its own result data. */
const insightView = {slide: 0, group: {}, metric: {}};
let insightGroups = [];

function selectInsightSlide(index, behavior = 'instant') {
    const track = el('insights-track'), slides = [...track.children], buttons = [...document.querySelectorAll('[data-insight-slide]')];
    insightView.slide = (index + slides.length) % slides.length;
    slides.forEach((slide, i) => { slide.inert = i !== insightView.slide; });
    buttons.forEach((button, i) => {
        if (i === insightView.slide) button.setAttribute('aria-current', 'true'); else button.removeAttribute('aria-current');
    });
    el('insights-position').textContent = `${insightView.slide + 1} of ${slides.length}`;
    if (track.clientWidth && Math.abs(track.scrollLeft - insightView.slide * track.clientWidth) > 1) track.scrollTo({left: insightView.slide * track.clientWidth, behavior});
}
function wireInsights() {
    const track = el('insights-track'), motion = window.matchMedia('(prefers-reduced-motion: reduce)');
    let settle, width = 0;
    const show = index => selectInsightSlide(index, motion.matches ? 'instant' : 'smooth');
    el('insights-previous').addEventListener('click', () => show(insightView.slide - 1));
    el('insights-next').addEventListener('click', () => show(insightView.slide + 1));
    document.querySelectorAll('[data-insight-slide]').forEach(button => button.addEventListener('click', () => show(Number(button.dataset.insightSlide))));
    track.addEventListener('keydown', event => {
        if (event.target !== track) return;
        const index = {ArrowLeft: insightView.slide - 1, ArrowRight: insightView.slide + 1, Home: 0, End: 2}[event.key];
        if (index !== undefined) { event.preventDefault(); show(index); }
    });
    track.addEventListener('scroll', () => {
        clearTimeout(settle);
        settle = setTimeout(() => { if (track.clientWidth) selectInsightSlide(Math.round(track.scrollLeft / track.clientWidth)); }, 160);
    }, {passive: true});
    new ResizeObserver(() => {
        if (!track.clientWidth || track.clientWidth === width) return;
        width = track.clientWidth; selectInsightSlide(insightView.slide);
        renderInsights(insightGroups);
    }).observe(track);
    for (const key of ['group', 'metric']) el(`insights-${key}`).addEventListener('change', event => {
        insightView[key][state.suite] = event.target.value;
        renderInsights(insightGroups);
        el(`insights-${key}`).tomselect.focus();
    });
    selectInsightSlide(0);
}

function insightOptions(select, choices, selected) {
    select.replaceChildren(...choices.map(([value, label]) => {
        const option = node('option', '', label); option.value = value; option.selected = value === selected; return option;
    }));
    select.value = selected || '';
    select.disabled = !choices.length;
    syncSelect(select);
}
const insightName = e => state.suite === 'macro' ? e.system : nameOf(e);
function insightOpen(e, opener, group, metric) {
    if (state.suite === 'macro') showCampaign(e, opener, metric ? {key: metric, label: workflow(metric).name} : null);
    else {
        const row = allRows.find(row => row.op === metric);
        showRun(e, opener, group.ctx, row ? {label: row.label, row} : null);
    }
}
function insightButton(e, kind, description, group, metric) {
    const button = node('button', 'insight-row'); button.type = 'button';
    button.id = slug('insight', state.suite, kind, e.campaign_id || e.run_id || e.source, e.system, e.machine);
    button.dataset.system = e.system;
    button.title = `${insightName(e)} · ${description}`;
    button.setAttribute('aria-label', `${insightName(e)}: ${description}. Open result evidence.`);
    button.setAttribute('aria-haspopup', 'dialog');
    button.addEventListener('click', () => insightOpen(e, button, group, metric));
    return button;
}
function insightLegend(parts) {
    const legend = node('div', 'insight-legend');
    parts.forEach(([name, className]) => {
        const item = node('span'), swatch = node('span', `insight-swatch ${className}`); swatch.setAttribute('aria-hidden', 'true');
        item.append(swatch, node('span', '', name)); legend.append(item);
    });
    return legend;
}
// Every duration bar starts at zero. Missing measurements keep their status and never become zero-length results.
function insightBars(plot, entries, group, metric, {kind, series = [['Time', 'insight-primary']], stacked = false, count = null} = {}) {
    const totals = entries.map(entry => stacked ? entry.values.reduce((sum, value) => sum + (value ?? 0), 0) : Math.max(0, ...entry.values.filter(value => value !== null)));
    const maximum = count ?? Math.max(0, ...totals), format = count === null ? seconds : value => String(value);
    if (series.length > 1) plot.append(insightLegend(series));
    const axis = node('div', 'insight-axis'); axis.setAttribute('aria-hidden', 'true');
    const range = node('span', 'insight-range'); range.append(node('span', '', '0'), node('span', '', format(maximum)));
    axis.append(node('span', '', 'System'), range, node('span', 'insight-unit', count !== null ? 'Correct' : stacked ? 'Total seconds' : 'Seconds'));
    const list = node('div', 'insight-bar-list');
    for (const entry of entries) {
        const description = entry.description || series.map(([name], i) => `${name}: ${entry.values[i] === null ? entry.missing || 'Not recorded' : format(entry.values[i])}`).join(', ');
        const button = insightButton(entry.e, kind, description, group, metric), lanes = node('span', stacked ? 'insight-stack' : 'insight-lanes');
        const values = node('span', 'insight-values'), label = node('span', 'insight-system', insightName(entry.e));
        entry.values.forEach((value, i) => {
            const lane = node('span', `insight-lane ${series[i][1]}`), fill = node('span', 'insight-fill');
            lane.setAttribute('aria-hidden', 'true'); fill.style.width = `${maximum && value !== null ? value / maximum * 100 : 0}%`;
            if (stacked) { lane.style.width = fill.style.width; fill.style.width = '100%'; }
            lane.append(fill); lanes.append(lane);
            if (!entry.summary) values.append(node('span', value === null ? 'insight-missing' : '', value === null ? entry.missing || 'Not recorded' : format(value)));
            button.dataset[`value${i}`] = value === null ? '' : String(value);
        });
        if (entry.summary) values.append(node('span', '', entry.summary));
        if (entry.fastest) values.append(node('small', '', 'Fastest'));
        button.append(label, lanes, values); list.append(button);
    }
    plot.append(axis, list);
}

function insightLogTicks(maximum) {
    const ticks = [1]; let decade = 1;
    while (ticks.at(-1) < maximum * 1.02) {
        for (const step of [2, 5, 10]) { ticks.push(decade * step); if (ticks.at(-1) >= maximum * 1.02) break; }
        decade *= 10;
    }
    const stride = Math.ceil((ticks.length - 1) / 4);
    return ticks.filter((_, i) => !i || i === ticks.length - 1 || i % stride === 0);
}
function insightTradeoffs(plot, group) {
    const allowed = new Set(group.rows), branch = new Map(group.ctx.scores.branch.scored.map(({e, score}) => [e, score]));
    const points = group.ctx.scores.data.scored.filter(({e, score}) => allowed.has(e) && branch.has(e) && Number.isFinite(score)).map(({e, score}) => ({e, x: branch.get(e), y: score}));
    if (!points.length) { plot.append(node('p', 'insight-empty', 'Complete first-query and reads & writes scores are needed. Missing scores are not drawn.')); return; }
    const width = Math.max(260, Math.min(900, plot.clientWidth || 600)), left = 58, right = width - 20, top = 24, bottom = 164;
    const xTicks = insightLogTicks(Math.max(...points.map(point => point.x))), yTicks = insightLogTicks(Math.max(...points.map(point => point.y)));
    const x = value => left + Math.log(value) / Math.log(xTicks.at(-1)) * (right - left), y = value => bottom - Math.log(value) / Math.log(yTicks.at(-1)) * (bottom - top);
    const svg = svgNode('svg', {viewBox: `0 0 ${width} 218`, class: 'insight-scatter', role: 'group', 'aria-label': 'First-query score versus reads and writes score. Logarithmic axes. Lower-left is faster.'});
    const tickText = value => `×${value.toLocaleString('en-US', {notation: 'compact', maximumFractionDigits: 1})}`;
    for (const value of xTicks) svg.append(svgNode('line', {x1: x(value), x2: x(value), y1: top, y2: bottom, class: 'chart-grid'}), svgNode('text', {x: x(value), y: bottom + 19, 'text-anchor': value === xTicks.at(-1) ? 'end' : 'middle', class: 'insight-tick'}, tickText(value)));
    for (const value of yTicks) svg.append(svgNode('line', {x1: left, x2: right, y1: y(value), y2: y(value), class: 'chart-grid'}), svgNode('text', {x: left - 8, y: y(value) + 4, 'text-anchor': 'end', class: 'insight-tick'}, tickText(value)));
    svg.append(svgNode('text', {x: (left + right) / 2, y: 210, 'text-anchor': 'middle', class: 'insight-axis-label'}, 'First-query score'), svgNode('text', {x: 16, y: (top + bottom) / 2, transform: `rotate(-90 16 ${(top + bottom) / 2})`, 'text-anchor': 'middle', class: 'insight-axis-label'}, 'Reads & writes score'));
    const hint = 'Hover or focus a point for exact values. Select it to open evidence.', readout = node('p', 'insight-readout', hint);
    for (const point of points) {
        const text = `${insightName(point.e)} · first query ×${point.x.toFixed(3)} · reads & writes ×${point.y.toFixed(3)}`;
        const mark = svgNode('g', {class: 'chart-point insight-point', tabindex: 0, role: 'button', 'aria-haspopup': 'dialog', 'aria-label': `${text}. Open result evidence.`, id: slug('insight-point', point.e.run_id || point.e.source, point.e.system, point.e.machine), 'data-system': point.e.system, 'data-x': point.x, 'data-y': point.y});
        mark.append(svgNode('title', {}, text), svgNode('circle', {cx: x(point.x), cy: y(point.y), r: 12, class: 'chart-hit'}), svgNode('circle', {cx: x(point.x), cy: y(point.y), r: 5, class: 'insight-dot'}));
        for (const event of ['pointerenter', 'focus']) mark.addEventListener(event, () => { readout.textContent = text; });
        for (const event of ['pointerleave', 'blur']) mark.addEventListener(event, () => { readout.textContent = hint; });
        mark.addEventListener('click', () => insightOpen(point.e, mark, group));
        mark.addEventListener('keydown', event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); insightOpen(point.e, mark, group); } });
        svg.append(mark);
    }
    plot.append(svg, readout);
}

function renderInsightPlots(group, metric) {
    const macro = state.suite === 'macro', rows = group.rows, row = !macro && suiteRows.find(row => row.op === metric);
    const first = el('insights-plot-0'), second = el('insights-plot-1'), third = el('insights-plot-2');
    for (const plot of [first, second, third]) plot.replaceChildren();
    if (!rows.length) { for (const plot of [first, second, third]) plot.append(node('p', 'insight-empty', 'No systems match the current filters. Clear the search or reset the filters below.')); return; }
    const time = e => macro ? completion(e, metric) : row.value(e);
    const timed = rows.map(e => ({e, values: [time(e)], missing: macro ? outcomeLabel(e.attempts[metric]) : 'Failed'})).sort((a, b) => (a.values[0] ?? Infinity) - (b.values[0] ?? Infinity));
    const successes = timed.filter(entry => entry.values[0] !== null);
    if (successes.length > 1) for (const entry of successes) entry.fastest = entry.values[0] === successes[0].values[0];
    insightBars(first, timed, group, metric, {kind: 'timing'});
    if (!macro) {
        insightTradeoffs(second, group);
        const index = suiteRows.indexOf(row), entries = timed.map(({e}) => ({e, values: [e.result[index][0], pick(e.result[index], 'best')], missing: 'Failed'}));
        insightBars(third, entries, group, metric, {kind: 'repeats', series: [['First try', 'insight-primary'], ['Best repeat', 'insight-secondary']]});
        return;
    }
    const work = rows.map(e => {
        const counts = statusOf(e, metric) === 'verified' && opCounts(e.attempts[metric]);
        const values = counts && counts.EXEC ? [VERBS.reduce((sum, verb) => sum + (counts[verb.toUpperCase()]?.ok_seconds ?? 0), 0), counts.EXEC.ok_seconds] : [null, null];
        const missing = statusOf(e, metric) === 'verified' ? 'Not recorded' : outcomeLabel(e.attempts[metric]);
        return {e, values, missing, summary: values[0] === null ? missing : seconds(values[0] + values[1])};
    });
    insightBars(second, work, group, metric, {kind: 'work', stacked: true, series: [['Branch operations', 'insight-primary'], ['Data operations (exec)', 'insight-secondary']]});
    const keys = Object.keys(SCENARIOS), statuses = ['verified', 'incomplete', 'failed', 'timed_out'];
    const statusLabel = status => status === 'incomplete' ? 'Incomplete or unsupported' : STATUS[status].label;
    const outcomes = rows.map(e => {
        const values = statuses.map(status => keys.filter(key => statusOf(e, key) === status).length);
        return {e, values, summary: `${values[0]} / ${keys.length}`, description: statuses.map((status, i) => `${statusLabel(status)}: ${values[i]}`).join(', ')};
    });
    insightBars(third, outcomes, group, null, {kind: 'outcomes', stacked: true, count: keys.length, series: statuses.map(status => [statusLabel(status), `insight-status status-${status}`])});
}

function renderInsights(groups) {
    insightGroups = groups;
    const macro = state.suite === 'macro';
    const available = groups.map((group, i) => ({...group, key: macro ? group.group : group.suffix, rows: (macro ? group.rows : group.ctx.measured).filter(matrixMatches),
        label: macro ? `Group ${i + 1} · ${PROFILE_LABELS[group.rows[0].execution_profile || 'local_single_host']}${group.nativeOnly ? ' · Native-only' : ''}` : PROFILE_LABELS[group.ctx.measured[0]?.execution_profile || 'local_single_host']})).filter(group => group.rows.length);
    if (!available.some(group => group.key === insightView.group[state.suite])) insightView.group[state.suite] = available[0]?.key;
    const selected = available.find(group => group.key === insightView.group[state.suite]) || {rows: []};
    const metrics = macro ? Object.keys(SCENARIOS).map(key => [key, workflow(key).name]) : suiteRows.map(row => [row.op, row.label]);
    if (!metrics.some(([key]) => key === insightView.metric[state.suite])) insightView.metric[state.suite] = macro ? state.rank : suiteRows.some(row => row.op === state.op) ? state.op : suiteRows[0].op;
    const metric = insightView.metric[state.suite], metricName = metrics.find(([key]) => key === metric)[1];
    insightOptions(el('insights-group'), available.map(group => [group.key, group.label]), selected.key);
    insightOptions(el('insights-metric'), metrics, metric);
    el('insights-group-field').hidden = available.length < 2;
    el('insights-scope').textContent = `${plural(selected.rows.length, 'configuration')} · ${macro ? 'matched comparison group' : tryLabel()}`;
    const content = macro ? [
        ['Compare workflow completion.', 'Each bar is a database result from the selected comparison group. Shorter is faster.', metricName, 'Zero-based seconds. Unsupported, incomplete, failed, and timed-out runs keep their status instead of a bar.'],
        ['Branch or data operation time?', 'Compare successful branch operation calls with successful data operation (exec) calls for the selected workflow. Totals include background spine and correctness-check calls.', metricName, 'Summed successful call time in seconds. This is not the paper’s worker time and not wall-clock elapsed time. Nested SQL calls are not added again.'],
        ['Which workflows finish correctly?', 'A correct, incomplete, unsupported, failed, or timed-out outcome for every workflow in the selected group.', `Across ${plural(Object.keys(SCENARIOS).length, 'workflow')}`, 'Counts, not timings or an overall score. Select a system to inspect all its workflow outcomes.'],
    ] : [
        ['Compare operation timings.', 'The selected workload, measured across the same database configurations as the table. Shorter is faster.', `${metricName} · ${tryLabel()}`, 'Zero-based batch totals in seconds. Scroll within the chart to see every configuration.'],
        ['See the performance trade-offs.', 'Compare first-query and reads & writes scores. Every point is one configuration. Lower-left is faster on both.', `${tryLabel(true)} · ${countedData().length} reads & writes inputs`, 'Logarithmic score axes. Uses the same score inputs and comparison baseline as the table.'],
        ['First try versus best repeat.', 'Compare the first measurement with the best repeat on a shared scale for the selected operation.', metricName, 'Zero-based batch totals. Best repeat needs both tries 2 and 3 to succeed.'],
    ];
    content.forEach(([name, description, context, caption], i) => {
        el(`insights-name-${i}`).textContent = name; el(`insights-description-${i}`).textContent = description;
        el(`insights-context-${i}`).textContent = context; el(`insights-caption-${i}`).textContent = caption;
        el(`insights-plot-${i}`).setAttribute('aria-label', name);
        el('insights-track').children[i].setAttribute('aria-label', `${i + 1} of 3: ${name}`);
        document.querySelector(`[data-insight-slide="${i}"]`).setAttribute('aria-label', `Show ${name}`);
    });
    renderInsightPlots(selected, metric);
}
