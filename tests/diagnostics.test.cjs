'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const source = fs.readFileSync(require('node:path').join(__dirname, '..', 'index.js'), 'utf8');
const logger = source.slice(0, source.search(/^\/\/ (?:Theme Manager TT v1\.0\.|GENERATED FILE)/m));
const KEY = 'theme-manager-custom-diagnostics-v2';
function harness(values = new Map(), options = {}) {
    const listeners = {}, captures = {}, timers = new Map(), downloads = [], blobs = [], prompts = [];
    let clock = 1800000000000, writes = 0, removals = 0;
    class Clock extends Date { constructor(...args) { super(...(args.length ? args : [clock])); } static now() { return clock; } }
    let quota = options.quota, confirmation = false;
    const localStorage = { get length() { return values.size; }, key(index) { return [...values.keys()][index] ?? null; },
        getItem(key) { return values.get(key) ?? null; }, setItem(key, value) { writes++; if (quota) throw Object.assign(new Error('full'), { name: 'QuotaExceededError' }); values.set(key, value); }, removeItem(key) { if (++removals === options.failRemoveAt) throw new Error("remove denied"); values.delete(key); } };
    const document = { getElementById() { return null; }, visibilityState: 'visible',
        addEventListener(name, fn, capture) { listeners['document:' + name] = fn; captures[name] = capture; }, body: { appendChild() {} },
        createElement() { const link = { click() { downloads.push(link.download); }, remove() {} }; return link; } };
    const window = { document, localStorage, URL: class extends URL { static createObjectURL(blob) { blobs.push(blob); return 'blob:log'; } static revokeObjectURL() {} }, Blob,
        location: { href: 'http://test/' }, console: { log() {}, error() {}, warn() {}, info() {}, debug() {} }, fetch: options.fetch || (async () => ({ ok: true, status: 200 })),
        CustomEvent: class { constructor(type, config) { this.type = type; this.detail = config.detail; } },
        addEventListener(name, fn) { listeners[name] = fn; }, dispatchEvent(event) { listeners[event.type]?.(event); },
        confirm(message) { prompts.push(message); return confirmation; },
        setTimeout(fn, delay) { const id = Math.max(0, ...timers.keys()) + 1; timers.set(id, { fn, at: clock + delay }); return id; }, clearTimeout(id) { timers.delete(id); } };
    vm.runInNewContext(logger, { window, URL, console, Date: Clock });
    return { api: window.ThemeMgrDiagnostics, window, listeners, values, downloads, blobs, prompts, captures, writes: () => writes,
        advance(ms) { clock += ms; for (const [id, timer] of [...timers]) if (timer.at <= clock) { timers.delete(id); timer.fn(); } },
        confirm(value) { confirmation = value; }, quota(value) { quota = value; }, errors() { return [...values.keys()].filter(k => k.startsWith(KEY + '-error-')); } };
}

test('TXT export includes readable runs, local timestamps, module stages and elapsed time', async () => {
    const h = harness(), op = h.api.begin('编辑器', '保存美化'); op.step('准备图片'); op.end(true); op.end(false);
    h.api.export();
    assert.match(h.downloads[0], /^theme-manager-log-.*\.txt$/); assert.equal(h.blobs[0].type, 'text/plain;charset=utf-8');
    const text = await h.blobs[0].text();
    for (const value of ['上一次运行', '本次运行', '编辑器 保存美化 / 开始', 'operationId=op-', 'ms=', '保存美化 / 完成']) assert.ok(text.includes(value), value);
    assert.equal(h.api.getEntries().filter(e => e.message === '保存美化 / 完成').length, 1);
    assert.equal(h.api.getEntries().filter(e => e.message === '保存美化 / 失败').length, 0);
});

test('errors and warnings survive overflow, clearing successes, and more than two run rotations', () => {
    let h = harness(); h.api.record('unique-error', { success: false }, 'E', '保存'); h.window.ThemeMgrLogger.warn('unique-warning');
    for (let i = 0; i < 600; i++) h.api.record('success-' + i);
    assert.ok(h.api.getEntries().length <= 400); assert.equal(h.errors().length, 2);
    h.api.clearSuccessful(h.api.getSuccessCount()); assert.match(h.api.toText(), /unique-error/); assert.match(h.api.toText(), /unique-warning/);
    h = harness(h.values); h = harness(h.values); h = harness(h.values);
    assert.equal(h.errors().length, 2); assert.match(h.api.toText(), /unique-error/); assert.match(h.api.toText(), /unique-warning/);
});

test('clear successes includes the previous run and retains previous errors', () => {
    let h = harness(); h.api.record('old-success'); h.api.record('old-error', null, 'E'); h.api.flush();
    h = harness(h.values); h.api.clearSuccessful(h.api.getSuccessCount());
    assert.equal(h.api.getSuccessCount(), 0); assert.doesNotMatch(h.api.toText(), /old-success/); assert.match(h.api.toText(), /old-error/);
});

test('clearing all requires an export-first warning; cancellation deletes nothing', () => {
    const h = harness(); h.api.record('retained-error', null, 'E'); h.api.flush(); const before = [...h.values];
    assert.equal(h.api.clearAll().cancelled, true); assert.deepEqual([...h.values], before);
    assert.match(h.prompts[0], /优先导出 TXT.*开发者排查 bug.*再删除/);
    h.confirm(true); assert.equal(h.api.clearAll().cleared, true); assert.equal(h.errors().length, 0);
    assert.doesNotMatch(h.api.toText(), /retained-error/); assert.doesNotMatch(harness(h.values).api.toText(), /retained-error/);
});

test('quota failure bounds memory, retains captured errors and counts rejected new details', () => {
    const h = harness(new Map(), { quota: true });
    for (let i = 0; i < 410; i++) h.api.record('quota-error-' + i, null, 'E');
    h.api.flush(); const captured = h.api.getEntries().filter(e => !e.success).length; assert.ok(captured > 0 && captured <= 400);
    assert.ok(h.api.getEntries().reduce((n, e) => n + e.length, 0) <= 96000);
    assert.match(h.api.toText(), new RegExp('未收录数量=' + (410 - captured)));
    assert.match(h.api.toText(), /quota-error-0/); assert.match(h.api.toText(), /仅在内存.*立即导出/);
    h.api.clearSuccessful(1000); assert.equal(h.api.getEntries().length, captured);
    h.quota(false); h.api.flush(true); assert.equal(h.errors().length, captured + 1);
    assert.match(harness(h.values).api.toText(), /未收录数量=/);
});

test('details handle cycles, accessors, bearer secrets, URL queries and data images safely', () => {
    const h = harness(), details = { token: 'TOPSECRET', imageData: 'data:image/png;base64,AAAA', route: '/api/test?password=SECRETQUERY', authorization: 'Bearer HIDDEN' };
    details.self = details; Object.defineProperty(details, 'unsafe', { enumerable: true, get() { throw new Error('getter must not run'); } });
    h.api.record('security', details); h.window.ThemeMgrLogger.error('raw data:image/png;base64,AAAA token=RAWSECRET', new Error('fetch /api/test?token=STACKSECRET'));
    const text = h.api.toText(); for (const secret of ['TOPSECRET', 'SECRETQUERY', 'HIDDEN', 'AAAA', 'RAWSECRET', 'STACKSECRET']) assert.ok(!text.includes(secret), secret);
    assert.match(text, /循环引用/); assert.match(text, /访问器已省略/);
});

test('facade logs Error objects passed as the first argument without changing host console', () => {
    const h = harness(), raw = h.window.console;
    h.window.ThemeMgrLogger.error(new Error('first-argument-failure'));
    assert.equal(h.window.console, raw); assert.match(h.api.toText(), /first-argument-failure/);
});

test('extension clicks and changes are recorded in capture mode without input values or host clicks', () => {
    const h = harness();
    const control = { tagName: 'INPUT', id: 'tm-test-PRIVATE-DYNAMIC-ID', value: 'PRIVATE INPUT', className: 'tm-control', getAttributeNames: () => ['data-action'], getAttribute: name => name === 'data-action' ? 'save' : null };
    const target = { closest: selector => selector.startsWith('.tm-overlay') ? {} : selector === '.tm-diagnostics-sheet' ? null : control };
    h.listeners['document:click']({ type: 'click', target, isTrusted: true });
    h.listeners['document:change']({ type: 'change', target });
    h.listeners['document:click']({ type: 'click', target: { closest: () => null } });
    const text = h.api.toText(); assert.match(text, /界面 点击.*INPUT/); assert.match(text, /控件变更/); assert.doesNotMatch(text, /PRIVATE INPUT|PRIVATE-DYNAMIC-ID/); assert.equal(h.captures.click, true); assert.equal(h.captures.change, true);
    assert.equal(h.api.getEntries().filter(e => e.message === '点击').length, 1);
});

test('HTTP errors are retained; unrelated fetches preserve result and rejection semantics', async () => {
    let result = { ok: false, status: 500 }, calls = 0;
    const h = harness(new Map(), { fetch(input, options) { calls++; assert.ok(input); return Promise.resolve(result); } });
    assert.equal(await h.window.fetch('/api/backgrounds/all'), result); assert.equal(h.errors().length, 1);
    await h.window.fetch('/unrelated'); assert.equal(calls, 2); assert.equal(h.errors().length, 1);
    const rejected = harness(new Map(), { fetch() { throw new Error('network exploded'); } });
    assert.throws(() => rejected.window.fetch('/api/backgrounds/all'), /network exploded/); assert.match(rejected.api.toText(), /network exploded/);
});

test('observed host errors remain attributed to an unconfirmed source and pagehide proves no crash', () => {
    const h = harness(); h.listeners.error({ message: 'PAGINATION_TEMPLATE missing', filename: '/script.js', lineno: 5 });
    h.listeners.pagehide({ persisted: false }); h.api.flush();
    const next = harness(h.values); assert.match(next.api.toText(), /宿主\/其他扩展（来源未确认）/); assert.match(next.api.toText(), /不代表宿主正常退出/);
});

test('failed-save copy diagnostics are text and every diagnostic download uses the TXT exporter', () => {
    const begin = source.indexOf('ns.persistFailureUi =');
    const end = source.indexOf('/* END MODULE', begin);
    const window = {}; vm.runInNewContext(source.slice(source.lastIndexOf('(function (global)', begin), end), { window });
    assert.ok(window.ThemeMgrModules.persistFailureUi.formatDiagnostic({ reason: 'quota' }).includes('quota'));
    assert.match(source, /tm-clear-all-logs/);
    for (const page of ['themes', 'backgrounds', 'avatars']) assert.ok(source.includes(`bindDiagnosticsEntry(sheet, '${page}');`));
    assert.match(source, /global\.ThemeMgrDiagnostics\.export\(summary\)/);
    assert.doesNotMatch(source, /theme-manager-(?:diagnostic|log)[^\n]*\.json/);
});

test('quota retry is cooled down, resumes automatically, and retains overflow counts on restart', () => {
    const h = harness(new Map(), { quota: true });
    for (let i = 0; i < 1500; i++) h.api.record('full-' + i, null, 'E');
    const count = h.api.getEntries().filter(e => !e.success).length;
    assert.ok(h.writes() <= 3); h.advance(2000); const attempted = h.writes();
    assert.ok(attempted <= 4); h.advance(7999); assert.equal(h.writes(), attempted);
    h.quota(false); h.advance(1);
    assert.equal(h.errors().length, count + 1);
    const restored = harness(h.values).api.toText();
    assert.match(restored, /full-0/); assert.match(restored, new RegExp('未收录数量=' + (1500 - count)));
});

test('overflow from an older run survives two rotations while storage stays unwritable', () => {
    const h = harness(new Map(), { quota: true });
    for (let i = 0; i < 500; i++) h.api.record('overflow-' + i, null, 'E');
    const count = h.api.getEntries().filter(e => !e.success).length;
    h.quota(false); h.api.flush(true);
    for (const key of h.errors()) h.values.delete(key);
    // Simulate a persisted envelope whose independent error archive is unavailable.
    const second = harness(h.values, { quota: true });
    const envelope = JSON.parse(h.values.get(KEY));
    envelope.previous = envelope.current; envelope.current = { started: envelope.current.started, entries: [] };
    h.values.set(KEY, JSON.stringify(envelope));
    const third = harness(h.values, { quota: true });
    assert.match(second.api.toText(), new RegExp('未收录数量=' + (500 - count)));
    assert.match(third.api.toText(), new RegExp('未收录数量=' + (500 - count)));
});

test('unreadable and oversized envelopes remain untouched and export explains the limitation', () => {
    for (const raw of ['{broken', JSON.stringify({ format: 999 }), 'x'.repeat(600001)]) {
        const h = harness(new Map([[KEY, raw]])); h.api.record('new-run'); h.api.flush(true);
        assert.equal(h.values.get(KEY), raw); assert.match(h.api.toText(), /旧存储受保护.*无法完整包含/);
        assert.match(h.api.toText(), /new-run/);
    }
});

test('merging two full unarchived runs cannot exceed the previous-run memory bound', () => {
    const entry = i => ({ time: '2026-11-30T00:00:00.000Z', message: 'kept-' + i, module: 'test', level: 'E', success: false });
    const run = offset => ({ started: '2026-11-30T00:00:00.000Z', entries: Array.from({ length: 250 }, (_, i) => entry(i + offset)) });
    const raw = JSON.stringify({ format: 2, previous: run(0), current: run(250) });
    const h = harness(new Map([[KEY, raw]]), { quota: true }); h.api.flush();
    assert.equal(h.values.get(KEY), raw); assert.match(h.api.toText(), /旧存储受保护/);
    const previous = h.api.toText().split('===== 上一次运行 =====')[1].split('===== 本次运行 =====')[0];
    assert.ok((previous.match(/kept-/g) || []).length <= 400); assert.ok(previous.length < 96000);
});

test('confirmed partial clearing reports deleted count and retains undeleted keys without buffering archives', () => {
    const raw = message => JSON.stringify({ time: '2026-11-30T00:00:00.000Z', message, success: false, level: 'E' });
    const values = new Map([[KEY + '-error-a', raw('older-a')], [KEY + '-error-b', raw('older-b')], ['unrelated', 'keep']]);
    const h = harness(values, { quota: true, failRemoveAt: 2 }); h.confirm(true);
    const result = h.api.clearAll();
    assert.equal(result.cleared, false); assert.equal(result.removed, 1);
    assert.equal(values.has(KEY + '-error-a'), false); assert.ok(values.has(KEY + '-error-b'));
    assert.equal(values.get('unrelated'), 'keep'); assert.match(h.api.toText(), /older-b/);
    assert.match(h.api.toText(), /清空全部日志未完成.*已按用户确认删除部分日志/);
    h.confirm(false); const before = [...values]; h.api.clearAll(); assert.deepEqual([...values], before);
});

test('error-like accessors are never invoked and hostile proxies cannot interrupt business callers', () => {
    const h = harness(); let reads = 0;
    const error = Object.create(Error.prototype);
    for (const key of ['name', 'message', 'code', 'stack']) Object.defineProperty(error, key, { enumerable: true, get() { reads++; throw new Error('unsafe getter'); } });
    assert.doesNotThrow(() => h.api.record('accessor-error', { error }, 'E')); assert.equal(reads, 0);
    const proxy = new Proxy({}, { getOwnPropertyDescriptor() { throw new Error('denied'); } });
    assert.doesNotThrow(() => h.api.record('proxy-error', proxy, 'E')); assert.match(h.api.toText(), /详情无法安全读取/);
});

test('safe operation wrapper isolates missing, throwing and malformed diagnostic hooks', () => {
    const safe = source.slice(source.indexOf('    function beginDiagnostic('), source.indexOf('    function persistDayNightPreference('));
    for (const hooks of [null, { begin() { throw new Error('begin'); } }, { begin() { return { step() { throw new Error('step'); }, end() { throw new Error('end'); } }; } }, { begin() { return { step: true, end: false }; } }]) {
        const api = vm.runInNewContext(safe + '\nbeginDiagnostic("test", "save")', { global: { ThemeMgrDiagnostics: hooks } });
        assert.doesNotThrow(() => { api.step('persist'); api.end(true); });
    }
});

test('operation end is idempotent and rejects subsequent steps; save and application have separate traces', () => {
    const h = harness(), op = h.api.begin('编辑器', '保存'); op.end(true); op.step('too-late'); op.end(false);
    assert.doesNotMatch(h.api.toText(), /too-late|保存 \/ 失败/);
    assert.match(source, /applyTrace = beginDiagnostic\('编辑器', '应用已保存的绑定'/);
    assert.match(source, /return backgroundsApi\.applyBoundBackground\(themeName, cb, isCurrent\)/);
});

test('recovered overflow summaries do not rewrite archives on every later flush', () => {
    const h = harness(new Map(), { quota: true });
    for (let i = 0; i < 430; i++) h.api.record('overflow-' + i, null, 'E');
    h.quota(false); h.api.flush(true);
    const before = h.writes(); h.advance(60000); assert.equal(h.writes(), before);
    h.api.record('ordinary-operation'); const pending = h.writes(); h.advance(2000);
    assert.equal(h.writes() - pending, 1, 'only the run envelope needs updating');
    const settled = h.writes(); h.advance(60000); assert.equal(h.writes(), settled);
});

// Exercise the actual async save, preference and migration function bodies.
function functionBodyBetween(start, end) {
    const from = source.indexOf(start), to = source.indexOf(end, from + start.length);
    assert.ok(from !== -1 && to > from, start);
    return source.slice(from, to);
}
function preferenceHarness(options = {}) {
    const events = [], data = {};
    let resolve, reject;
    const persisted = new Promise((yes, no) => { resolve = yes; reject = no; });
    const context = { Promise, load: () => data, save: () => persisted,
        beginDiagnostic: () => ({ end: (ok, detail) => events.push({ ok, ...detail }) }),
        pairsApi: { normalizeDayNightPreference: next => next }, colorSchemeWatcher: { check: () => false },
        bindingController: { reconcile: () => events.push('reconcile') },
        renderGrid() { events.push('grid'); if (options.uiThrows) throw new Error('UI failed'); },
        renderBottomStatus: () => events.push('status'), updateBtn: () => events.push('button') };
    const run = vm.runInNewContext('(' + functionBodyBetween('function persistDayNightPreference(', '    function persistManualDayNightVariant(').trim() + ')', context);
    return { run, events, persisted, resolve, reject, data };
}
test('preference diagnostics preserve the original persistence promise and immediate UI work', async () => {
    const h = preferenceHarness();
    assert.equal(h.run({ mode: 'manual' }, 'test', false), h.persisted);
    assert.deepEqual(h.events, ['reconcile', 'grid', 'status', 'button']);
    h.resolve(); await h.persisted; await Promise.resolve();
    assert.equal(h.events.at(-1).stage, 'durable'); assert.equal(h.events.at(-1).ok, true);
});
test('a preference UI exception does not erase a later persistence rejection from diagnostics', async () => {
    const h = preferenceHarness({ uiThrows: true });
    assert.throws(() => h.run({ mode: 'manual' }), /UI failed/);
    h.reject(new Error('transaction rejected')); await h.persisted.catch(() => {}); await Promise.resolve();
    assert.equal(h.events.at(-1).stage, 'persist'); assert.equal(h.events.at(-1).ok, false);
});
function migrationHarness(options = {}) {
    const events = [], requests = [], saved = [], messages = [];
    const files = { 'manifest.json': { type: 'theme-manager-migration', version: options.badVersion ? 2 : 1 },
        'theme-manager.json': { categories: ['imported'], themeMeta: { B: { backgroundName: 'image.png' } } } };
    if (options.avatar) files['avatar-manifest.json'] = { entries: [] };
    if (options.image) files['images/image.png'] = new Uint8Array([1]);
    const context = { Promise, Uint8Array, console: { warn() {} },
        beginDiagnostic: () => ({ step: (stage, detail, level) => events.push({ stage, detail, level }), end: (ok, detail) => events.push({ end: true, ok, ...detail }) }),
        readStoredZip: () => files, jsonBytes: value => value, rewriteMigratedImageUrls() {}, bytesDataUrl: () => 'data:image/png;base64,AQ==',
        load: () => ({ categories: ['existing'], themeMeta: { A: {} } }),
        save: async value => { if (options.persistFails) throw new Error('storage rejected'); saved.push(value); },
        fetch: async (url, init = {}) => { requests.push({ url, method: init.method || 'GET' });
            if (options.networkFails && url.endsWith('/state')) throw new Error('network failed');
            const status = url.endsWith('/state') ? options.getStatus || 200 : url.endsWith('/manifest') ? options.putStatus || 200 : options.imageStatus || 200;
            return { ok: status < 400, status, json: async () => ({ datasetId: options.noDataset ? null : 'dataset', revision: 1, url: '/new-image.png' }) }; },
        invalidateLibraryView() {}, toast: (...args) => messages.push(args), lastAppPage: 'themes',
        renderGrid() { if (options.renderFails) throw new Error('render failed'); } };
    const run = vm.runInNewContext('(' + functionBodyBetween('async function importThemeManagerMigrationZip(', '    function chooseThemeManagerMigrationZip(').trim() + ')', context);
    return { run: () => run({ arrayBuffer: async () => new ArrayBuffer(0) }), events, requests, saved, messages };
}
test('migration records durable merged data before successful avatar requests', async () => {
    const h = migrationHarness({ avatar: true }); await h.run();
    assert.deepEqual(Array.from(h.saved[0].categories), ['existing', 'imported']);
    assert.equal(h.saved[0].themeMeta.B.backgroundName, 'image.png');
    assert.equal(h.requests.length, 2); assert.equal(h.events.at(-1).ok, true); assert.equal(h.events.at(-1).dataPersisted, true);
});
test('migration avatar HTTP and network failures retain durable data and report partial completion', async () => {
    for (const options of [{ getStatus: 503 }, { putStatus: 409 }, { noDataset: true }, { networkFails: true }]) {
        const h = migrationHarness({ avatar: true, ...options }); await h.run();
        assert.equal(h.saved.length, 1); assert.equal(h.events.at(-1).dataPersisted, true);
        assert.equal(h.events.at(-1).ok, false); assert.equal(h.events.at(-1).stage, 'avatar-manifest');
        assert.ok(h.events.some(entry => entry.level === 'W'));
    }
});
test('migration validation, image and persistence failures are logged before any durable success', async () => {
    for (const options of [{ badVersion: true }, { image: true, imageStatus: 500 }, { persistFails: true }]) {
        const h = migrationHarness(options); await assert.rejects(h.run());
        assert.equal(h.saved.length, 0); assert.equal(h.events.at(-1).ok, false); assert.equal(h.events.at(-1).dataPersisted, false);
    }
});
test('migration rendering failures retain the durable diagnostic without changing main errors', async () => {
    const h = migrationHarness({ renderFails: true });
    await assert.rejects(h.run(), error => error.message === 'render failed' && !Object.hasOwn(error, 'themeManagerDataPersisted'));
    assert.equal(h.events.at(-1).stage, 'render'); assert.equal(h.events.at(-1).dataPersisted, true);
});
function editorApplyHarness(options = {}) {
    const events = [], messages = [], traces = [];
    let fixedCallback, backgroundCallback;
    const context = { Promise, console: { error() {} }, window: {}, persist: options.persistFails ? Promise.reject(new Error('persist failed')) : Promise.resolve(),
        settlePairPreference: ok => events.push(['settled', ok]), saveTrace: { end: (ok, detail) => events.push(['save', ok, detail.stage]) },
        editorSession: { completeSave: () => true }, saveTicket: { token: 1, snapshot: {} }, applyTrace: null,
        beginDiagnostic(module, action) { const trace = { action, ends: [] }; traces.push(trace); return { end: (ok, detail) => trace.ends.push({ ok, ...detail }) }; },
        closeSheet: () => events.push(['closed']), sheet: {}, requestedName: 'A', originalEditName: 'A', shared: { category: '' }, originalEditCategory: '',
        refreshedItem: { kind: options.fixed ? 'pair' : 'theme', themeNames: ['A'], key: 'key' },
        getCurrentThemeName: () => 'A', load: () => ({}),
        pairsApi: { getPair: () => ({ preferredVariant: 'night' }), normalizeDayNightPreference: () => ({ mode: 'custom' }), getVariantTheme: () => 'B' },
        applyManualThemeWithBackground(theme, cb) { events.push(['fixed', theme]); fixedCallback = cb; },
        themeAssetsApi: { sync() { events.push(['scripts']); return options.syncRejects ? Promise.reject(new Error('sync rejected')) : Promise.resolve(options.syncResult); } },
        applyBoundBackground(theme, cb) { events.push(['background', theme]); backgroundCallback = cb; return Promise.resolve({ ok: true, reason: 'applied' }); },
        toast: (...args) => messages.push(args), renderCatbar() { if (options.uiThrows) throw new Error('render failed'); },
        refreshSingleItemCard() {}, renderBottomStatus() {}, updateBtn() {},
        handlePersistFailure: () => events.push(['persistFailure']) };
    const start = source.indexOf('Promise.resolve(persist).then', source.indexOf('function finishSave()'));
    const end = source.indexOf('\n            }\n        });\n    }\n\n    function mergeImportedAnnotations', start);
    assert.ok(start > 0 && end > start);
    const promise = vm.runInNewContext('(function () { return ' + source.slice(start, end) + '\n})()', context);
    return { promise, events, messages, traces, fixed: (...args) => fixedCallback(...args), background: (...args) => backgroundCallback(...args) };
}
async function drainMicrotasks() { for (let i = 0; i < 10; i++) await Promise.resolve(); }
test('a missing fixed-version callback does not leave a new save-completion promise pending', async () => {
    const h = editorApplyHarness({ fixed: true }); let settled = false;
    h.promise.then(() => { settled = true; }); await drainMicrotasks();
    assert.equal(settled, true); assert.equal(h.events.filter(entry => entry[0] === 'closed').length, 1);
    assert.equal(h.events.some(entry => entry[0] === 'persistFailure'), false);
    assert.equal(h.traces[0].ends.length, 0); // No callback means no invented host success.
});
test('post-save fixed-version UI errors never become a persistence failure', async () => {
    const h = editorApplyHarness({ fixed: true, uiThrows: true }); await h.promise;
    // Host invokes this callback asynchronously after the durable save chain has ended.
    try { h.fixed(true, 'applied'); } catch (error) { assert.match(error.message, /render failed/); }
    assert.equal(h.events.some(entry => entry[0] === 'persistFailure'), false);
    assert.ok(h.events.some(entry => entry[0] === 'save' && entry[1] === true));
});

test('main observes script results without waiting for a background callback or changing saved feedback', async () => {
    for (const syncResult of [{ ok: true }, { ok: false }, undefined]) {
        const h = editorApplyHarness({ syncResult }); let settled = false;
        h.promise.then(() => { settled = true; }); await drainMicrotasks();
        assert.equal(settled, true); assert.equal(h.messages.length, 0);
        const scripts = h.traces.find(trace => trace.action === '同步已保存的脚本绑定');
        assert.equal(scripts.ends.length, 1); assert.equal(scripts.ends[0].ok, syncResult?.ok === true);
        if (!syncResult) assert.equal(scripts.ends[0].reason, 'superseded-or-unconfirmed');
        h.background(true, 'applied');
        assert.equal(h.messages[0][0], '✨ 已保存');
        assert.equal(h.events.some(entry => entry[0] === 'persistFailure'), false);
    }
});
test('main keeps script rejection diagnostics independent from background and persistence outcomes', async () => {
    const h = editorApplyHarness({ syncRejects: true }); await h.promise; await drainMicrotasks();
    h.background(true, 'applied');
    assert.equal(h.traces.find(trace => trace.action === '同步已保存的脚本绑定').ends[0].ok, false);
    assert.equal(h.traces.find(trace => trace.action === '应用已保存的绑定').ends[0].ok, true);
    assert.equal(h.events.some(entry => entry[0] === 'persistFailure'), false);
});
test('main retains migration GET and PUT flow when an avatar GET returns HTTP error JSON', async () => {
    const h = migrationHarness({ avatar: true, getStatus: 503 }); await h.run();
    assert.deepEqual(h.requests.map(request => request.method), ['GET', 'PUT']);
    assert.equal(h.saved.length, 1); assert.equal(h.events.at(-1).ok, false);
});

test('main fixed-version diagnostic follows the same truthiness as existing saved feedback', async () => {
    const h = editorApplyHarness({ fixed: true }); await h.promise;
    h.fixed(undefined, 'unconfirmed');
    assert.equal(h.traces[0].ends[0].ok, false); assert.equal(h.messages[0][1], true);
});


test('main migration diagnostics retain existing return value and saved feedback even on partial avatar import', async () => {
    const h = migrationHarness({ avatar: true, putStatus: 409 });
    assert.equal(await h.run(), undefined);
    assert.equal(h.messages.at(-1)[0], '迁移包导入完成：图片 0 张，分类和绑定已合并');
    assert.equal(h.events.at(-1).ok, false);
});

test('preview filters both runs, limits results and leaves archived logs untouched', () => {
    let h = harness();
    h.api.record('archived-only-error', null, 'E'); h.api.flush();
    h = harness(h.values);
    h.api.record('previous-warning', null, 'W'); h.api.flush();
    h = harness(h.values);
    h.api.record('current-error', { token: 'PRIVATE_TOKEN' }, 'E');
    h.api.record('current-warning', null, 'W');
    for (let i = 0; i < 100; i++) h.api.record('info-' + i);
    const before = [...h.values], writes = h.writes();
    const issues = h.api.getPreview();
    assert.deepEqual(Array.from(issues.rows, row => [row.message, row.run]), [
        ['current-warning', '本次'], ['current-error', '本次'], ['previous-warning', '上次'],
    ]);
    assert.doesNotMatch(issues.rows[1].details, /PRIVATE_TOKEN/);
    assert.deepEqual(Array.from(h.api.getPreview('error').rows, row => row.message), ['current-error']);
    const all = h.api.getPreview('all');
    assert.equal(all.rows.length, 80); assert.ok(all.matches > all.rows.length);
    assert.equal(all.rows[0].message, 'info-99');
    issues.rows[0].message = 'changed';
    assert.equal(h.api.getPreview().rows[0].message, 'current-warning');
    assert.deepEqual([...h.values], before); assert.equal(h.writes(), writes);
    assert.match(h.api.toText(), /archived-only-error/);
});

test('preview flags protected storage and does not record its own interactions', () => {
    const h = harness(new Map([[KEY, 'invalid JSON']]));
    assert.equal(h.api.getPreview().protectedStorage, true);
    const before = h.api.getPreview('all').matches;
    const target = { closest: selector => selector === '.tm-diagnostics-sheet' || selector.startsWith('.tm-overlay') ? {} : null };
    h.listeners['document:click']({ type: 'click', target });
    h.listeners['document:change']({ type: 'change', target });
    assert.equal(h.api.getPreview('all').matches, before);
});

test('diagnostics sheet renders log text literally, refreshes filters and exports with optional summary fallback', async () => {
    const uiSource = source.slice(source.indexOf('    function diagnosticsEntryHtml()'), source.indexOf('    function openSettingsSheet()'));
    function node(tag) {
        return {
            tag, children: [], dataset: {}, attributes: {}, classList: { add() {} },
            setAttribute(key, value) { this.attributes[key] = value; },
            appendChild(child) { this.children.push(child); },
            set textContent(value) { this.children = []; this.text = value; },
            set innerHTML(_) { assert.fail('log entries must be rendered as text'); },
            focus() { this.focused = true; },
        };
    }
    const nodes = new Map(), filters = [], exported = [], toasts = [];
    const sheet = Object.assign(node('sheet'), {
        isConnected: true, addEventListener() {},
        querySelector(key) { if (!nodes.has(key)) nodes.set(key, node(key)); return nodes.get(key); },
    });
    sheet.querySelector('#tm-log-filter').value = 'issues';
    const trigger = Object.assign(node('button'), { isConnected: true });
    const state = { phase: 'conflict', reason: 'both-present', error: { details: 'PRIVATE_AVATAR_DATA' } };
    const api = {
        getPreview(filter) {
            filters.push(filter);
            return { rows: [{ level: 'E', message: '<img src=x>', details: '<b>literal</b>', repeat: 2 }], matches: 1, cap: 80 };
        },
        export(summary) { exported.push(summary); },
        getSuccessCount() { return 7; },
        clearSuccessful() { assert.fail('cancelled prompt must not clear logs'); },
    };
    const c = {
        global: { ThemeMgrDiagnostics: api, prompt: () => null }, createSheet: () => sheet,
        closeSheet() { sheet.isConnected = false; return true; }, buildDisclosureHtml: () => '',
        stThemeList: [], backgroundPageState: { names: [] }, getServerMode: () => true,
        document: { createElement: node, createDocumentFragment: () => node('fragment') },
        avatarCoordinator: { getState: () => state }, storageApi: { collectDiagnostics() { throw new Error('unavailable'); } },
        toast: (...args) => toasts.push(args),
    };
    vm.runInNewContext(uiSource, c);
    c.openDiagnosticsSheet('avatars', trigger);
    const row = nodes.get('[data-log-list]').children[0].children[0];
    assert.equal(row.children[1].text, '<img src=x>（重复 2 次）');
    assert.equal(row.children[2].children[1].text, '<b>literal</b>');
    assert.match(nodes.get('[data-log-status]').text, /本地和后端均有头像数据/);
    nodes.get('#tm-log-filter').value = 'all'; nodes.get('#tm-log-filter').onchange();
    assert.deepEqual(filters, ['issues', 'all']);
    nodes.get('#tm-clear-success-logs').onclick();
    assert.deepEqual(toasts, []);
    await nodes.get('#tm-export-diagnostics').onclick();
    assert.equal(exported.length, 1); assert.equal(exported[0].page, 'avatars');
    assert.match(exported[0].avatarStorage, /已停止自动接管/);
    assert.doesNotMatch(JSON.stringify(exported[0]), /PRIVATE_AVATAR_DATA/);
    nodes.get('[data-log-close]').onclick();
    assert.equal(trigger.focused, true);
});
