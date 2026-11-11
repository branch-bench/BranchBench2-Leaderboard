/* One comparison group at a time. All values come from the campaigns used by the leaderboard. */
const macroAnalysisView = {group: '', workflow: Object.keys(SCENARIOS)[0]};
const ANALYSIS_METRICS = [
    {key: 'branch', title: 'Branch work', unit: 'Worker-seconds', note: 'Successful branch calls'},
    {key: 'data', title: 'Data work', unit: 'Worker-seconds', note: 'Successful data steps (EXEC)'},
    {key: 'elapsed', title: 'Elapsed time', unit: 'Wall-clock seconds', note: 'Completed workflow duration'},
];
// The local paper groups S2–S4 as branch-intensive and S1/S5/S6 as data-intensive.
const ANALYSIS_WORKFLOWS = [
    ['Branch-intensive', ['context_mgmt', 'multi_agent', 'dev_agent']],
    ['Data-intensive', ['rl_env', 'ops_agent', 'data_agent']],
];

function wireMacroAnalysis() {
    for (const key of ['group', 'workflow']) el(`analysis-${key}`).addEventListener('change', event => {
        macroAnalysisView[key] = event.target.value;
        renderMacroAnalysis(macroGroupsShown, true);
    });
}

function analysisHardware(campaign) {
    const environment = campaign.environment || {};
    return [environment.cpus ? `${fmt(environment.cpus)} CPUs` : null, gib(environment.memory_bytes, 0)].filter(Boolean).join(' / ') || 'Hardware not recorded';
}

function analysisWorkerTime(campaign, key) {
    const time = campaign.attempts[key].evidence?.worker_time;
    return time && ['branch_sec', 'data_sec', 'total_sec'].every(key => typeof time[key] === 'number' && Number.isFinite(time[key]) && time[key] >= 0) ? time : null;
}

function analysisValues(campaign, key, workerBased) {
    const completed = statusOf(campaign, key) === 'verified', counts = completed && opCounts(campaign.attempts[key]);
    const worker = completed && analysisWorkerTime(campaign, key);
    return {
        branch: workerBased ? worker?.branch_sec ?? null : counts && Object.keys(counts).length ? VERBS.reduce((sum, verb) => sum + (counts[verb.toUpperCase()]?.ok_seconds ?? 0), 0) : null,
        data: workerBased ? worker?.data_sec ?? null : counts?.EXEC?.ok_seconds ?? null,
        elapsed: completion(campaign, key),
        missing: completed ? 'Not recorded' : STATUS[statusOf(campaign, key)].label,
    };
}

function analysisChart(metric, samples, key, maximum, previous, animate) {
    const figure = node('figure', `workflow-chart workflow-chart-${metric.key}`), heading = node('h3', '', metric.title);
    heading.id = `analysis-${metric.key}-title`; figure.setAttribute('aria-labelledby', heading.id);
    const axis = node('div', 'analysis-axis'), range = node('span', 'analysis-range');
    range.append(node('span', '', '0'), node('span', '', seconds(maximum)));
    axis.append(node('span', '', 'System'), range, node('span', 'analysis-unit', metric.unit));
    axis.setAttribute('aria-hidden', 'true');
    figure.append(heading, node('p', 'analysis-chart-note', metric.note), axis);
    const list = node('div', 'analysis-rows');
    for (const {campaign, values} of samples) {
        const value = values[metric.key], text = value === null ? values.missing : seconds(value);
        const button = node('button', 'analysis-row'), label = node('span', 'analysis-system', campaign.system);
        button.type = 'button'; button.id = slug('analysis', metric.key, campaign.campaign_id, campaign.system, key);
        button.dataset.system = campaign.system; button.dataset.value = value === null ? '' : String(value); button.dataset.source = campaign.source;
        button.setAttribute('aria-label', `${campaign.system}: ${metric.title}, ${value === null ? text : `${value} ${metric.unit.toLowerCase()}`}. ${workflow(key).name}. Open result evidence.`);
        button.setAttribute('aria-haspopup', 'dialog');
        button.addEventListener('click', () => showCampaign(campaign, button, {key, label: workflow(key).name}));
        const track = node('span', 'analysis-bar-track'), fill = node('span', 'analysis-bar');
        track.setAttribute('aria-hidden', 'true');
        const identity = JSON.stringify([metric.key, campaign.system, campaign.machine]), scale = maximum && value !== null ? value / maximum : 0;
        fill.dataset.key = identity; fill.style.transform = `scaleX(${scale})`;
        if (animate && value !== null) fill.animate([
            {transform: previous.get(identity) || 'scaleX(0)'}, {transform: `scaleX(${scale})`},
        ], {duration: 420, easing: 'cubic-bezier(0.16, 1, 0.3, 1)'});
        track.append(fill); button.append(label, track, node('span', value === null ? 'analysis-value analysis-missing' : 'analysis-value', text));
        list.append(button);
    }
    if (!samples.length) list.append(node('p', 'analysis-empty', 'No systems match. Clear the search or reset the leaderboard filters.'));
    figure.append(list);
    return figure;
}

function renderMacroAnalysis(groups, transition = false) {
    const available = groups.map(group => ({...group, rows: group.rows.filter(matrixMatches)})).filter(group => group.rows.length);
    const selected = available.find(group => group.group === macroAnalysisView.group) || available[0];
    macroAnalysisView.group = selected?.group || '';
    const key = macroAnalysisView.workflow, campaigns = selected ? [...selected.rows].sort((a, b) => a.system.localeCompare(b.system)) : [];
    const select = el('analysis-group');
    select.replaceChildren(...available.map((group, index) => {
        const hardware = uniq(group.rows.map(analysisHardware)).join('; '), revision = uniq(group.rows.map(c => c.commit.slice(0, 7))).join(', ');
        const option = node('option', '', `${hardware} · run ${index + 1} · ${revision}`);
        option.value = group.group; option.selected = group.group === selected.group;
        return option;
    }));
    if (!available.length) select.append(node('option', '', 'No matching runs'));
    select.disabled = available.length < 2;
    el('analysis-workflow').replaceChildren(...ANALYSIS_WORKFLOWS.map(([label, keys]) => {
        const group = node('optgroup'); group.label = label;
        group.append(...keys.map(key => {
            const option = node('option', '', workflow(key).name); option.value = key; option.selected = key === macroAnalysisView.workflow; return option;
        }));
        return group;
    }));
    const context = selected ? [
        uniq(campaigns.map(c => c.environment?.cpu || 'CPU model not recorded')).join(', '),
        uniq(campaigns.map(c => PROFILE_LABELS[c.execution_profile || 'local_single_host'] || c.execution_profile)).join(', '),
        selected.nativeOnly ? 'Native-only mode' : null,
        `revision ${uniq(campaigns.map(c => c.commit.slice(0, 7))).join(', ')}`,
        plural(campaigns.length, 'system'), workflow(key).name,
    ].filter(Boolean).join(' · ') : 'No matching runs. Clear the search or reset the leaderboard filters.';
    el('analysis-context').textContent = context;
    const charts = el('analysis-charts'), animate = transition && !window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const previous = new Map([...charts.querySelectorAll('.analysis-bar')].map(fill => [fill.dataset.key, getComputedStyle(fill).transform]));
    const allCampaigns = available.flatMap(group => group.rows);
    // Never mix foreground worker time with all-call totals on the same chart.
    const workerBased = allCampaigns.some(campaign => statusOf(campaign, key) === 'verified' && analysisWorkerTime(campaign, key));
    const metrics = ANALYSIS_METRICS.map(metric => metric.key === 'elapsed' ? metric : {...metric,
        unit: workerBased ? 'Worker-seconds' : 'Call-seconds',
        note: workerBased ? `Agent ${metric.key === 'branch' ? 'branch' : 'data'} operations` : metric.note,
    });
    el('analysis-timing-note').textContent = workerBased
        ? 'Worker time sums branch and data operations across agent workers, excluding background spine work. It can exceed wall-clock elapsed time.'
        : 'These records do not separate foreground worker time. Successful call totals include background work. Elapsed time is wall-clock duration. Nested SQL is not counted twice.';
    // Keep each metric's scale fixed while switching groups. Worker time and wall-clock time have separate axes.
    const values = allCampaigns.map(campaign => analysisValues(campaign, key, workerBased));
    const samples = campaigns.map(campaign => ({campaign, values: analysisValues(campaign, key, workerBased)}));
    charts.replaceChildren(...metrics.map(metric => analysisChart(metric, samples, key, Math.max(0, ...values.map(value => value[metric.key] ?? 0)), previous, animate)));
    const operations = el('analysis-operations');
    operations.replaceChildren();
    if (campaigns.length) {
        const caption = node('div', 'panel-head');
        caption.append(node('h3', '', 'Branch operation detail'), heatKey('Deeper shading is closer to the fastest time within each row', 'row'));
        operations.append(caption, node('p', 'analysis-note', 'Mean time per successful call in the selected workflow, including partial runs. Failures and unsupported calls stay visible.'),
            scrolling(verbTable(campaigns, key), 'Scroll sideways to compare systems.'));
    }
    scrollers = scrollers.filter(([box]) => box.isConnected);
    syncScrollHints();
}
