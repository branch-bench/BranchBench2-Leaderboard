/* Presentation state never changes score inputs, comparison groups, or published outcomes. */
const newMatrixView = () => ({search: '', columns: null, pin: '', sort: '', descending: false, pages: {}, filters: false});
const matrixView = () => state.matrix[state.suite];
const metricNumber = value => typeof value === 'number' && Number.isFinite(value) ? value : null;
const matrixMeta = () => [
    {id: 'hosting', label: 'Hosting', value: e => HOSTING[e.hosted || 'no'], default: true},
    {id: 'version', label: 'Version', value: e => e.version, default: true},
    {id: 'machine', label: 'Machine', value: e => e.machine},
    {id: 'cpus', label: 'CPUs', value: e => metricNumber(e.environment?.cpus), numeric: true},
    {id: 'memory', label: 'Memory', value: e => gib(e.environment?.memory_bytes, 1)},
    {id: 'capabilities', label: 'Capabilities', value: e => (e.tags || []).join(', ')},
    {id: 'region', label: 'Region', value: e => e.region},
    {id: 'date', label: 'Run date', value: e => e.date || e.started?.slice(0, 10)},
    {id: 'profile', label: 'Execution profile', value: e => e.execution_profile},
].map(c => ({...c, group: 'Configuration'}));
function matrixCatalog() {
    if (state.suite === 'micro') return [
        ...Object.keys(SORTS).map(key => ({id: `score-${key}`, key, label: sortName(key), group: 'Relative scores · lower is better', score: true, numeric: true, default: true})),
        ...allRows.map(row => ({id: row.op, row, label: row.label, group: VIEWS.branch.rows.includes(row) ? 'Branching · seconds' : VIEWS.data.rows.includes(row) ? 'Reads & writes · seconds' : 'Setup · seconds', value: row.value, numeric: true, timing: true, default: true})),
        ...matrixMeta(),
    ];
    return [
        ...Object.keys(SCENARIOS).map(key => ({id: key, key, label: workflow(key).name, group: 'Workflow completion · seconds', value: c => completion(c, key), workflow: true, numeric: true, default: true})),
        ...Object.keys(SCENARIOS).map(key => ({id: `setup-${key}`, key, label: workflow(key).name, group: 'Setup · seconds · not in completion time', value: c => metricNumber(c.attempts[key].outcome.setup_sec), timing: true, numeric: true})),
        ...matrixMeta(),
    ];
}
function matrixColumns() {
    const view = matrixView(), columns = matrixCatalog().filter(c => view.columns ? view.columns.has(c.id) : c.default);
    const ordered = [...columns.filter(c => c.id === view.pin), ...columns.filter(c => c.id !== view.pin)];
    return ordered.map((column, index) => ({
        ...column,
        startsGroup: index > 0 && (ordered[index - 1].id === view.pin || column.group !== ordered[index - 1].group),
    }));
}
function matrixMatches(e) {
    const words = matrixView().search.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
    const text = [e.system, e.machine, e.version, e.region, e.execution_profile, ...(e.tags || [])].filter(Boolean).join(' ').toLocaleLowerCase();
    return words.every(word => text.includes(word));
}
function matrixOrder(order, columns) {
    const view = matrixView(), column = columns.find(c => c.id === view.sort);
    const shown = order.filter(matrixMatches);
    if (!column?.value) return shown;
    return shown.sort((a, b) => {
        const x = column.value(a), y = column.value(b), missing = v => v === null || v === undefined || v === '';
        if (missing(x) || missing(y)) return Number(missing(x)) - Number(missing(y));
        const result = column.numeric ? x - y : String(x).localeCompare(String(y), undefined, {numeric: true});
        return (view.descending ? -1 : 1) * result;
    });
}
// Bound the rendered rows without limiting which systems can be compared.
function matrixRows(table, order, key) {
    const view = matrixView(), page = Math.min(view.pages[key] || 0, Math.max(0, Math.ceil(order.length / 50) - 1));
    table.matrixPage = {key, page, total: order.length};
    return order.slice(page * 50, (page + 1) * 50);
}
function matrixScrolling(table) {
    const wrap = scrolling(table, 'Scroll for more columns');
    const {key, page, total} = table.matrixPage;
    if (total <= 50) return wrap;
    const nav = node('nav', 'matrix-pagination'); nav.setAttribute('aria-label', `${table.getAttribute('aria-label')}: pages`);
    nav.append(node('span', '', `${page * 50 + 1}–${Math.min((page + 1) * 50, total)} of ${total} systems`));
    for (const [label, next, disabled] of [['Previous', page - 1, page === 0], ['Next', page + 1, (page + 1) * 50 >= total]]) {
        const button = node('button', 'button', label); button.type = 'button'; button.disabled = disabled; button.id = slug('page', key, label);
        button.addEventListener('click', () => { matrixView().pages[key] = next; render(); const target = el(button.id); (target.disabled ? el(slug('page', key, label === 'Next' ? 'Previous' : 'Next')) : target).focus({preventScroll: true}); });
        nav.append(button);
    }
    wrap.append(nav); return wrap;
}
function matrixCount(entries) {
    return matrixView().search.trim() ? `${entries.filter(matrixMatches).length} of ${plural(entries.length, 'system')}` : plural(entries.length, 'system');
}
function matrixSortNote(rankLabel) {
    const column = matrixCatalog().find(c => c.id === matrixView().sort);
    return column ? `sorted by ${column.label} · rank: ${rankLabel}` : `ranked by ${rankLabel} · lower is better`;
}
function matrixColumnHead(c, suffix, choose) {
    const view = matrixView(), native = c.score || c.workflow;
    const active = view.sort ? view.sort === c.id : c.score ? state.sort === c.key : c.workflow && state.rank === c.key;
    const descending = view.sort ? view.descending : c.score ? state.sortDesc : state.rankDesc;
    const id = c.score ? `sort-${c.key}-${suffix}` : c.workflow ? `rank-${c.key}-${suffix}` : `column-${c.id}-${suffix}`;
    const th = sortHeader(c.label, active, descending, desc => {
        view.sort = native ? '' : c.id; view.descending = desc;
        if (native) choose(c.key, desc);
        writeHash(boardHash());
    }, id);
    if (!c.numeric) th.children[0].setAttribute('aria-label', `${c.label}${active ? `, sorted ${descending ? 'descending' : 'ascending'}` : ''}; sort ${active && !descending ? 'descending' : 'ascending'}`);
    th.classList.add('matrix-col');
    if (c.startsGroup) th.classList.add('metric-group-start');
    if (view.pin === c.id) th.classList.add('pinned-col');
    th.title = c.row?.title || (c.score ? 'Relative score. Hiding a column does not change this score.' : c.group);
    return th;
}
function matrixHeaders(table, head, columns) {
    table.classList.add('matrix');
    const groups = node('tr', 'matrix-groups'), identity = colHead('Configuration', 'system-col');
    groups.append(identity);
    let previous = null;
    for (const c of columns) {
        const group = c.id === matrixView().pin ? 'Pinned' : c.group;
        if (previous && !c.startsGroup) {
            previous.colSpan += 1;
        } else {
            const [name, unit] = group.split(' · ');
            previous = colHead(name, c.id === matrixView().pin ? 'pinned-col' : '');
            if (unit === 'seconds') previous.append(node('span', 'matrix-group-unit', 's'));
            if (c.score && c.id !== matrixView().pin) previous.classList.add('matrix-score-group');
            previous.title = group;
            previous.setAttribute('scope', 'colgroup');
            previous.setAttribute('aria-label', group);
            previous.colSpan = 1;
            groups.append(previous);
        }
    }
    groups.append(colHead('Evidence', 'action-col'));
    table.children[0].replaceChildren(groups, head);
}
function matrixCell(td, column, e, open, suffix) {
    td.classList.add('matrix-cell');
    if (column.startsGroup) td.classList.add('metric-group-start');
    if (matrixView().pin === column.id) td.classList.add('pinned-col');
    const button = node('button', 'cell-inspect'); button.type = 'button';
    button.id = slug('cell', suffix, e.system, e.machine, e.campaign_id || e.run_id || e.date, column.id);
    button.setAttribute('aria-label', `${e.system}, ${column.label}: ${td.textContent || 'Not recorded'}. Open evidence`);
    button.setAttribute('aria-haspopup', 'dialog');
    button.append(...Array.from(td.children)); td.replaceChildren(button);
    button.addEventListener('click', () => open(button, column));
    button.addEventListener('keydown', event => {
        if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) return;
        const row = td.parentElement, rows = Array.from(row.parentElement.rows), cells = Array.from(row.cells);
        const rowIndex = rows.indexOf(row), index = cells.indexOf(td);
        const nextRow = event.key === 'ArrowUp' ? rows[rowIndex - 1] : event.key === 'ArrowDown' ? rows[rowIndex + 1] : row;
        const nextIndex = event.key === 'ArrowLeft' ? index - 1 : event.key === 'ArrowRight' ? index + 1 : event.key === 'Home' ? 1 : event.key === 'End' ? cells.length - 2 : index;
        const next = nextRow?.cells[nextIndex]?.querySelector('.cell-inspect');
        if (next) { event.preventDefault(); next.focus(); }
    });
}
function matrixStats(columns, entries) {
    return new Map(columns.filter(c => c.timing).map(c => {
        const values = entries.map(c.value).filter(v => v !== null);
        return [c.id, {count: values.length, fastest: values.length ? Math.min(...values) : null}];
    }));
}
function matrixValue(tr, column, e, stats) {
    const td = tr.insertCell(), value = column.value(e);
    if (!column.timing && value !== null && value !== undefined) td.title = String(value);
    if ((value === null || value === undefined) && column.timing && column.row) {
        const failure = node('span', 'matrix-failure status-failed');
        failure.append(statusIcon('failed'), node('span', '', 'Failed')); td.append(failure);
    } else if (value === null || value === undefined || value === '') td.append(node('span', 'cell-absent', column.timing ? 'Not recorded' : '—'));
    else {
        td.append(node('span', column.numeric || column.timing ? 'metric-value' : 'matrix-text', column.timing ? seconds(value) : String(value)));
        if (column.timing) {
            if (stats.count >= 2) { shade(td, stats.fastest, value); if (value === stats.fastest) td.append(bestMark()); }
        }
    }
    return td;
}
function matrixNoMatches(body, count) {
    const tr = body.insertRow(), td = tr.insertCell(); td.colSpan = count + 2;
    td.append(node('p', 'matrix-no-matches', 'No systems match this search. Clear the search or use fewer words.'));
}
function renderMatrixTools() {
    const columns = matrixCatalog(), view = matrixView(), visible = matrixColumns();
    el('matrix-search').value = view.search;
    const filterToggle = el('matrix-filter-toggle');
    filterToggle.setAttribute('aria-controls', `${state.suite}-filters`);
    filterToggle.setAttribute('aria-expanded', String(view.filters));
    el(`${state.suite}-filters`).classList.toggle('filters-expanded', view.filters);
    el('column-count').textContent = `${visible.length}/${columns.length}`;
    el('matrix-share-status').textContent = '';
    renderColumnOptions();
}
function renderColumnOptions() {
    const view = matrixView(), visible = new Set(matrixColumns().map(c => c.id)), search = el('column-search').value.trim().toLocaleLowerCase();
    const items = [], columns = matrixCatalog().filter(c => `${c.group} ${c.label}`.toLocaleLowerCase().includes(search));
    let group = '';
    for (const c of columns) {
        if (c.group !== group) { group = c.group; items.push(node('h3', 'column-group', group)); }
        const item = node('div', 'column-option'), label = node('label', 'chip-option'), check = node('input');
        check.type = 'checkbox'; check.checked = visible.has(c.id); check.disabled = check.checked && visible.size === 1;
        check.id = `visible-${c.id}`;
        check.addEventListener('change', () => {
            view.columns = new Set(visible); check.checked ? view.columns.add(c.id) : view.columns.delete(c.id);
            if (!check.checked && view.pin === c.id) view.pin = '';
            if (!check.checked && view.sort === c.id) view.sort = '';
            writeHash(boardHash()); render(); el(check.id).focus({preventScroll: true});
        });
        label.append(check, node('span', '', c.label));
        const pin = node('button', 'column-pin', view.pin === c.id ? 'Unpin' : 'Pin'); pin.type = 'button'; pin.disabled = !visible.has(c.id);
        pin.id = `pin-${c.id}`; pin.setAttribute('aria-label', `${view.pin === c.id ? 'Unpin' : 'Pin'} ${c.label}`); pin.setAttribute('aria-pressed', String(view.pin === c.id));
        pin.addEventListener('click', () => { view.pin = view.pin === c.id ? '' : c.id; writeHash(boardHash()); render(); el(pin.id).focus({preventScroll: true}); });
        item.append(label, pin); items.push(item);
    }
    if (!columns.length) items.push(node('p', 'fine', 'No matching columns.'));
    el('column-options').replaceChildren(...items);
}
function matrixHashParts() {
    const view = matrixView();
    return [view.search && `q=${encodeURIComponent(view.search)}`, view.columns && `columns=${[...view.columns].join(',')}`, view.pin && `pin=${view.pin}`, view.sort && `metric=${view.sort}`, view.sort && view.descending && 'direction=desc'];
}
function applyMatrixHash(params) {
    const view = matrixView(), valid = new Set(matrixCatalog().map(c => c.id));
    view.search = params.q || ''; view.pages = {};
    const columns = (params.columns || '').split(',').filter(id => valid.has(id));
    view.columns = columns.length ? new Set(columns) : null;
    const visible = new Set(matrixColumns().map(c => c.id));
    view.pin = visible.has(params.pin) ? params.pin : '';
    view.sort = matrixCatalog().some(c => c.id === params.metric && visible.has(c.id) && !c.score && !c.workflow) ? params.metric : ''; view.descending = params.direction === 'desc';
}
function wireMatrix() {
    el('matrix-filter-toggle').addEventListener('click', () => {
        matrixView().filters = !matrixView().filters;
        renderMatrixTools();
        syncScrollHints();
    });
    el('matrix-search').addEventListener('input', event => { matrixView().search = event.target.value; matrixView().pages = {}; writeHash(boardHash()); render(); });
    el('column-search').addEventListener('input', renderColumnOptions);
    wireChips([el('matrix-columns')]);
    el('columns-all').addEventListener('click', () => { matrixView().columns = new Set(matrixCatalog().map(c => c.id)); writeHash(boardHash()); render(); });
    el('columns-reset').addEventListener('click', () => { Object.assign(matrixView(), {columns: null, pin: '', sort: ''}); writeHash(boardHash()); render(); });
    el('matrix-share').addEventListener('click', async () => {
        writeHash(boardHash());
        const url = new URL(window.location.href); url.hash = boardHash();
        try { await navigator.clipboard.writeText(url.href); el('matrix-share-status').textContent = 'View link copied'; }
        catch { el('matrix-share-status').textContent = 'Copy the view link from the address bar'; }
    });
}
