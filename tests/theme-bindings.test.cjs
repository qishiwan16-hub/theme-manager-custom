'use strict';
// Run with: node --test tests/theme-bindings.test.cjs
// Exercises the shipped single file with mocked browser and public helper APIs.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const source = fs.readFileSync(path.join(__dirname, '..', 'index.js'), 'utf8');
const clone = value => JSON.parse(JSON.stringify(value));
const assetSource = source.slice(source.indexOf('// Theme asset bindings:'), source.indexOf('/* BEGIN MODULE 26/29:'));
function moduleSource(number) {
    return source.slice(source.indexOf(`/* BEGIN MODULE ${number}/29:`), source.indexOf(`/* END MODULE ${number}/29:`));
}
function events() {
    const handlers = new Map();
    return {
        addEventListener(name, handler) { if (!handlers.has(name)) handlers.set(name, new Set()); handlers.get(name).add(handler); },
        removeEventListener(name, handler) { handlers.get(name)?.delete(handler); },
        emit(name, event = {}) { for (const handler of [...(handlers.get(name) || [])]) handler(event); },
        count(name) { return handlers.get(name)?.size || 0; },
    };
}
function harness({ trees = [], data = { themeMeta: {} }, session = new Map(), helper = true } = {}) {
    let currentTrees = clone(trees), updates = 0, rejectUpdate = false, ignoreUpdate = false;
    const logs = [], messages = [], sheets = [], timers = new Map();
    const document = Object.assign(events(), { getElementById: () => null });
    const window = Object.assign(events(), {
        document,
        ThemeMgrDiagnostics: { recordOperation(action, success, details) { logs.push({ action, success, details: clone(details) }); } },
        sessionStorage: { getItem(key) { return session.get(key); }, setItem(key, value) { session.set(key, value); } },
        setInterval(fn) { const id = timers.size + 1; timers.set(id, fn); return id; },
        clearInterval(id) { timers.delete(id); },
    });
    if (helper) window.TavernHelper = {
        getScriptTrees(options) { assert.equal(options.type, 'global'); return clone(currentTrees); },
        updateScriptTreesWith(updater, options) {
            assert.equal(options.type, 'global'); updates++;
            if (rejectUpdate) throw new Error('update rejected');
            const next = updater(clone(currentTrees));
            if (!ignoreUpdate) currentTrees = clone(next).map((item, i) => item.id ? item : { ...item, id: 'generated-' + i });
            return clone(currentTrees);
        },
    };
    function createSheet(html) {
        const nodes = new Map();
        const sheet = {
            html, isConnected: true,
            querySelector(selector) {
                if (selector === '[data-create-folder]' && !html.includes('data-create-folder')) return null;
                if (!nodes.has(selector)) nodes.set(selector, { innerHTML: '', value: '', dataset: {}, checked: false });
                return nodes.get(selector);
            },
            querySelectorAll(selector) {
                const attribute = selector.slice(1, -1);
                const key = attribute.replace(/^data-/, '').replace(/-([a-z])/g, (_, letter) => letter.toUpperCase());
                const text = html + [...nodes.values()].map(node => node.innerHTML).join('');
                return [...text.matchAll(new RegExp(attribute + '="(\\d+)"', 'g'))].map(match => {
                    const id = selector + ':' + match[1];
                    if (!nodes.has(id)) nodes.set(id, { dataset: { [key]: match[1] }, checked: text.includes(attribute + '="' + match[1] + '" checked') });
                    return nodes.get(id);
                });
            },
        };
        sheets.push(sheet); return sheet;
    }
    const opts = {
        load: () => data,
        esc: text => String(text ?? '').replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('"', '&quot;'),
        toast: (...message) => messages.push(message),
        createSheet,
        closeSheet(sheet, options = {}) { if (!options.force && sheet.guard && sheet.guard('programmatic') === false) return false; sheet.isConnected = false; return true; },
        setBeforeClose(sheet, guard) { sheet.guard = guard; },
        backgrounds: () => ({ buildBackgroundBindHtml: name => String(name), openBackgroundPickerSheet(name, onPick) { opts.onPick = onPick; } }),
    };
    const context = vm.createContext({ window, console, setTimeout, clearTimeout });
    vm.runInContext(assetSource, context);
    const ns = window.ThemeMgrModules, api = ns.createThemeAssets(opts);
    return {
        window, document, context, ns, api, opts, data, logs, messages, sheets, session,
        trees: () => currentTrees, updates: () => updates,
        reject(value) { rejectUpdate = value; }, ignore(value) { ignoreUpdate = value; },
        async tick() { for (const fn of [...timers.values()]) fn(); await Promise.resolve(); },
    };
}
const binding = (...ids) => ({ folderId: 'folder', folderName: '美化脚本', scripts: ids.map(id => ({ id, name: id })) });
function fixtures() {
    return [{ type: 'script', id: 'unrelated', enabled: true, content: 'untouched' }, {
        type: 'folder', id: 'folder', name: '美化脚本', enabled: false, icon: 'icon', scripts: [
            { type: 'script', id: 'a', name: 'A', enabled: false, content: 'A content', data: { custom: 1 } },
            { type: 'script', id: 'b', name: 'B', enabled: false, content: 'B content' },
            { type: 'script', id: 'already-on', enabled: true, content: 'C content' },
            { type: 'script', id: 'other', enabled: false, content: 'D content' },
        ],
    }];
}
const script = (h, id) => h.trees()[1].scripts.find(item => item.id === id);
const themeData = () => ({ themeMeta: { A: { scriptBinding: binding('a', 'already-on') }, B: { scriptBinding: binding('b') }, none: {} } });

test('legacy background migrates; order, uniqueness and explicit default survive normalization', () => {
    const { ns } = harness();
    assert.deepEqual(clone(ns.themeAssets.normalize({ backgroundName: 'old.png' })).backgroundNames, ['old.png']);
    const meta = ns.themeAssets.normalize({ backgroundNames: ['b', '', null, 'a', 'b'], defaultBackgroundName: 'a' });
    assert.deepEqual(clone(meta.backgroundNames), ['b', 'a']); assert.equal(meta.backgroundName, 'a');
    meta.backgroundNames.splice(1, 1); ns.themeAssets.normalize(meta); assert.equal(meta.defaultBackgroundName, 'b');
    meta.backgroundNames = []; ns.themeAssets.normalize(meta); assert.equal(meta.backgroundName, '');
});

test('imports merge ordered pools while preserving the current default and clone script references', () => {
    const { ns } = harness(), incoming = { backgroundNames: ['b', 'c'], defaultBackgroundName: 'c', scriptBinding: binding('a') };
    const meta = ns.themeAssets.merge({ backgroundName: 'a' }, incoming);
    assert.deepEqual(clone(meta.backgroundNames), ['a', 'b', 'c']); assert.equal(meta.backgroundName, 'a');
    incoming.scriptBinding.scripts[0].name = 'changed'; assert.equal(meta.scriptBinding.scripts[0].name, 'a');
    const imported = ns.themeAssets.merge({}, incoming); assert.equal(imported.backgroundName, 'c');
});

test('invalid imported script IDs are rejected and duplicate IDs are removed', () => {
    const { ns } = harness();
    const meta = ns.themeAssets.normalize({ scriptBinding: { folderId: 'folder', scripts: [null, {}, { id: 'a' }, { id: 'a' }, { id: 2 }] } });
    assert.deepEqual(clone(meta.scriptBinding.scripts), [{ id: 'a', name: 'a' }]);
    assert.equal(ns.themeAssets.normalize({ scriptBinding: { folderId: null, scripts: [] } }).scriptBinding, null);
});

test('metadata import and annotation detection include both new binding types', () => {
    const h = harness(); vm.runInContext(moduleSource('07'), h.context);
    const metadata = h.ns.themeMetadata, data = { categories: [], themeMeta: {} };
    metadata.mergeImported(data, ['new'], { new: { backgroundNames: ['a', 'b'], defaultBackgroundName: 'b', scriptBinding: binding('a') } }, []);
    assert.deepEqual(clone(data.themeMeta.new.backgroundNames), ['a', 'b']); assert.equal(data.themeMeta.new.backgroundName, 'b');
    assert.equal(metadata.hasMeaningfulAnnotation(data.themeMeta.new), true);
});

test('zero or one background resolves without showing a picker', async () => {
    const h = harness(); assert.equal(await h.api.chooseBackground({}), '');
    assert.equal(await h.api.chooseBackground({ backgroundName: 'single' }), 'single'); assert.equal(h.sheets.length, 0);
});

for (const close of ['cancel', 'backdrop', 'Escape', 'back']) test('background picker uses the default on ' + close, async () => {
    const h = harness(), meta = { backgroundNames: ['first', 'default'], defaultBackgroundName: 'default' };
    const promise = h.api.chooseBackground(meta), sheet = h.sheets[0];
    if (close === 'cancel') sheet.querySelector('[data-default]').onclick();
    if (close === 'backdrop') sheet.guard('backdrop');
    if (close === 'Escape') h.document.emit('keydown', { key: 'Escape', preventDefault() {}, stopImmediatePropagation() {} });
    if (close === 'back') h.window.emit('popstate');
    assert.equal(await promise, 'default'); assert.equal(sheet.isConnected, false);
    assert.equal(h.document.count('keydown'), 0); assert.equal(h.window.count('popstate'), 0);
    assert.equal(meta.defaultBackgroundName, 'default');
});

test('choosing a temporary background never changes the saved default', async () => {
    const h = harness(), meta = { backgroundNames: ['a', 'b'], defaultBackgroundName: 'b' };
    const result = h.api.chooseBackground(meta); h.sheets[0].querySelectorAll('[data-choice]')[0].onclick();
    assert.equal(await result, 'a'); assert.equal(meta.defaultBackgroundName, 'b');
});

test('background editor appends uniquely, changes the default and falls back after deletion', () => {
    const h = harness(), meta = { backgroundName: 'a' }; let changes = 0;
    h.api.editBackgrounds(meta, () => changes++); const sheet = h.sheets[0];
    sheet.querySelector('[data-add]').onclick(); h.opts.onPick('b'); h.opts.onPick('b');
    assert.deepEqual(clone(meta.backgroundNames), ['a', 'b']);
    const click = dataset => sheet.onclick({ target: { closest: () => ({ dataset, hasAttribute: name => name === 'data-default' && Object.hasOwn(dataset, 'default') }) } });
    click({ default: '1' }); assert.equal(meta.backgroundName, 'b');
    click({ remove: '1' }); assert.equal(meta.backgroundName, 'a');
    click({ remove: '0' }); assert.equal(meta.backgroundName, ''); assert.equal(changes, 4);
});

test('switching enables only current managed bindings and disables prior managed scripts', async () => {
    const original = fixtures(), h = harness({ trees: original, data: themeData() });
    await h.api.sync('A'); assert.equal(h.trees()[1].enabled, false); assert.equal(script(h, 'a').enabled, true);
    assert.equal(script(h, 'b').enabled, false); assert.equal(script(h, 'already-on').enabled, true);
    await h.api.sync('B'); assert.equal(script(h, 'a').enabled, false); assert.equal(script(h, 'b').enabled, true);
    await h.api.sync('none'); assert.equal(h.trees()[1].enabled, false); assert.equal(script(h, 'a').enabled, false);
    assert.equal(script(h, 'b').enabled, false); assert.equal(script(h, 'already-on').enabled, false); assert.equal(script(h, 'other').enabled, false);
    assert.ok(h.logs.some(item => item.details.status === 'enabled-state-only'));
});

test('initial selection without bindings disables every managed script only', async () => {
    const h = harness({ trees: fixtures(), data: themeData() });
    script(h, 'b').enabled = true; script(h, 'other').enabled = true;
    await h.api.sync('none');
    assert.equal(script(h, 'a').enabled, false); assert.equal(script(h, 'b').enabled, false);
    assert.equal(script(h, 'already-on').enabled, false); assert.equal(script(h, 'other').enabled, true);
});

test('switching scripts never changes the folder or unrelated child states', async () => {
    const original = fixtures(), h = harness({ trees: original, data: themeData() });
    await h.api.sync('A');
    assert.equal(h.trees()[1].enabled, false);
    assert.equal(script(h, 'a').enabled, true);
    assert.equal(script(h, 'already-on').enabled, true);
    await h.api.sync('none');
    assert.equal(h.trees()[1].enabled, false);
    assert.equal(script(h, 'a').enabled, false);
    assert.equal(script(h, 'b').enabled, false);
    assert.equal(script(h, 'already-on').enabled, false);
    assert.equal(script(h, 'other').enabled, false);
});

test('switching scripts leaves folder and unrelated child states unchanged', async () => {
    const original = fixtures(), h = harness({ trees: original, data: themeData() });
    await h.api.sync('A');
    assert.equal(h.trees()[1].enabled, false);
    assert.equal(script(h, 'a').enabled, true);
    assert.equal(script(h, 'already-on').enabled, true);
    await h.api.sync('none');
    assert.equal(h.trees()[1].enabled, false);
    assert.equal(script(h, 'a').enabled, false);
    assert.equal(script(h, 'b').enabled, false);
    assert.equal(script(h, 'already-on').enabled, false);
    assert.equal(script(h, 'other').enabled, false);
});

test('managed scripts follow theme selection while unmanaged manual state is preserved', async () => {
    const h = harness({ trees: fixtures(), data: themeData() }); await h.api.sync('A');
    script(h, 'a').enabled = false; script(h, 'already-on').enabled = false; script(h, 'other').enabled = true;
    await h.tick(); await h.api.sync('A');
    assert.equal(script(h, 'a').enabled, true); assert.equal(script(h, 'already-on').enabled, true); assert.equal(script(h, 'other').enabled, true);
    await h.api.sync('none'); assert.equal(script(h, 'already-on').enabled, false);
    script(h, 'other').enabled = true; await h.tick(); await h.api.sync('A');
    assert.equal(script(h, 'a').enabled, true); assert.equal(script(h, 'other').enabled, true);
});

test('unmanaged scripts keep their state when managed scripts are switched off', async () => {
    const h = harness({ trees: fixtures(), data: themeData() }); await h.api.sync('A');
    script(h, 'other').enabled = true; await h.tick(); await h.api.sync('none');
    assert.equal(h.trees()[1].enabled, false); assert.equal(script(h, 'other').enabled, true);
    assert.equal(script(h, 'a').enabled, false);
});

test('missing target folder is reported and previous managed scripts are restored', async () => {
    const data = themeData(); data.themeMeta.missing = { scriptBinding: { folderId: 'gone', scripts: [{ id: 'x', name: 'x' }] } };
    const h = harness({ trees: fixtures(), data }); await h.api.sync('A'); await h.api.sync('missing');
    assert.equal(script(h, 'a').enabled, false); assert.equal(h.trees()[1].enabled, false);
    assert.ok(h.logs.some(item => !item.success && item.details.missing?.length)); assert.equal(h.messages.length, 1);
});

test('missing helper never rejects theme completion and existing bindings can still be cleared', async () => {
    const h = harness({ helper: false, data: themeData() }); await assert.doesNotReject(h.api.sync('A'));
    assert.equal(h.logs.at(-1).success, false); let changed = 'unchanged';
    await h.api.editScripts(binding('a'), value => { changed = value; });
    h.sheets.at(-1).querySelector('[data-clear]').onclick(); assert.equal(changed, null);
});

test('stale requests are skipped and queued requests leave the latest binding active', async () => {
    const h = harness({ trees: fixtures(), data: themeData() });
    await h.api.sync('A', () => false); assert.equal(h.updates(), 0);
    await Promise.all([h.api.sync('A'), h.api.sync('B')]);
    assert.equal(script(h, 'a').enabled, false); assert.equal(script(h, 'b').enabled, true);
    await h.api.sync('none'); assert.equal(h.trees()[1].enabled, false);
});

test('failed helper writes do not lose ownership needed for a later restoration', async () => {
    const h = harness({ trees: fixtures(), data: themeData() }); await h.api.sync('A');
    h.reject(true); await assert.doesNotReject(h.api.sync('B')); h.reject(false);
    await h.api.sync('none'); const restored = h.trees(); assert.equal(restored[1].enabled, false); assert.equal(script(h, 'a').enabled, false); assert.equal(script(h, 'already-on').enabled, false);
});

test('enabled state is read back and an ignored write is reported as a failure', async () => {
    const h = harness({ trees: fixtures(), data: themeData() }); h.ignore(true); await h.api.sync('A');
    assert.equal(h.logs.at(-1).success, false); assert.ok(h.logs.at(-1).details.missing.some(item => item.includes('开关未生效')));
});

test('ownership survives a refresh in the same browser session', async () => {
    const h = harness({ trees: fixtures(), data: themeData() }); await h.api.sync('A');
    const refreshed = harness({ trees: h.trees(), data: themeData(), session: h.session });
    await refreshed.api.sync('none'); assert.equal(script(refreshed, 'a').enabled, false); assert.equal(script(refreshed, 'already-on').enabled, false);
});

test('background runtime applies default, temporary override, common fallback and supersession', async () => {
    const data = { themeMeta: { A: { backgroundNames: ['a', 'b'], defaultBackgroundName: 'b' }, none: {} }, commonBackgroundName: 'common' };
    const h = harness({ data }); vm.runInContext(moduleSource('26'), h.context);
    const bg = { background_settings: {} }; const element = { style: {} }; let saved = 0;
    h.document.getElementById = id => id === 'bg1' ? element : null;
    const runtime = h.ns.createBackgrounds({ ...h.opts, load: () => data, save() { saved++; }, setControlValue() {}, themeRuntime: { isApplyCurrent: () => true }, loadBackgroundModules: () => Promise.resolve([bg, { saveSettingsDebounced() {} }]) });
    const apply = (name, override, isCurrent) => new Promise(resolve => runtime.applyBoundBackground(name, (ok, reason) => resolve({ ok, reason }), isCurrent, override));
    await apply('A'); assert.equal(bg.background_settings.name, 'b');
    await apply('A', 'a'); assert.equal(bg.background_settings.name, 'a'); assert.equal(data.themeMeta.A.defaultBackgroundName, 'b');
    await apply('none'); assert.equal(bg.background_settings.name, 'common');
    assert.equal((await apply('A', 'b', () => false)).reason, 'superseded'); assert.equal(bg.background_settings.name, 'common');
    h.window.emit('theme-manager-background-deleted', { detail: { name: 'b' } }); await Promise.resolve();
    assert.deepEqual(clone(data.themeMeta.A.backgroundNames), ['a']); assert.equal(data.themeMeta.A.backgroundName, 'a'); assert.equal(saved, 1);
    h.window.emit('theme-manager-background-deleted', { detail: { name: 'a' } }); await Promise.resolve();
    assert.equal(data.themeMeta.A.backgroundName, ''); await apply('A'); assert.equal(bg.background_settings.name, 'common');
});

test('day/night assets remain independent and editor dirty checking includes binding changes', () => {
    const h = harness(); vm.runInContext(moduleSource('08'), h.context);
    const snapshot = { variants: { day: { backgroundNames: ['day'], scriptBinding: binding('a') }, night: { backgroundNames: ['night'], scriptBinding: binding('b') } } };
    const session = h.ns.editorDraft.createSession(snapshot); assert.equal(session.isDirty(snapshot), false);
    snapshot.variants.day.backgroundNames.push('day-2'); assert.equal(session.isDirty(snapshot), true);
    assert.deepEqual(snapshot.variants.night.backgroundNames, ['night']);
    const ticket = session.beginSave(snapshot); snapshot.variants.day.scriptBinding.scripts.push({ id: 'b' });
    assert.equal(ticket.snapshot.variants.day.scriptBinding.scripts.length, 1);
});


function wireMain(h) {
    const operations = [];
    let requestId = 0;
    const runtime = {
        applyThemeAndWait(name) { operations.push(['theme', name]); requestId++; return Promise.resolve({ requestId }); },
        isApplyCurrent(id) { return id === requestId; },
    };
    Object.assign(h.context, {
        themeRuntime: runtime, themeAssetsApi: h.api, manualBackgroundIntent: 0,
        pendingVerifiedManualThemes: Object.create(null), bindingController: null, avatarRuntime: null,
        scheduleManagerAppearanceSync() {},
        getCurrentThemeName() { return operations.filter(op => op[0] === 'theme').at(-1)?.[1] || ''; },
        peekMeta(data, name) { return data.themeMeta[name] || {}; }, load: () => h.data,
        backgroundsApi: {
            finishApplyTheme(name, cb, ok, id, selected) { operations.push(['background', name, selected]); cb(ok); },
        },
    });
    const begin = source.indexOf('    function applyTheme(themeName, cb, selectedBackground)');
    const end = source.indexOf('    function handleBindingApplyError', begin);
    vm.runInContext(source.slice(begin, end), h.context);
    const finish = source.indexOf('    function finishApplyTheme(themeName, cb, ok, requestId, selectedBackground)');
    // The first match includes the backgrounds module's function. Select the main wrapper explicitly.
    const mainFinish = source.indexOf('    function finishApplyTheme(themeName, cb, ok, requestId, selectedBackground) {\n        return backgroundsApi', finish);
    vm.runInContext(source.slice(mainFinish, source.indexOf('    function setThemeControlValue', mainFinish)), h.context);
    return { operations, apply: (name, manual = true) => new Promise(resolve => {
        h.context[manual ? 'applyManualTheme' : 'applyTheme'](name, (ok, reason) => resolve({ ok, reason }));
    }) };
}

test('main switching waits for the picker, then cancellation continues through theme, background and scripts', async () => {
    const data = themeData(); data.themeMeta.A.backgroundNames = ['first', 'default']; data.themeMeta.A.defaultBackgroundName = 'default';
    const h = harness({ trees: fixtures(), data }), main = wireMain(h);
    const result = main.apply('A'); assert.equal(main.operations.length, 0);
    h.sheets[0].guard('backdrop'); assert.equal((await result).ok, true);
    assert.deepEqual(main.operations, [['theme', 'A'], ['background', 'A', 'default']]);
    assert.equal(script(h, 'a').enabled, true);
    const sheetsBefore = h.sheets.length; await main.apply('B', false);
    assert.equal(h.sheets.length, sheetsBefore); assert.equal(script(h, 'b').enabled, true);
});

test('an automatic switch supersedes an older pending manual background choice', async () => {
    const data = themeData(); data.themeMeta.A.backgroundNames = ['a', 'b'];
    const h = harness({ trees: fixtures(), data }), main = wireMain(h);
    const pending = main.apply('A'); await main.apply('B', false);
    h.sheets[0].querySelector('[data-default]').onclick(); assert.equal((await pending).reason, 'superseded');
    assert.deepEqual(main.operations.map(op => op[1]), ['B', 'B']); assert.equal(script(h, 'b').enabled, true);
});

test('a missing helper reports partial script failure while the main theme switch succeeds', async () => {
    const h = harness({ data: themeData(), helper: false }), main = wireMain(h);
    const result = await main.apply('A'); assert.equal(result.ok, true); assert.equal(result.reason, 'scripts-failed');
    assert.equal(main.operations[0][0], 'theme'); assert.equal(main.operations[1][0], 'background');
});

test('an empty script selection does not require an installed helper', async () => {
    const h = harness({ helper: false, data: { themeMeta: { A: { scriptBinding: binding() } } } });
    const result = await h.api.sync('A'); assert.equal(result.ok, true); assert.equal(h.messages.length, 0);
});

test('script picker uses folder IDs, leaves ambiguous same-name folders unselected and preserves renamed bindings', async () => {
    const first = fixtures()[1], second = { ...clone(first), id: 'second' };
    const h = harness({ trees: [first, second] }); let changed;
    await h.api.editScripts(null, value => { changed = value; });
    const sheet = h.sheets[0]; assert.equal(sheet.querySelector('[data-folder]').value, '');
    sheet.querySelector('[data-folder]').value = 'second'; sheet.querySelector('[data-folder]').onchange();
    const input = sheet.querySelectorAll('[data-script]')[0]; input.checked = true; input.onchange();
    assert.equal(changed.folderId, 'second'); assert.equal(changed.scripts[0].id, 'a');
    const renamed = harness({ trees: [{ ...first, name: 'renamed' }] });
    await renamed.api.editScripts(binding('a'), () => {});
    assert.equal(renamed.sheets[0].querySelector('[data-folder]').value, 'folder');
});

test('dedicated folder creation is explicit and never duplicates an existing folder', async () => {
    const h = harness(); await h.api.editScripts(null, () => {}); assert.equal(h.trees().length, 0);
    await h.sheets[0].querySelector('[data-create-folder]').onclick();
    assert.equal(h.trees().length, 1); assert.equal(h.trees()[0].name, '美化脚本'); assert.equal(h.trees()[0].enabled, false);
    await h.api.editScripts(null, () => {}); assert.equal(h.sheets.at(-1).querySelector('[data-create-folder]'), null);
});

test('successful native background deletion emits a binding update, rejected deletion does not', async () => {
    let response = { ok: true, status: 200 }; const received = [];
    const window = Object.assign(events(), { document: { getElementById: () => null }, location: { href: 'http://localhost:8000/' }, fetch: async () => response });
    window.URL = URL;
    window.CustomEvent = class { constructor(type, options) { this.type = type; this.detail = options.detail; } };
    window.dispatchEvent = event => window.emit(event.type, event);
    window.addEventListener('theme-manager-background-deleted', event => received.push(event.detail.name));
    const context = vm.createContext({ window, performance, URL, CustomEvent: class { constructor(type, options) { this.type = type; this.detail = options.detail; } } });
    const boundary = source.indexOf('/* BEGIN MODULE 01/29:');
    assert.ok(boundary > 0);
    vm.runInContext(source.slice(0, boundary), context);
    const options = { method: 'POST', body: JSON.stringify({ bg: 'deleted.png' }) };
    await window.fetch('/api/backgrounds/delete', options); assert.deepEqual(received, ['deleted.png']);
    response = { ok: false, status: 500 }; await window.fetch('/api/backgrounds/delete', options);
    assert.deepEqual(received, ['deleted.png']);
});


test('theme bundle export preserves ordered backgrounds, the default and script references without sharing mutable data', () => {
    const h = harness();
    const start = source.indexOf('    function cleanThemeMetaForBundle(');
    Object.assign(h.context, { cloneJson: clone });
    vm.runInContext(source.slice(start, source.indexOf('    function buildThemeMetaForBundle', start)), h.context);
    const original = { backgroundNames: ['a', 'b'], defaultBackgroundName: 'b', backgroundName: 'b', scriptBinding: binding('a', 'b') };
    const bundled = h.context.cleanThemeMetaForBundle(original);
    const imported = h.ns.themeAssets.merge({}, clone(bundled));
    assert.deepEqual(clone(imported.backgroundNames), ['a', 'b']); assert.equal(imported.backgroundName, 'b');
    bundled.scriptBinding.scripts[0].name = 'changed'; assert.equal(original.scriptBinding.scripts[0].name, 'a');
});

test('background annotation export/import round-trips a pool and keeps legacy single-background files compatible', async () => {
    const h = harness({ data: { themeMeta: { A: { backgroundNames: ['a', 'b'], defaultBackgroundName: 'b', backgroundName: 'b' } } } });
    let exported, imported, input, saves = 0;
    Object.assign(h.context, {
        load: () => h.data, cloneJson: clone,
        downloadJsonBlob(name, value) { exported = clone(value); }, toast() {},
        document: { createElement() { input = { files: [{}], click() {} }; return input; } },
        readJsonFile: async () => ({ data: imported }), save() { saves++; }, refreshBackgroundPage() {},
    });
    let start = source.indexOf('    function exportBackgroundAnnotations()');
    vm.runInContext(source.slice(start, source.indexOf('    function openBackgroundSettingsSheet()', start)), h.context);
    h.context.exportBackgroundAnnotations(); assert.equal(exported.themeBindings.A, 'b');
    assert.deepEqual(exported.themeBackgroundPools.A.backgroundNames, ['a', 'b']);
    h.data.themeMeta = {}; imported = exported;
    h.context.importBackgroundAnnotations(); input.onchange();
    for (let i = 0; i < 5; i++) await Promise.resolve();
    assert.equal(saves, 1); assert.deepEqual(clone(h.data.themeMeta.A.backgroundNames), ['a', 'b']); assert.equal(h.data.themeMeta.A.backgroundName, 'b');
    imported = { type: 'theme-manager-background-annotations', version: 1, themeBindings: { legacy: 'old.png' } };
    h.context.importBackgroundAnnotations(); input.onchange();
    for (let i = 0; i < 5; i++) await Promise.resolve();
    assert.deepEqual(clone(h.data.themeMeta.legacy.backgroundNames), ['old.png']);
});


test('card switch confirmation includes the display name and respects confirm or cancel', () => {
    const h = harness(); const prompts = []; let accepted = false;
    h.window.confirm = message => { prompts.push(message); return accepted; };
    h.context.global = h.window;
    const start = source.indexOf('    function confirmThemeSwitch(displayName)');
    vm.runInContext(source.slice(start, source.indexOf('    function applyManualTheme(', start)), h.context);
    assert.equal(h.context.confirmThemeSwitch('测试美化'), false);
    accepted = true; assert.equal(h.context.confirmThemeSwitch('测试美化'), true);
    assert.ok(prompts.every(message => message.includes('测试美化')));
    assert.ok(source.includes('if (!confirmThemeSwitch(item.name || themeName)) return;\n            applyManualTheme(themeName'));
});

function customHarness(preferredVariant = '') {
    const data = themeData();
    data.dayNightPreference = { mode: 'custom' };
    const h = harness({ trees: fixtures(), data });
    vm.runInContext(moduleSource('09'), h.context);
    const pairs = h.ns.themePairs;
    assert.equal(pairs.createPair(data, { id: 'pair', name: 'Pair', dayTheme: 'A', nightTheme: 'B', preferredVariant }).ok, true);
    Object.assign(h.context, {
        pairsApi: pairs, customPairVariants: Object.create(null), pendingPairPreferences: Object.create(null), colorSchemeWatcher: null,
        resolveConfiguredDayNightVariant: () => 'day',
    });
    const start = source.indexOf('    function getPreferredPairVariant(');
    vm.runInContext(source.slice(start, source.indexOf('    function persistDayNightPreference', start)), h.context);
    const main = wireMain(h);
    return { h, pairs, main, apply: () => new Promise(resolve => h.context.applyManualTheme('A', (ok, reason) => resolve({ ok, reason }), { kind: 'pair', pairId: 'pair' })) };
}

test('custom mode is preserved and does not use the schedule fallback', () => {
    const { h, pairs } = customHarness();
    assert.equal(pairs.normalizeDayNightPreference({ mode: 'custom' }).mode, 'custom');
    assert.equal(pairs.resolveDayNightVariant({ mode: 'custom' }, 'night', { getHours: () => 12, getMinutes: () => 0 }), 'night');
    for (const mode of ['system', 'manual', 'schedule']) assert.equal(pairs.normalizeDayNightPreference({ mode }).mode, mode);
    assert.equal(h.context.getPreferredPairVariant('pair'), 'day');
});

test('pair preference is independent, normalized and included in creation and export/import', () => {
    const { h, pairs } = customHarness('night');
    assert.equal(pairs.createPair(h.data, { id: 'other', name: 'Other', dayTheme: 'C', nightTheme: 'D', preferredVariant: 'invalid' }).ok, true);
    assert.equal(pairs.getPair(h.data, 'other').preferredVariant, '');
    assert.equal(pairs.getPair(h.data, 'pair').preferredVariant, 'night');
    const exported = pairs.exportPairs(h.data, ['A', 'B', 'C', 'D']);
    const target = { themeMeta: {} }; pairs.importPairs(target, clone(exported), ['A', 'B', 'C', 'D']);
    assert.equal(pairs.getPair(target, 'pair').preferredVariant, 'night');
    pairs.getPairForWrite(target, 'other').preferredVariant = 'day';
    assert.equal(pairs.getPair(target, 'pair').preferredVariant, 'night');
    assert.equal(pairs.getPair(h.data, 'other').preferredVariant, '');
});

for (const close of ['cancel', 'backdrop', 'Escape', 'back']) {
    test('asking for a version: ' + close + ' abandons all changes and removes listeners', async () => {
        const { h, main, pairs, apply } = customHarness();
        const before = clone(h.data); const pending = apply();
        assert.equal(main.operations.length, 0); assert.equal(h.sheets.length, 1);
        const sheet = h.sheets[0];
        if (close === 'cancel') sheet.querySelector('[data-cancel]').onclick();
        if (close === 'backdrop') sheet.guard('backdrop');
        if (close === 'Escape') h.document.emit('keydown', { key: 'Escape', preventDefault() {}, stopImmediatePropagation() {} });
        if (close === 'back') h.window.emit('popstate');
        assert.equal((await pending).reason, 'cancelled');
        assert.equal(main.operations.length, 0); assert.equal(h.updates(), 0);
        assert.deepEqual(clone(h.data), before); assert.equal(pairs.getPair(h.data, 'pair').preferredVariant, '');
        assert.equal(h.document.count('keydown'), 0); assert.equal(h.window.count('popstate'), 0);
    });
}

test('combined picker changes background pools with the version and applies only on confirmation', async () => {
    const { h, main, apply, pairs } = customHarness();
    Object.assign(h.data.themeMeta.A, { backgroundNames: ['day-1', 'day-2'], defaultBackgroundName: 'day-2' });
    Object.assign(h.data.themeMeta.B, { backgroundNames: ['night-1', 'night-2'], defaultBackgroundName: 'night-1' });
    const before = clone(h.data), pending = apply(), sheet = h.sheets[0];
    assert.match(sheet.querySelector('[data-backgrounds]').innerHTML, /day-2/);
    const version = sheet.querySelector('[data-version]'); version.value = 'night'; version.onchange();
    assert.doesNotMatch(sheet.querySelector('[data-backgrounds]').innerHTML, /day-/);
    const radio = sheet.querySelectorAll('[data-background]')[1]; radio.checked = true; radio.onchange();
    assert.equal(main.operations.length, 0); assert.equal(h.updates(), 0);
    sheet.querySelector('[data-confirm]').onclick(); assert.equal((await pending).ok, true);
    assert.deepEqual(main.operations, [['theme', 'B'], ['background', 'B', 'night-2']]);
    assert.equal(script(h, 'b').enabled, true); assert.equal(script(h, 'a').enabled, false);
    assert.deepEqual(clone(h.data), before); assert.equal(pairs.getPair(h.data, 'pair').preferredVariant, '');
    assert.equal(h.context.getPreferredPairVariant('pair'), 'night');
    const again = apply(); assert.equal(h.sheets.length, 2); h.sheets[1].querySelector('[data-cancel]').onclick(); await again;
});

test('unassigned version without multiple backgrounds still requires confirmation', async () => {
    const { h, main, apply } = customHarness();
    const pending = apply(); assert.equal(h.sheets.length, 1); assert.equal(main.operations.length, 0);
    assert.equal(h.sheets[0].querySelector('[data-backgrounds]').innerHTML, '');
    h.sheets[0].querySelector('[data-confirm]').onclick(); assert.equal((await pending).ok, true);
    assert.equal(main.operations[0][1], 'A');
});

test('fixed version without multiple backgrounds applies directly without prompting', async () => {
    const { h, main, apply } = customHarness('night');
    assert.equal((await apply()).ok, true); assert.equal(h.sheets.length, 0);
    assert.deepEqual(main.operations, [['theme', 'B'], ['background', 'B', '']]);
});

for (const close of ['cancel', 'backdrop', 'Escape', 'back']) {
    test('fixed version with backgrounds: ' + close + ' uses the version default and continues', async () => {
        const { h, main, apply } = customHarness('night');
        Object.assign(h.data.themeMeta.B, { backgroundNames: ['one', 'two'], defaultBackgroundName: 'two' });
        const pending = apply(), sheet = h.sheets[0]; assert.equal(main.operations.length, 0);
        assert.doesNotMatch(sheet.html, /data-version/);
        if (close === 'cancel') sheet.querySelector('[data-default]').onclick();
        if (close === 'backdrop') sheet.guard('backdrop');
        if (close === 'Escape') h.document.emit('keydown', { key: 'Escape', preventDefault() {}, stopImmediatePropagation() {} });
        if (close === 'back') h.window.emit('popstate');
        assert.equal((await pending).ok, true);
        assert.deepEqual(main.operations, [['theme', 'B'], ['background', 'B', 'two']]);
    });
}

test('automatic application supersedes a pending combined picker without persisting the selection', async () => {
    const { h, main, apply } = customHarness(); const pending = apply();
    await main.apply('none', false); h.sheets[0].querySelector('[data-confirm]').onclick();
    assert.equal((await pending).reason, 'superseded');
    assert.deepEqual(main.operations.map(op => op[1]), ['none', 'none']);
    assert.equal(Object.keys(h.context.customPairVariants).length, 0);
});

test('failed custom application restores the previous runtime version choice', async () => {
    const { h, apply } = customHarness();
    const previous = { variant: 'night' }; h.context.customPairVariants.pair = previous;
    h.context.themeRuntime.applyThemeAndWait = () => Promise.reject(Object.assign(new Error('expected rejection'), { code: 'test-rejection' }));
    const pending = apply(); h.sheets[0].querySelector('[data-confirm]').onclick();
    assert.equal((await pending).ok, false); assert.equal(h.context.customPairVariants.pair, previous);
});

test('runtime custom choice is visible while the native application is pending', async () => {
    const { h, main, apply } = customHarness(); let release;
    const original = h.context.themeRuntime.applyThemeAndWait;
    h.context.themeRuntime.applyThemeAndWait = name => new Promise(resolve => { release = () => original(name).then(resolve); });
    const pending = apply(), sheet = h.sheets[0], version = sheet.querySelector('[data-version]');
    version.value = 'night'; version.onchange(); sheet.querySelector('[data-confirm]').onclick();
    await Promise.resolve(); assert.equal(main.operations.length, 0);
    assert.equal(h.context.getPreferredPairVariant('pair'), 'night');
    release(); assert.equal((await pending).ok, true);
});

test('pair preference participates in editor draft snapshots and cancel leaves the baseline intact', () => {
    const h = harness(); vm.runInContext(moduleSource('08'), h.context);
    const original = { preferredVariant: '', variants: { day: {}, night: {} } };
    const draft = clone(original), session = h.ns.editorDraft.createSession(original);
    draft.preferredVariant = 'night'; assert.equal(session.isDirty(draft), true);
    const ticket = session.beginSave(draft); draft.preferredVariant = 'day';
    assert.equal(ticket.snapshot.preferredVariant, 'night'); session.failSave(ticket.token);
    session.invalidate(); assert.deepEqual(clone(session.getBaseline()), original);
    const editor = source.slice(source.indexOf('    function openEditSheet('), source.indexOf('    function openEditSheet(') + 65000);
    assert.ok(editor.includes("preferredVariant: pair ? sheet.querySelector('#tm-pair-preferred-variant').value : ''"));
    const variantHandler = editor.slice(editor.indexOf('        if (pair) {\n            sheet.querySelectorAll(\'.tm-day-night-toggle button\')'), editor.indexOf('        function handleFile(f)'));
    assert.ok(variantHandler.includes('loadVariantDraft(variant)'));
    assert.ok(!variantHandler.includes('applyManualTheme')); assert.ok(!variantHandler.includes('persistManualDayNightVariant'));
});

test('fixed version is hidden from reconciliation until persistence succeeds, and restored on failure', () => {
    const { h, pairs } = customHarness('day');
    let settle = h.context.beginPairPreferenceSave('pair');
    pairs.getPairForWrite(h.data, 'pair').preferredVariant = 'night';
    assert.equal(h.context.getPreferredPairVariant('pair'), 'day');
    settle(false); assert.equal(pairs.getPair(h.data, 'pair').preferredVariant, 'day');
    assert.equal(h.context.getPreferredPairVariant('pair'), 'day');
    settle = h.context.beginPairPreferenceSave('pair');
    pairs.getPairForWrite(h.data, 'pair').preferredVariant = 'night';
    assert.equal(h.context.getPreferredPairVariant('pair'), 'day');
    settle(true); assert.equal(h.context.getPreferredPairVariant('pair'), 'night');
    settle(false); assert.equal(pairs.getPair(h.data, 'pair').preferredVariant, 'night');
});

test('real binding reconciliation preserves a pending and completed temporary version', async () => {
    const { h, pairs, main, apply } = customHarness();
    vm.runInContext(moduleSource('11'), h.context);
    const bindings = h.ns.themeBindings; assert.ok(bindings);
    h.data.bindings = { manualTarget: { kind: 'day-night', pairId: 'pair' } };
    let automatic = 0, saves = 0, release;
    const controller = bindings.createController({
        load: () => h.data, save: () => { saves++; }, getContext: () => ({}),
        getCurrentThemeName: () => h.context.getCurrentThemeName(),
        makeTargetForTheme: () => ({ kind: 'day-night', pairId: 'pair' }),
        resolveTargetTheme: target => pairs.getVariantTheme(h.data, target.pairId, h.context.getPreferredPairVariant(target.pairId)),
        applyTheme: () => { automatic++; },
    });
    h.context.bindingController = controller;
    const original = h.context.themeRuntime.applyThemeAndWait;
    h.context.themeRuntime.applyThemeAndWait = name => new Promise(resolve => { release = () => original(name).then(resolve); });
    const pending = apply(), sheet = h.sheets[0], version = sheet.querySelector('[data-version]');
    version.value = 'night'; version.onchange(); sheet.querySelector('[data-confirm]').onclick();
    await Promise.resolve(); let outcome;
    controller.reconcile((ok, result) => { assert.equal(ok, true); outcome = result; });
    assert.equal(outcome.pendingIntent, true); assert.equal(outcome.themeName, 'B'); assert.equal(automatic, 0);
    release(); assert.equal((await pending).ok, true);
    controller.reconcile(); assert.equal(automatic, 0); assert.equal(main.operations[0][1], 'B');
    assert.equal(pairs.getPair(h.data, 'pair').preferredVariant, ''); assert.equal(saves, 0);
});

for (const scope of ['character', 'chat']) test(`real ${scope} binding resolves its own group's saved preference during another group selection`, () => {
    const { h, pairs } = customHarness('day'); vm.runInContext(moduleSource('11'), h.context);
    pairs.createPair(h.data, { id: 'other', name: 'Other', dayTheme: 'C', nightTheme: 'D', preferredVariant: 'night' });
    const bindings = h.ns.themeBindings, context = { characters: [{ avatar: 'character.png', name: 'Character' }], characterId: 0, chatId: 'chat', chatMetadata: { integrity: 'chat-key' } };
    h.data.bindings = { manualTarget: { kind: 'day-night', pairId: 'pair' } };
    assert.equal(bindings.setBinding(h.data, scope, context, { kind: 'day-night', pairId: 'other' }).ok, true);
    const applied = [], controller = bindings.createController({
        load: () => h.data, save: () => {}, getContext: () => context,
        getCurrentThemeName: () => 'A',
        makeTargetForTheme: () => ({ kind: 'day-night', pairId: 'pair' }),
        resolveTargetTheme: target => pairs.getVariantTheme(h.data, target.pairId, h.context.getPreferredPairVariant(target.pairId)),
        applyTheme: (name, callback) => { applied.push(name); callback(true); },
    });
    assert.equal(controller.getCurrentState().resolution.scope, scope);
    controller.reconcile(); assert.equal(applied.pop(), 'D');
    const settle = h.context.beginPairPreferenceSave('other');
    pairs.getPairForWrite(h.data, 'other').preferredVariant = 'day';
    controller.reconcile(); assert.equal(applied.pop(), 'D');
    settle(false); controller.reconcile(); assert.equal(applied.pop(), 'D');
    assert.equal(h.context.getPreferredPairVariant('pair'), 'day');
});

test('manual pair clicks cannot use a fixed version before its persistence succeeds', async () => {
    const { h, pairs, main, apply } = customHarness('day');
    let settle = h.context.beginPairPreferenceSave('pair');
    pairs.getPairForWrite(h.data, 'pair').preferredVariant = 'night';
    assert.equal((await apply()).ok, true); assert.equal(h.sheets.length, 0); assert.equal(main.operations[0][1], 'A');
    settle(false); assert.equal(pairs.getPair(h.data, 'pair').preferredVariant, 'day');
    settle = h.context.beginPairPreferenceSave('pair');
    pairs.getPairForWrite(h.data, 'pair').preferredVariant = 'night'; settle(true);
    main.operations.length = 0;
    assert.equal((await apply()).ok, true); assert.equal(main.operations[0][1], 'B');
});

test('pending change from ask to fixed still asks, and cancel applies nothing', async () => {
    const { h, pairs, main, apply } = customHarness();
    const settle = h.context.beginPairPreferenceSave('pair');
    pairs.getPairForWrite(h.data, 'pair').preferredVariant = 'night';
    const pending = apply(); assert.equal(h.sheets.length, 1);
    h.sheets[0].querySelector('[data-cancel]').onclick();
    assert.equal((await pending).ok, false); assert.equal(main.operations.length, 0);
    settle(false); assert.equal(pairs.getPair(h.data, 'pair').preferredVariant, '');
});

test('TT editor snapshots keep image strings without JSON serialization and remain detached', () => {
    const h = harness(); vm.runInContext(moduleSource('01') + moduleSource('08'), h.context);
    const image = 'data:image/png;base64,' + 'ABCD'.repeat(262144);
    const draft = { variants: { day: { imageData: image, backgroundNames: ['old'], crop: { x: 1 } } } };
    // Throw on serialization: covers both snapshot cloning and dirty checks.
    vm.runInContext('JSON.stringify = function () { throw new Error("image serialization during editing"); };', h.context);
    const detached = h.ns.themeSchema.cloneValue(draft);
    const session = h.ns.editorDraft.createSession(detached);
    assert.equal(session.isDirty(draft), false);
    draft.variants.day.backgroundNames.push('new');
    assert.equal(session.isDirty(draft), true);
    assert.deepEqual(clone(detached.variants.day.backgroundNames), ['old']);
    const ticket = session.beginSave(draft);
    draft.variants.day.crop.x = 2;
    assert.equal(ticket.snapshot.variants.day.crop.x, 1);
    assert.equal(ticket.snapshot.variants.day.imageData, image);
    assert.equal(session.completeSave(ticket.token, ticket.snapshot), true);
    assert.equal(session.isDirty(ticket.snapshot), false);
    assert.equal(session.isDirty(draft), true);
});

test('TT editor dirty checking ignores object key order and catches nested image and array changes', () => {
    const h = harness(); vm.runInContext(moduleSource('08'), h.context);
    const session = h.ns.editorDraft.createSession({ imageData: 'old', names: ['a', 'b'], optional: undefined });
    assert.equal(session.isDirty({ names: ['a', 'b'], imageData: 'old' }), false);
    assert.equal(session.isDirty({ names: ['b', 'a'], imageData: 'old' }), true);
    assert.equal(session.isDirty({ names: ['a', 'b'], imageData: 'new' }), true);
});

test('TT binding cards request lazy thumbnails instead of original backgrounds', () => {
    const h = harness(); vm.runInContext(moduleSource('26'), h.context);
    const runtime = h.ns.createBackgrounds({ ...h.opts, imageLoader: { PLACEHOLDER_SRC: 'placeholder' } });
    const html = runtime.buildBackgroundBindHtml('large #1.png');
    assert.ok(html.includes('/thumbnail?type=bg&amp;file=large%20%231.png'));
    assert.ok(html.includes('loading="lazy"'));
    assert.ok(!html.includes('background-image'));
    assert.ok(!html.includes('backgrounds/'));
});

test('TT unavailable thumbnails never fall back to full-size original images', async () => {
    const h = harness(); vm.runInContext(moduleSource('26'), h.context);
    let fetches = 0, originalPaths = 0;
    h.window.fetch = async () => { fetches++; return { ok: false }; };
    h.window.__TAURITAVERN_BACKGROUND_PATH__ = () => { originalPaths++; return '/huge-original'; };
    const runtime = h.ns.createBackgrounds({ ...h.opts, imageLoader: { PLACEHOLDER_SRC: 'placeholder' } });
    assert.equal(await runtime.getBackgroundThumbnailSource('large.png'), 'placeholder');
    assert.equal(await runtime.getBackgroundThumbnailSource('large.png'), 'placeholder');
    assert.equal(fetches, 1); assert.equal(originalPaths, 0);
});

test('TT saving an unchanged current background does not reapply it or resave host settings', async () => {
    const data = { themeMeta: { A: { backgroundName: 'same.png' } } };
    const h = harness({ data }); vm.runInContext(moduleSource('26'), h.context);
    let assignments = 0, hostSaves = 0;
    let current = 'url("backgrounds/same.png")';
    const element = { style: { get backgroundImage() { return current; }, set backgroundImage(value) { assignments++; current = value; } } };
    h.document.getElementById = id => id === 'bg1' ? element : null;
    const bg = { background_settings: { name: 'same.png', url: current } };
    const runtime = h.ns.createBackgrounds({ ...h.opts, load: () => data, setControlValue() {},
        loadBackgroundModules: async () => [bg, { saveSettingsDebounced() { hostSaves++; } }] });
    const apply = () => new Promise(resolve => runtime.applyBoundBackground('A', resolve));
    assert.equal(await apply(), true); assert.equal(assignments, 0); assert.equal(hostSaves, 0);
    current = 'url("backgrounds/other.png")';
    assert.equal(await apply(), true); assert.equal(assignments, 1); assert.equal(hostSaves, 1);
});

test('script sync reports supersession before work and inside a delayed updater', async () => {
    const h = harness({ trees: fixtures(), data: themeData() });
    assert.equal((await h.api.sync('A', () => false)).reason, 'superseded'); assert.equal(h.updates(), 0);
    let current = true;
    const update = h.window.TavernHelper.updateScriptTreesWith;
    h.window.TavernHelper.updateScriptTreesWith = function (fn, options) { current = false; return update(fn, options); };
    assert.equal((await h.api.sync('A', () => current)).reason, 'superseded');
    assert.equal(script(h, 'a').enabled, false);
});

function backgroundHarness(extra = {}) {
    const h = harness({ data: themeData() }); vm.runInContext(moduleSource('26'), h.context);
    const settings = { name: '', url: '' }, bg = { style: {} }; let loads = 0, saves = 0;
    h.document.getElementById = id => id === 'bg1' ? bg : null;
    const options = { load: () => h.data, save: () => Promise.resolve(), toast: (...args) => h.messages.push(args),
        getCurrentThemeName: () => 'A', setControlValue() {}, getPostHeaders: () => Promise.resolve({}),
        loadBackgroundModules: () => { loads++; return Promise.resolve([{ background_settings: settings }, { saveSettingsDebounced() { saves++; } }]); }, ...extra };
    const api = h.ns.createBackgrounds(options);
    return { ...h, api, settings, bg, options, loads: () => loads, saves: () => saves };
}
test('background saves use cached modules and report scheduled rather than durable host persistence', async () => {
    const h = backgroundHarness();
    assert.equal((await h.api.applyBackgroundName('one.jpg')).hostSave, 'scheduled-not-confirmed');
    await h.api.applyBackgroundName('two.jpg'); assert.equal(h.loads(), 1); assert.equal(h.saves(), 2);
});
test('failed background module load is cached and visual fallback is explicit', async () => {
    let loads = 0; const h = backgroundHarness({ loadBackgroundModules() { loads++; throw new Error('module unavailable'); } });
    assert.equal((await h.api.applyBackgroundName('one.jpg')).reason, 'visual-only');
    assert.equal((await h.api.applyBackgroundName('two.jpg')).reason, 'visual-only'); assert.equal(loads, 1);
    assert.match(h.bg.style.backgroundImage, /two\.jpg/);
});
test('failed host save is retried for the same background even if DOM and settings already match', async () => {
    let attempts = 0; const settings = {};
    const h = backgroundHarness({ loadBackgroundModules: () => [{ background_settings: settings }, { saveSettingsDebounced() { if (++attempts === 1) throw new Error('save failed'); } }] });
    assert.equal((await h.api.applyBackgroundName('one.jpg')).reason, 'visual-only');
    assert.equal((await h.api.applyBackgroundName('one.jpg')).hostSave, 'scheduled-not-confirmed'); assert.equal(attempts, 2);
    assert.equal((await h.api.applyBackgroundName('one.jpg')).reason, 'unchanged'); assert.equal(attempts, 2);
});
test('background DOM exceptions are returned as failures', async () => {
    const h = backgroundHarness(); Object.defineProperty(h.bg.style, 'backgroundImage', { set() { throw new Error('DOM rejected'); } });
    const result = await h.api.applyBackgroundName('one.jpg'); assert.equal(result.ok, false); assert.equal(result.reason, 'visual-apply-failed');
});
test('new background application and a no-background selection cancel older pending work', async () => {
    let resolve; const h = backgroundHarness({ loadBackgroundModules: () => new Promise(r => { resolve = r; }) });
    const old = h.api.applyBackgroundName('old.jpg'); await Promise.resolve();
    const next = h.api.applyBackgroundName('new.jpg'); await Promise.resolve();
    resolve([{ background_settings: h.settings }, { saveSettingsDebounced() {} }]);
    assert.equal((await old).reason, 'superseded'); assert.equal((await next).ok, true); assert.match(h.bg.style.backgroundImage, /new\.jpg/);
    let release; const k = backgroundHarness({ loadBackgroundModules: () => new Promise(r => { release = r; }) });
    const pending = k.api.applyBackgroundName('stale.jpg'); await Promise.resolve();
    assert.equal((await k.api.applyBoundBackground('unbound')).reason, 'no-background');
    release([{ background_settings: k.settings }, { saveSettingsDebounced() {} }]);
    assert.equal((await pending).reason, 'superseded'); assert.equal(k.bg.style.backgroundImage, undefined);
});
test('rename distinguishes a completed server rename from failed binding persistence and calls back once', async () => {
    const h = backgroundHarness({ save() { throw new Error('persist denied'); } });
    h.data.themeMeta.A.backgroundNames = ['old.jpg']; h.data.themeMeta.A.defaultBackgroundName = 'old.jpg';
    h.window.fetch = async () => ({ ok: true }); let calls = 0;
    const result = await h.api.renameBackgroundOnServer('old.jpg', 'new.jpg', () => { calls++; });
    assert.equal(result.renamed, true); assert.equal(result.ok, false); assert.equal(result.reason, 'binding-save-failed'); assert.equal(calls, 1);
    assert.equal(h.settings.name, '');
    assert.deepEqual(h.data.themeMeta.A.backgroundNames, ['old.jpg']);
    assert.equal(h.data.themeMeta.A.defaultBackgroundName, 'old.jpg');
    assert.equal(Object.hasOwn(h.data.themeMeta.A, 'backgroundName'), false);
});

test('failed asynchronous rename persistence preserves a newer concurrent background binding and script ownership', async () => {
    let rejectSave, entered = false;
    const h = backgroundHarness({ save() { entered = true; return new Promise((resolve, reject) => { rejectSave = reject; }); } });
    const meta = h.data.themeMeta.A;
    meta.backgroundNames = ['old.jpg']; meta.defaultBackgroundName = 'old.jpg';
    const scripts = meta.scriptBinding;
    h.window.fetch = async () => ({ ok: true });
    let calls = 0;
    const pending = h.api.renameBackgroundOnServer('old.jpg', 'new.jpg', () => { calls++; });
    for (let i = 0; i < 30 && !entered; i++) await Promise.resolve();
    assert.equal(entered, true);
    meta.backgroundNames = ['concurrent.jpg']; meta.defaultBackgroundName = 'concurrent.jpg'; meta.backgroundName = 'concurrent.jpg';
    rejectSave(new Error('transaction aborted'));
    const result = await pending;
    assert.equal(result.reason, 'binding-save-failed'); assert.equal(result.renamed, true); assert.equal(calls, 1);
    assert.deepEqual(meta.backgroundNames, ['concurrent.jpg']); assert.equal(meta.defaultBackgroundName, 'concurrent.jpg');
    assert.equal(meta.backgroundName, 'concurrent.jpg'); assert.equal(meta.scriptBinding, scripts);
    assert.equal(h.loads(), 0); assert.equal(h.saves(), 0);
});

test('batch favorites use an explicit selected-state action and separate the category control', () => {
    const star = source.indexOf('id="tm-batch-star"');
    assert.notEqual(star, -1);
    const toolbarStart = source.lastIndexOf('<div class="tm-batch-acts">', star);
    assert.match(source.slice(toolbarStart, star), /tm-batch-category/);
    assert.match(source, /shouldStar = selectedItems\.some\(function \(item\) \{ return !getItemMeta\(dd, item\)\.starred; \}\)/);
    assert.match(source, /tm-batch-category\{margin-right:/);
});
