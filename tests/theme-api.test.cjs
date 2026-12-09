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
    const window = { fetch: fetchImpl, ThemeMgrModules: { themeSchema: {
        isPlainObject(value) { return value !== null && typeof value === 'object' && !Array.isArray(value); },
        isUsableTheme(theme, name) { return this.isPlainObject(theme) && theme.name === name; },
        isLazyThemePlaceholder() { return false; },
    } } };
    vm.runInNewContext(moduleSource, { window, console, Promise, Object, Array, Error, JSON });
    return window.ThemeMgrModules.createThemeApi();
}
const inventory = { themes: [{ name: 'A', custom_css: 'body{}' }] };
const response = (body, ok = true, status = 200) => ({ ok, status, json: async () => body });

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
