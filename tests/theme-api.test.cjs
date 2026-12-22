'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const source = fs.readFileSync(path.join(__dirname, '..', 'index.js'), 'utf8');
const start = source.indexOf('/* BEGIN MODULE 02/29:');
const end = source.indexOf('/* END MODULE 02/29:', start);
assert.ok(start >= 0 && end > start);
const moduleSource = source.slice(start, end);
function harness(fetchImpl) {
    const traces = [];
    const window = { fetch: fetchImpl, ThemeMgrLogger: {
        info(...args) { traces.push(args); }, warn(...args) { traces.push(args); }, error(...args) { traces.push(args); },
    }, ThemeMgrModules: { themeSchema: {
        isPlainObject(value) {
            if (!value || Object.prototype.toString.call(value) !== '[object Object]') return false;
            const proto = Object.getPrototypeOf(value);
            if (proto === null || proto === Object.prototype) return true;
            if (Object.getPrototypeOf(proto) !== null || !Object.prototype.hasOwnProperty.call(proto, 'constructor')) return false;
            return typeof proto.constructor === 'function' &&
                Function.prototype.toString.call(proto.constructor) === Function.prototype.toString.call(Object);
        },
        isUsableTheme(theme, name) { return this.isPlainObject(theme) && theme.name === name; },
        isLazyThemePlaceholder() { return false; },
    } } };
    vm.runInNewContext(moduleSource, { window, console, Promise, Object, Array, Error, JSON });
    const api = window.ThemeMgrModules.createThemeApi();
    api.traces = traces;
    return api;
}
const inventory = { themes: [{ name: 'A', custom_css: 'body{}' }] };
const response = (body, ok = true, status = 200) => ({ ok, status, json: async () => body });

test('settings inventory accepts plain objects created in another JavaScript realm', async () => {
    const foreignInventory = vm.runInNewContext('({ themes: [{ name: "A", custom_css: "body{}" }] })');
    const api = harness(async () => response(foreignInventory));
    assert.deepEqual(JSON.parse(JSON.stringify(await api.getSettingsInventory({ targetName: 'A' }))), JSON.parse(JSON.stringify(foreignInventory.themes)));
});

test('settings inventory returns the lightweight GET promise to callers', async () => {
    const calls = [];
    const api = harness(async (url, options) => { calls.push([url, options]); return response(inventory); });
    const pending = api.getSettingsInventory({ targetName: 'A' });
    assert.equal(typeof pending.then, 'function');
    assert.deepEqual(JSON.parse(JSON.stringify(await pending)), inventory.themes);
    assert.equal(calls.length, 1); assert.equal(calls[0][0], '/api/plugins/theme-manager-custom/themes');
});

test('settings inventory returns fallback request promise after lightweight endpoint failure', async () => {
    const calls = [];
    const api = harness(async (url, options) => {
        calls.push([url, options]);
        if (url === '/api/plugins/theme-manager-custom/themes') return response({}, false, 404);
        if (url === '/csrf-token') return response({ token: 'csrf' });
        return response(inventory);
    });
    assert.deepEqual(JSON.parse(JSON.stringify(await api.getSettingsInventory())), inventory.themes);
    assert.deepEqual(calls.map(call => call[0]), ['/api/plugins/theme-manager-custom/themes', '/csrf-token', '/api/settings/get']);
});

test('raw requester path also returns its settings request promise', async () => {
    const api = harness(async () => response({ token: 'csrf' }));
    const raw = async (url, options) => response(url === '/api/settings/get' ? inventory : { token: 'csrf' });
    const pending = api.getRawSettingsInventory(raw);
    assert.equal(typeof pending.then, 'function');
    assert.deepEqual(JSON.parse(JSON.stringify(await pending)), inventory.themes);
});

test('raw inventory failure logs endpoint, channel, response shape, and target match', async () => {
    const api = harness(async () => response({ settings: {}, themes: 'not-an-array' }));
    const raw = async () => response({ settings: {}, themes: 'not-an-array' });
    await assert.rejects(api.getRawSettingsInventory(raw, { targetName: 'A' }), error => {
        assert.equal(error.code, 'inventory-invalid');
        assert.equal(error.details.endpoint, '/api/settings/get');
        assert.equal(error.details.channel, 'bridge.rawFetch');
        assert.equal(error.details.themesType, 'string');
        assert.deepEqual(JSON.parse(JSON.stringify(error.details.targetNames)), ['A']);
        return true;
    });
    const rejected = api.traces.find(entry => entry[0].includes('response rejected by inventory validation'));
    assert.ok(rejected);
    assert.equal(rejected[1].endpoint, '/api/settings/get');
    assert.equal(rejected[1].themesType, 'string');
    assert.equal(rejected[1].structureChecks.plainObjectCheck, true);
    assert.equal(rejected[1].structureChecks.ownsThemes, true);
    assert.equal(rejected[1].structureChecks.themesIsArray, false);
    assert.equal(rejected[1].targetPresent, 'no');
});
