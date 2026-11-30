'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const source = fs.readFileSync(path.join(__dirname, '..', 'index.js'), 'utf8');
const popupStart = source.indexOf('    function openPopup(');
const start = source.indexOf('        // 底栏', popupStart);
const end = source.indexOf('        // 初始排序高亮', start);
assert.ok(popupStart >= 0 && start > popupStart && end > start);
const bindings = source.slice(start, end);
const backgroundIds = ['#tm-bg-refresh', '#tm-bg-upload', '#tm-bg-batch'];

for (let mask = 0; mask < 8; mask++) {
    test(`popup footer keeps settings usable with background control presence mask ${mask}`, () => {
        const calls = [], nodes = new Map();
        function node(id) {
            const handlers = {};
            const element = {
                handlers,
                addEventListener(type, fn) { handlers[type] = fn; },
                classList: { toggle(name, enabled) { calls.push(['toggle', id, name, enabled]); } },
            };
            nodes.set(id, element);
            return element;
        }
        node('#tm-batch-toggle'); node('#tm-bottom-settings'); node('#tm-bottom-status');
        backgroundIds.forEach((id, index) => { if (mask & (1 << index)) node(id); });
        const context = {
            ov: { querySelector(id) { return nodes.get(id) || null; } },
            batchDeleting: false, batchMode: false, batchSelected: new Set(['theme']),
            backgroundPageState: { batchMode: false, selected: new Set(['background']) },
            refreshBackgroundPage() { calls.push(['refresh']); },
            pickBackgroundUploads() { calls.push(['upload']); },
            renderBackgroundPage() { calls.push(['render-background']); },
            renderGrid() { calls.push(['render-grid']); },
            openSettingsSheet() { calls.push(['settings']); },
            getCurrentThemeName() { return context.currentTheme; },
            openEditSheet(theme) { calls.push(['edit', theme]); },
            currentTheme: '',
        };
        assert.doesNotThrow(() => vm.runInNewContext(bindings, context));
        nodes.get('#tm-bottom-settings').handlers.click();
        assert.deepEqual(calls.at(-1), ['settings']);
        nodes.get('#tm-bottom-status').handlers.click();
        assert.equal(calls.filter(call => call[0] === 'edit').length, 0);
        context.currentTheme = 'A';
        nodes.get('#tm-bottom-status').handlers.click();
        assert.deepEqual(calls.at(-1), ['edit', 'A']);
        nodes.get('#tm-batch-toggle').handlers.click();
        assert.equal(context.batchMode, true); assert.equal(context.batchSelected.size, 0);
        if (mask & 1) { nodes.get(backgroundIds[0]).onclick(); assert.deepEqual(calls.at(-1), ['refresh']); }
        if (mask & 2) { nodes.get(backgroundIds[1]).onclick(); assert.deepEqual(calls.at(-1), ['upload']); }
        if (mask & 4) {
            const button = nodes.get(backgroundIds[2]);
            button.onclick();
            assert.equal(context.backgroundPageState.batchMode, true);
            assert.equal(context.backgroundPageState.selected.size, 0);
            assert.deepEqual(calls.at(-2), ['toggle', backgroundIds[2], 'on', true]);
            assert.deepEqual(calls.at(-1), ['render-background']);
            button.onclick(); assert.equal(context.backgroundPageState.batchMode, false);
        }
    });
}
