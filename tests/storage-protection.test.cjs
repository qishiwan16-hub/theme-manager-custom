'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const source = fs.readFileSync(require('node:path').join(__dirname, '..', 'index.js'), 'utf8');
const moduleSource = source.slice(source.indexOf('/* BEGIN MODULE 13/29:'), source.indexOf('/* END MODULE 13/29:'));
const clone = v => v === undefined ? undefined : JSON.parse(JSON.stringify(v));
const data = name => ({ themeMeta: { [name]: { imageData: 'data:image/png;base64,AAAA' } }, categories: ['kept'], bindings: { marker: name } });
const sync = revision => ({ version: 1, localRevision: revision, lastAckRevision: 0, pendingServerSync: false, localUpdatedAt: 1 });
function fakeIDB(records = new Map()) {
    let failBackup = false, failMain = false, failSync = false;
    const db = {
        transaction(_name, mode) {
            const pending = [], writes = [], tx = { error: null };
            let aborted = false;
            tx.abort = () => { aborted = true; queueMicrotask(() => tx.onabort?.()); };
            tx.objectStore = () => ({
                get(key) { const request = {}; pending.push(() => { request.result = clone(records.get(key)); request.onsuccess?.(); }); return request; },
                put(value, key) {
                    if ((key === 'main:recovery' && failBackup) || (key === 'main' && failMain) || (key === 'main:sync-state' && failSync)) {
                        tx.error = Object.assign(new Error('quota'), { name: 'QuotaExceededError' });
                        throw tx.error;
                    }
                    writes.push([key, clone(value)]); return {};
                },
            });
            queueMicrotask(() => {
                try {
                    for (const action of pending) action();
                    if (aborted) return;
                    for (const [key, value] of writes) records.set(key, value);
                    tx.oncomplete?.();
                } catch (error) { tx.error = error; tx.onabort?.(); }
            });
            return tx;
        },
    };
    return { records, setFailBackup(value) { failBackup = value; }, setFailMain(value) { failMain = value; }, setFailSync(value) { failSync = value; },
        open() { const request = {}; queueMicrotask(() => request.onsuccess?.({ target: { result: db } })); return request; } };
}
async function harness({ initial = new Map(), navigator = {}, idb, localStore } = {}) {
    const values = new Map(initial); let failKey = null, now = 1000000;
    const ls = { getItem(key) { return values.has(key) ? values.get(key) : null; },
        setItem(key, value) { if (key === failKey) throw Object.assign(new Error('full'), { name: 'QuotaExceededError' }); values.set(key, value); },
        removeItem(key) { values.delete(key); } };
    const window = { navigator, fetch() { throw new Error('TT must stay local-only'); }, setTimeout, clearTimeout };
    const context = { window, localStorage: ls, console: { warn() {}, log() {} }, setTimeout, clearTimeout };
    if (idb) context.indexedDB = idb;
    vm.runInNewContext(moduleSource, context);
    const api = window.ThemeMgrModules.createStorage({ DB_NAME: 'test', DB_VERSION: 1, STORE_NAME: 'data', DATA_KEY: 'main',
        LS_KEY: 'theme_mgr_v2', tauriTavernLocalOnly: true, IMAGE_FIELD_KEYS: { imageData: true },
        ensureDefaults: value => Object.assign({ themeMeta: {}, categories: [] }, value || {}),
        getPostHeaders: () => ({}), localStore, now: () => now });
    await api.initStorage();
    return { api, values, context, fail(key) { failKey = key; }, advance() { now += 300001; } };
}

test('persistent storage is requested explicitly and reports a granted result', async () => {
    let calls = 0;
    const h = await harness({ navigator: { storage: { persisted: async () => false, persist: async () => { calls++; return true; } } } });
    assert.equal(calls, 0);
    assert.equal(await h.api.requestPersistentStorage(), 'granted'); assert.equal(calls, 1);
    assert.equal(h.api.getProtectionState().persistent, 'granted');
});
test('persistent storage denial, unsupported hosts and errors never block saving', async () => {
    for (const [storage, expected] of [
        [undefined, 'unsupported'],
        [{ persisted: async () => false, persist: async () => false }, 'not-granted'],
        [{ persisted: async () => { throw new Error('unavailable'); } }, 'error'],
    ]) {
        const h = await harness({ navigator: { storage } });
        assert.equal(await h.api.requestPersistentStorage(), expected);
        await h.api.save(data('saved')); assert.ok(h.values.has('theme_mgr_v2:snapshot'));
    }
});
test('already persistent storage does not request permission again', async () => {
    let calls = 0;
    const h = await harness({ navigator: { storage: { persisted: async () => true, persist: () => { calls++; } } } });
    assert.equal(await h.api.requestPersistentStorage(), 'granted'); assert.equal(calls, 0);
});
test('localStorage uses one atomic data/sync record and reloads its latest revision', async () => {
    const h = await harness(); await h.api.save(data('A')); await h.api.save(data('B'));
    const persisted = JSON.parse(h.values.get('theme_mgr_v2:snapshot'));
    assert.equal(persisted.sync.localRevision, 2); assert.ok(persisted.data.themeMeta.B);
    assert.equal(h.values.has('theme_mgr_v2:sync-state'), false);
    const reloaded = await harness({ initial: h.values }); assert.ok(reloaded.api.load().themeMeta.B);
});
test('quota failure preserves durable snapshot, reports unsaved changes and supports retry', async () => {
    const h = await harness(); await h.api.save(data('safe'));
    const before = h.values.get('theme_mgr_v2:snapshot'); h.fail('theme_mgr_v2:snapshot');
    await assert.rejects(h.api.save(data('unsaved')), { code: 'STORAGE_QUOTA_EXCEEDED' });
    assert.equal(h.values.get('theme_mgr_v2:snapshot'), before);
    assert.equal(h.api.getProtectionState().unsavedChanges, true);
    assert.ok(h.api.load().themeMeta.unsaved); h.fail(null);
    await h.api.save(h.api.load()); assert.equal(h.api.getProtectionState().unsavedChanges, false);
});
test('malformed atomic records never fall back to stale legacy data or authorize writes', async () => {
    const initial = new Map([['theme_mgr_v2:snapshot', '{broken'], ['theme_mgr_v2', JSON.stringify(data('stale'))]]);
    const h = await harness({ initial }); await assert.rejects(h.api.save(data('overwrite')));
    assert.equal(h.values.get('theme_mgr_v2:snapshot'), '{broken');
});
test('valid legacy data migrates without deleting the source before a confirmed write', async () => {
    const initial = new Map([['theme_mgr_v2', JSON.stringify(data('legacy'))], ['theme_mgr_v2:sync-state', JSON.stringify(sync(4))]]);
    const h = await harness({ initial }); assert.ok(h.api.load().themeMeta.legacy);
    assert.ok(JSON.parse(h.values.get('theme_mgr_v2:snapshot')).data.themeMeta.legacy);
});
test('an inaccessible IndexedDB is not treated as an empty localStorage backend', async () => {
    const h = await harness({ idb: { open() { throw new Error('denied'); } } });
    await assert.rejects(h.api.save(data('unsafe'))); assert.equal(h.values.size, 0);
});
test('queued writes retain detached snapshots and latest success clears an earlier failure', async () => {
    const writes = []; let rejectNext = false;
    const h = await harness({ localStore: { read: () => ({ status: 'present', data: data('base'), sync: sync(0) }),
        write: async value => { if (rejectNext) { rejectNext = false; throw new Error('fail'); } writes.push(clone(value)); } } });
    rejectNext = true; const one = h.api.save(data('first')); const second = data('second'); const two = h.api.save(second); second.themeMeta.mutated = {};
    await assert.rejects(one); await two;
    assert.ok(writes.at(-1).themeMeta.second); assert.equal(writes.at(-1).themeMeta.mutated, undefined);
    assert.equal(h.api.getProtectionState().pendingWrites, 0); assert.equal(h.api.getProtectionState().unsavedChanges, false);
});
test('IndexedDB preserves the previous durable data and explicit restore keeps the recovery point', async () => {
    const idb = fakeIDB(new Map([['main', data('old')], ['main:sync-state', sync(2)]]));
    const h = await harness({ idb }); await h.api.save(data('new'));
    const old = await h.api.readRecovery(); assert.ok(old.data.themeMeta.old);
    await h.api.restoreRecovery(); assert.ok(h.api.load().themeMeta.old);
    assert.ok(idb.records.get('main').themeMeta.old); assert.ok((await h.api.readRecovery()).data.themeMeta.old);
});
test('optional backup quota failure does not prevent committing primary IndexedDB data', async () => {
    const idb = fakeIDB(); const h = await harness({ idb });
    await h.api.save(data('first')); h.advance(); idb.setFailBackup(true); await h.api.save(data('second'));
    assert.ok(idb.records.get('main').themeMeta.second);
    assert.equal(h.api.getProtectionState().backup.status, 'error');
});
test('synchronous IndexedDB put error aborts the transaction and preserves durable main/sync', async () => {
    const idb = fakeIDB(new Map([['main', data('old')], ['main:sync-state', sync(3)]]));
    const h = await harness({ idb }); idb.setFailSync(true);
    await assert.rejects(h.api.save(data('lost')));
    assert.ok(idb.records.get('main').themeMeta.old); assert.equal(idb.records.get('main:sync-state').localRevision, 3);
});
test('explicit restore can recover malformed primary data without authorizing unrelated saves first', async () => {
    const recovery = { version: 1, savedAt: 100, data: data('rescued'), sync: sync(5) };
    const h = await harness({ initial: new Map([['theme_mgr_v2:snapshot', 'broken'], ['theme_mgr_v2:recovery', JSON.stringify(recovery)]]) });
    await assert.rejects(h.api.save(data('bad'))); await h.api.restoreRecovery();
    assert.ok(h.api.load().themeMeta.rescued); assert.ok(JSON.parse(h.values.get('theme_mgr_v2:snapshot')).data.themeMeta.rescued);
});
test('explicit persistence handles a persist-only host and reports a missing request API accurately', async () => {
    const onlyPersist = await harness({ navigator: { storage: { persist: () => true } } });
    assert.equal(await onlyPersist.api.requestPersistentStorage(), 'granted');
    const onlyQuery = await harness({ navigator: { storage: { persisted: () => false } } });
    assert.equal(await onlyQuery.api.requestPersistentStorage(), 'unsupported');
});
test('both synchronous and asynchronous persistent permission errors are contained', async () => {
    for (const persist of [() => { throw new Error('blocked'); }, () => Promise.reject(new Error('blocked'))]) {
        const h = await harness({ navigator: { storage: { persisted: () => false, persist } } });
        assert.equal(await h.api.requestPersistentStorage(), 'error'); await h.api.save(data('saved'));
    }
});
test('a late initialization query cannot overwrite the result of an explicit persistence request', async () => {
    let finishInitial, calls = 0;
    const h = await harness({ navigator: { storage: { persisted: () => ++calls === 1 ? new Promise(resolve => { finishInitial = resolve; }) : false, persist: () => true } } });
    assert.equal(await h.api.requestPersistentStorage(), 'granted'); finishInitial(false);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(h.api.getProtectionState().persistent, 'granted');
});
test('restore rejects a changed recovery point instead of restoring an unconfirmed snapshot', async () => {
    const snapshot = { version: 1, savedAt: 100, data: data('snapshot'), sync: sync(1) };
    const h = await harness({ initial: new Map([['theme_mgr_v2:recovery', JSON.stringify(snapshot)]]) });
    const before = h.values.get('theme_mgr_v2:snapshot');
    await assert.rejects(h.api.restoreRecovery(99), /恢复点已更新/);
    assert.equal(h.values.get('theme_mgr_v2:snapshot'), before);
    await h.api.save(data('still-writable'));
});
test('UI completion callbacks run only after the actual save resolves and never on rejection', async () => {
    const helper = source.slice(source.indexOf('    function saveThen('), source.indexOf('    function downloadJsonBlob('));
    let resolveSave, rejectSave, completed = 0;
    const context = { save: () => new Promise((resolve, reject) => { resolveSave = resolve; rejectSave = reject; }), console: { warn() {} } };
    vm.runInNewContext(helper, context);
    const first = context.saveThen({}, () => completed++);
    await Promise.resolve(); assert.equal(completed, 0); resolveSave(); await first; assert.equal(completed, 1);
    const second = context.saveThen({}, () => completed++);
    await Promise.resolve(); rejectSave(new Error('full')); await second; assert.equal(completed, 1);
});

test('failed restore leaves current data and recovery point intact and releases its write guard', async () => {
    const snapshot = { version: 1, savedAt: 100, data: data('recovery'), sync: sync(1) };
    const idb = fakeIDB(new Map([['main', data('current')], ['main:sync-state', sync(2)], ['main:recovery', snapshot]]));
    const h = await harness({ idb }); idb.setFailMain(true);
    await assert.rejects(h.api.restoreRecovery());
    assert.ok(h.api.load().themeMeta.current); assert.ok(idb.records.get('main').themeMeta.current);
    assert.ok(idb.records.get('main:recovery').data.themeMeta.recovery);
    idb.setFailMain(false); await h.api.save(data('after-failure'));
    assert.ok(idb.records.get('main').themeMeta['after-failure']);
});

test('reopening does not rotate an existing localStorage recovery point during initialization', async () => {
    const current = { version: 1, savedAt: 200, data: data('current'), sync: sync(2) };
    const recovery = { version: 1, savedAt: 100, data: data('older'), sync: sync(1) };
    const h = await harness({ initial: new Map([['theme_mgr_v2:snapshot', JSON.stringify(current)], ['theme_mgr_v2:recovery', JSON.stringify(recovery)]]) });
    assert.ok((await h.api.readRecovery()).data.themeMeta.older);
    assert.ok(h.api.load().themeMeta.current);
});

test('UI save helper captures data immediately and distinguishes rendering failure from write failure', async () => {
    const helper = source.slice(source.indexOf('    function saveThen('), source.indexOf('    function downloadJsonBlob('));
    const messages = []; let captured;
    const context = { save: value => { captured = clone(value); return Promise.resolve(); },
        console: { warn(message) { messages.push(message); } }, toast(message) { messages.push(message); } };
    vm.runInNewContext(helper, context);
    const value = data('before');
    const write = context.saveThen(value, () => { throw new Error('render'); });
    value.themeMeta.after = {};
    assert.ok(captured.themeMeta.before); assert.equal(captured.themeMeta.after, undefined);
    await write; assert.ok(messages.some(message => message.includes('已保存')));
    assert.ok(messages.every(message => !message.includes('尚未持久化')));
});

test('TT IndexedDB save detaches queued data without serializing embedded preview images', async () => {
    const idb = fakeIDB();
    const h = await harness({ idb });
    vm.runInNewContext('JSON.stringify = function () { throw new Error("image serialization during IndexedDB save"); };', h.context);
    const next = data('large');
    next.themeMeta.large.imageData += 'ABCD'.repeat(262144);
    const expectedImage = next.themeMeta.large.imageData;
    const write = h.api.save(next);
    next.themeMeta.large.imageData = 'changed after click';
    next.categories.push('changed after click');
    await write;
    assert.equal(idb.records.get('main').themeMeta.large.imageData, expectedImage);
    assert.deepEqual(idb.records.get('main').categories, ['kept']);
    assert.equal(h.api.getProtectionState().unsavedChanges, false);
});
