/* One recorded host configuration applies to every comparison and both benchmark suites. */
const isDemoHost = record => typeof site !== 'undefined' && site.phase === 'local' && record.demo === true;
function hostKey(record) {
    const env = record.environment || {}, profile = record.execution_profile || 'local_single_host';
    const known = typeof env.cpu === 'string' && env.cpu.trim() && Number.isInteger(env.cpus) && env.cpus > 0 && Number.isInteger(env.memory_bytes) && env.memory_bytes > 0;
    // Fictional local cohorts include every system, but never share a key with measured runs.
    if (known && isDemoHost(record)) return JSON.stringify(['demo', profile, env.cpu, env.cpus, env.memory_bytes]);
    // Driver hardware does not establish the capacity of a separate database server.
    if (!known || record.hosted === 'yes' || profile === 'paper_separated_vms') return JSON.stringify(['unrecorded', profile, record.system, record.machine, record.source]);
    return JSON.stringify([profile, env.cpu, env.cpus, env.memory_bytes]);
}
function hostLabel(record) {
    const env = record.environment || {};
    if (!isDemoHost(record) && (record.hosted === 'yes' || record.execution_profile === 'paper_separated_vms')) return `${record.system} · server CPU not recorded`;
    if (hostKey(record).startsWith('["unrecorded"')) return `${record.machine} · CPU not recorded · ${record.system}`;
    return `${env.cpu} · ${env.cpus} logical CPUs · ${gib(env.memory_bytes, 1)} · ${PROFILE_LABELS[record.execution_profile || 'local_single_host']}`;
}
const HOSTS = [...new Map([...MACRO.campaigns, ...data, ...MACRO.verbs].map(record => [hostKey(record), record])).entries()]
    .sort(([a], [b]) => Number(a.startsWith('["unrecorded"')) - Number(b.startsWith('["unrecorded"')));
let defaultComparison = '';
const matchesHost = record => hostKey(record) === state.host;
const macroComparisonKey = c => `${c.group}:${c.execution_profile || 'local_single_host'}:${Boolean(c.native_only)}`;
function comparisonOptions(select, options, current) {
    select.replaceChildren(...options.map(([value, label]) => {
        const option = node('option', '', label); option.value = value; option.selected = value === current; return option;
    }));
    select.value = current;
    select.disabled = !options.length;
    syncSelect(select);
}
function renderHardware() {
    comparisonOptions(el('host-cpu'), HOSTS.map(([key, record]) => [key, hostLabel(record)]), state.host);
    el('host-note').textContent = !HOSTS.length ? 'No published hardware configurations.' : state.host.startsWith('["unrecorded"')
        ? 'CPU capacity is not recorded. This run is shown alone, without a cross-system comparison.'
        : 'Host configuration stays fixed across Macrobench, Microbench, and their charts.';
    el('macro-comparison-field').hidden = state.suite !== 'macro';
}
function wireHardware() {
    el('host-cpu').addEventListener('change', event => {
        state.host = event.target.value; state.comparison = ''; state.campaign.clear();
        state.matrix.micro.pages = {}; state.matrix.macro.pages = {};
        render(); writeHash(boardHash()); el('host-cpu').tomselect.focus();
    });
    el('macro-comparison').addEventListener('change', event => {
        state.comparison = event.target.value;
        render(); writeHash(boardHash()); el('macro-comparison').tomselect.focus();
    });
}
