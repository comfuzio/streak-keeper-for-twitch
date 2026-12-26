/*! Streak Keeper for Twitch | (c) 2026 e-arena.gr | Source-available, see LICENSE.txt. */
// Tests for background.js: run it in a sandbox with a fake browser and a fake clock.
// Usage: node tests/background.test.js [folder with background.js]   (default: the repository root)
const fs = require('fs');
const vm = require('vm');
const path = require('path');

const SRC = fs.readFileSync(path.join(process.argv[2] || path.join(__dirname, "..") , "background.js"), 'utf8');
const realSetTimeout = setTimeout;

let NOW = new Date(2026, 11, 8, 9, 0, 0).getTime(); // 09:00 local
class FakeDate extends Date {
  constructor(...a) { if (a.length) super(...a); else super(NOW); }
  static now() { return NOW; }
}
const advance = (ms) => { NOW += ms; };
const setHour = (h) => { const d = new Date(NOW); d.setHours(h, 0, 0, 0); NOW = d.getTime() + 86400000; };

// ---- chrome mock
const store = {};
const tabs = new Map();
let nextTab = 100;
const listeners = { msg: [], removed: [], alarm: [], installed: [], startup: [] };
const calls = { activated: [], reload: 0, removed: [] };
let liveMap = {}; // name -> streamId or null
let gqlFail = false;
let liveSince = {}; // name -> ms start time
let gqlBodies = [];

const clone = (x) => (x === undefined ? undefined : JSON.parse(JSON.stringify(x)));
const chrome = {
  storage: { local: {
    async get(keys) { keys = Array.isArray(keys) ? keys : [keys]; const o = {}; for (const k of keys) if (k in store) o[k] = clone(store[k]); return o; },
    async set(obj) { for (const [k, v] of Object.entries(obj)) store[k] = clone(v); }
  } },
  tabs: {
    async create({ url, pinned }) { const t = { id: nextTab++, url, pinned: !!pinned, status: 'complete', discarded: false, windowId: 1, active: false }; tabs.set(t.id, t); return { ...t }; },
    async query(q) { return [...tabs.values()].filter((t) => (q.active == null || t.active === q.active) && (q.windowId == null || t.windowId === q.windowId)).map((t) => ({ ...t })); },
    async get(id) { if (!tabs.has(id)) throw new Error('No tab'); return { ...tabs.get(id) }; },
    async update(id, p) { const t = tabs.get(id); if (!t) throw new Error('No tab'); if (p.url) t.url = p.url; if (p.active) { for (const o of tabs.values()) if (o.windowId === t.windowId) o.active = false; t.active = true; calls.activated.push(id); } return { ...t }; },
    async remove(id) { tabs.delete(id); calls.removed.push(id); listeners.removed.forEach((f) => f(id)); },
    async reload(id) { calls.reload++; },
    onRemoved: { addListener: (f) => listeners.removed.push(f) }
  },
  alarms: { _a: {}, async get(n) { return this._a[n]; }, create(n, o) { this._a[n] = o; }, onAlarm: { addListener: (f) => listeners.alarm.push(f) } },
  runtime: {
    onMessage: { addListener: (f) => listeners.msg.push(f) },
    onInstalled: { addListener: (f) => listeners.installed.push(f) },
    onStartup: { addListener: (f) => listeners.startup.push(f) }
  },
  power: { level: null, requestKeepAwake(l) { this.level = l; }, releaseKeepAwake() { this.level = null; } },
  action: { setBadgeText: async () => {}, setBadgeBackgroundColor: async () => {}, setTitle: async (o) => { chrome.action._title = o.title; } }
};

let promoReply = null, promoHits = 0;
async function fetchMock(url, opts) {
  if (String(url).startsWith('https://e-arena.gr/')) {
    promoHits++;
    if (!promoReply) return { ok: false, status: 404, json: async () => ({}) };
    const r = promoReply;
    return { ok: true, status: 200, json: async () => { if (r === 'garbage') throw new SyntaxError('bad json'); return JSON.parse(JSON.stringify(r)); } };
  }
  const body = JSON.parse(opts.body);
  gqlBodies.push(body.query);
  if (gqlFail) return { ok: false, status: 500, json: async () => ({}) };
  const data = {};
  const re = /(g\d+): users\(logins: (\[[^\]]*\])\)/g;
  let m, fields = 0;
  while ((m = re.exec(body.query))) {
    fields++;
    const logins = JSON.parse(m[2]);
    if (logins.length > 100) return { ok: true, status: 200, json: async () => ({ errors: [{ message: 'too many logins' }] }) };
    data[m[1]] = logins.map((n) => { const sid = liveMap[n]; return { login: n, stream: sid ? { id: sid, type: 'live', createdAt: liveSince[n] ? new Date(liveSince[n]).toISOString() : null } : null }; });
  }
  if (fields > 15) return { ok: false, status: 400, json: async () => ({ errors: [{ message: 'root field aliases limit (15)' }] }) };
  return { ok: true, status: 200, json: async () => ({ data }) };
}

const ctx = vm.createContext({
  chrome, fetch: fetchMock, console, structuredClone, URL, URLSearchParams, Promise,
  Date: FakeDate,
  setTimeout: (fn, ms) => realSetTimeout(fn, Math.max(0, (ms || 0) / 800)),
  clearTimeout, AbortController, Math, JSON, Object, Array, Set, String, Number, Error
});
vm.runInContext(SRC, ctx);

// ---- helpers
const settle = (n = 6) => new Promise(async (r) => { for (let i = 0; i < n; i++) await new Promise((q) => realSetTimeout(q, 16)); r(); });
function msg(m, tabId = null) {
  return new Promise((res) => listeners.msg[0](m, { tab: tabId != null ? { id: tabId } : undefined }, res));
}
const tick = async () => { listeners.alarm.forEach((f) => f({ name: 'tick' })); await settle(); };
const st = () => store.state;
let fails = 0, passes = 0;
function check(name, cond, extra) {
  if (cond) { passes++; console.log('  PASS', name); } else { fails++; console.log('  FAIL', name, extra !== undefined ? JSON.stringify(extra) : ''); }
}
const farmUrl = () => tabs.get(st().tabId)?.url;
const beat = (ch, extra = {}) => msg({ type: 'heartbeat', page: 'channel', channel: ch, raid: false, playing: true, offline: false, ...extra }, st().tabId);

(async () => {
  console.log('# install');
  for (const f of listeners.installed) await f();
  check('default settings stored (no channels for new installs)', store.settings.channels.length === 0 && store.settings.profiles.length === 3);
  check('alarm created', !!chrome.alarms._a.tick);

  // add channels like a user would
  const s = clone(store.settings);
  s.channels.push({ name: 'lexigraham', enabled: true, profileId: 'morning' }, { name: 'catziilla', enabled: true, profileId: 'night' });
  s.channels.push({ name: 'https://www.twitch.tv/AlwaysOne', enabled: true, profileId: 'always' });
  s.channels.push({ name: 'bad name!', enabled: true, profileId: 'always' });
  s.options.waitForChest = false; // the classic flow below: done after the watch time
  s.channels.push({ name: 'lexigraham', enabled: true, profileId: 'always' }); // duplicate
  const r = await msg({ type: 'saveSettings', settings: s });
  check('sanitize: URL cleaned, invalid + duplicate dropped', JSON.stringify(r.settings.channels.map((c) => c.name)) === '["lexigraham","catziilla","alwaysone"]', r.settings.channels);

  console.log('# schedule (09:00)');
  let g = await msg({ type: 'getStatus' });
  check('morning queue = lexigraham, alwaysone', JSON.stringify(g.queue.map((q) => q.name)) === '["lexigraham","alwaysone"]', g.queue);
  check('active profiles morning+always', JSON.stringify(g.activeProfiles) === '["morning","always"]', g.activeProfiles);

  console.log('# start, lexigraham live');
  liveMap = { lexigraham: 's1', catziilla: 's2', alwaysone: 's3' };
  await msg({ type: 'start' });
  await settle();
  check('running', st().running === true);
  check('farm tab created, not pinned by default', !tabs.get(st().tabId)?.pinned === true);
  check('navigated to lexigraham', farmUrl() === 'https://www.twitch.tv/lexigraham', farmUrl());
  check('current = lexigraham', st().current === 'lexigraham');
  check('GQL query uses users(logins)', /g0: users\(logins: \["lexigraham"/.test(gqlBodies[0]), gqlBodies[0]);
  let role = await msg({ type: 'hello' }, st().tabId);
  check('hello: farm tab recognised, audio defaults low/1%', role.farm === true && role.options.audioMode === 'low' && role.options.volumePercent === 1, role.options);
  role = await msg({ type: 'hello' }, 999);
  check('hello: other tab not farm', role.farm === false);

  console.log('# watching accrues time');
  advance(30000); await beat('lexigraham');
  advance(20000); await beat('lexigraham');
  advance(20000); await beat('lexigraham');
  check('status watching', st().status === 'watching', st().statusText);
  check('watched 40s', st().credit.lexigraham.watchedMs === 40000, st().credit.lexigraham);
  advance(20000); await beat('lexigraham', { playing: false });
  advance(20000); await beat('lexigraham');
  check('paused time not credited', st().credit.lexigraham.watchedMs === 40000, st().credit.lexigraham);

  console.log('# claim -> rotate');
  await msg({ type: 'claimed', channel: 'lexigraham', balance: '1.2K' }, st().tabId);
  await settle(8);
  check('lexigraham credited by claim', st().credit.lexigraham.done && st().credit.lexigraham.doneReason === 'claim');
  check('rotated to alwaysone', st().current === 'alwaysone' && farmUrl() === 'https://www.twitch.tv/alwaysone', [st().current, farmUrl()]);
  check('claim logged', store.log.some((l) => l.type === 'claim' && /1\.2K/.test(l.text)));
  await msg({ type: 'claimed', channel: 'somechannel' }, 555);
  check('claim in non-farm tab logged, no state change', store.log[0].channel === 'somechannel' && st().current === 'alwaysone');

  console.log('# watch time reached -> stays (nothing else pending, whenAllDone=stay)');
  { const sx = clone(store.settings); sx.options.whenAllDone = 'stay'; await msg({ type: 'saveSettings', settings: sx }); await settle(4); }
  advance(30000); await beat('alwaysone');
  for (let i = 0; i < 46; i++) { advance(20000); await beat('alwaysone'); }
  await settle(8);
  check('alwaysone credited by watch time', st().credit.alwaysone.done && st().credit.alwaysone.doneReason === 'watch', st().credit.alwaysone);
  check('stays on alwaysone (all credited)', st().current === 'alwaysone', st().current);
  { const sx = clone(store.settings); sx.options.whenAllDone = 'bogus'; const rx = await msg({ type: 'saveSettings', settings: sx }); await settle(8);
    check('whenAllDone sanitized to top', rx.settings.options.whenAllDone === 'top', rx.settings.options.whenAllDone);
    check('whenAllDone=top -> back to favourite lexigraham', st().current === 'lexigraham' && farmUrl() === 'https://www.twitch.tv/lexigraham', [st().current, farmUrl()]);
    sx.options.whenAllDone = 'stay'; await msg({ type: 'saveSettings', settings: sx }); await settle(4);
    advance(60000); await tick(); await settle(4);
    check('whenAllDone=stay keeps lexigraham', st().current === 'lexigraham', st().current); }

  console.log('# new stream id resets credit');
  liveMap.lexigraham = 's1b';
  advance(60000); await tick();
  check('lexigraham new stream -> pending -> switched', st().current === 'lexigraham', st().current);

  console.log('# finishCurrent: a higher channel going live waits');
  {
    liveMap.alwaysone = 'a2';
    advance(60000); await tick(); await settle(6);
    check('alwaysone new stream does not interrupt lexigraham', st().current === 'lexigraham', st().current);
    advance(30000); await beat('lexigraham');
    await msg({ type: 'claimed', channel: 'lexigraham', balance: '2K' }, st().tabId);
    await settle(8);
    check('claimed lexigraham -> moved to pending alwaysone', st().current === 'alwaysone', st().current);
    liveMap.lexigraham = 's1c';
    advance(60000); await tick(); await settle(6);
    check('lexigraham new stream waits (finishCurrent on)', st().current === 'alwaysone' && farmUrl() === 'https://www.twitch.tv/alwaysone', [st().current, farmUrl()]);
    g = await msg({ type: 'getStatus' });
    check('queue shows lexigraham pending', g.queue.some((q) => q.name === 'lexigraham' && q.live && !q.credited), g.queue);
    const sx = clone(store.settings); sx.options.finishCurrent = false;
    await msg({ type: 'saveSettings', settings: sx }); await settle(10);
    check('finishCurrent off -> higher channel cuts in', st().current === 'lexigraham', st().current);
    sx.options.finishCurrent = true;
    await msg({ type: 'saveSettings', settings: sx }); await settle(6);
  }

  console.log('# raid');
  advance(30000);
  tabs.get(st().tabId).url = 'https://www.twitch.tv/someoneelse?referrer=raid'; // Twitch moves the tab
  const raider = st().current;
  await beat('someoneelse', { raid: true });
  await settle(8);
  check('raid logged', store.log.some((l) => l.type === 'raid' && new RegExp(raider + ' raided someoneelse — joined the raid, leaving in about a minute').test(l.text)), store.log[0]);
  check('stays in the raid', st().current === 'someoneelse' && farmUrl().startsWith('https://www.twitch.tv/someoneelse'), [st().current, farmUrl()]);
  advance(30000); await beat('someoneelse'); await tick(); await settle(10);
  check('still there 30 s later (tick does not pull it back)', st().current === 'someoneelse' && farmUrl().startsWith('https://www.twitch.tv/someoneelse'), [st().current, farmUrl()]);
  advance(31000); await tick(); await settle(12);
  check('not in the list: leaves after a minute', ['lexigraham', 'alwaysone'].includes(st().current) && farmUrl() === 'https://www.twitch.tv/' + st().current, [st().current, farmUrl()]);

  console.log('# raid before the first heartbeat');
  {
    const from = st().current;
    advance(30000);
    tabs.get(st().tabId).url = 'https://www.twitch.tv/stranger?referrer=raid';
    await tick(); await settle(10);
    check('tick sees the raid URL and stays', st().current === 'stranger' && farmUrl().startsWith('https://www.twitch.tv/stranger'), [st().current, farmUrl()]);
    check('logged from tick', store.log.some((l) => new RegExp(from + ' raided stranger').test(l.text)), store.log[0]);
    advance(61000); await tick(); await settle(12);
    check('then moves on', st().current !== 'stranger', st().current);
  }

  console.log('# mismatch ignored during nav grace');
  const before = st().current;
  await beat('randomguy');
  await settle();
  check('no redirect inside grace period', st().current === before && !store.log.some((l) => /randomguy/.test(l.text)));

  console.log('# night (23:00): catziilla preferred');
  setHour(23);
  advance(60000); await tick();
  g = await msg({ type: 'getStatus' });
  check('night queue = catziilla, alwaysone', JSON.stringify(g.queue.map((q) => q.name)) === '["catziilla","alwaysone"]', g.queue.map((q) => q.name));
  check('switched to catziilla', st().current === 'catziilla', st().current);
  setHour(1);
  g = await msg({ type: 'getStatus' });
  check('01:00 night profile still active (wraps midnight)', g.activeProfiles.includes('night'));
  setHour(3);
  g = await msg({ type: 'getStatus' });
  check('03:00 night profile inactive', !g.activeProfiles.includes('night') && !g.activeProfiles.includes('morning'));

  console.log('# skip');
  setHour(23); advance(60000); await tick();
  await msg({ type: 'skip' }); await settle();
  check('skip moves off catziilla', st().current === 'alwaysone', st().current);

  console.log('# everything offline');
  liveMap = {};
  advance(60000); await tick();
  check('status offline', st().status === 'offline', st().status);
  check('tab parked on following page', farmUrl() === 'https://www.twitch.tv/directory/following/live', farmUrl());

  console.log('# heartbeat offline flag');
  liveMap = { catziilla: 's9' };
  advance(60000); await tick();
  check('catziilla back live -> watching it', st().current === 'catziilla');
  advance(30000);
  liveMap = {};
  await beat('catziilla', { playing: false, offline: true });
  await settle(8);
  check('offline heartbeat -> parked', st().status === 'offline' && st().current === null, [st().status, st().current]);

  console.log('# GQL failure -> scan fallback');
  gqlFail = true;
  const scanResp = await msg({ type: 'scan' });
  const scanTab = st().scanTabId;
  check('scan tab opened', scanTab && tabs.get(scanTab)?.url.includes('following/live'));
  advance(60000); await tick(); // sets apiError
  check('apiError recorded', !!st().apiError, st().apiError);
  await msg({ type: 'followingLive', names: ['catziilla', 'randomstreamer'], loggedIn: true }, scanTab);
  await settle(8);
  check('scan tab closed', !tabs.has(scanTab));
  check('scan result stored', JSON.stringify(st().lastScan.names) === '["catziilla","randomstreamer"]');
  check('fallback: navigated to catziilla from scan', st().current === 'catziilla', [st().current, st().status]);
  gqlFail = false;

  console.log('# recovery');
  liveMap = { catziilla: 's9' };
  const reloads = calls.reload;
  advance(200000); await tick(); // no heartbeat for >150s
  check('stale tab reloaded', calls.reload === reloads + 1);
  tabs.get(st().tabId).discarded = true;
  advance(10000); await tick();
  check('discarded tab reloaded', calls.reload === reloads + 2);
  tabs.get(st().tabId).discarded = false;
  // stuck: heartbeats arrive but not playing for > 180s
  for (let i = 0; i < 12; i++) { advance(20000); await beat('catziilla', { playing: false }); }
  await tick();
  check('stuck player reloaded', calls.reload === reloads + 3, calls.reload - reloads);

  console.log('# audio settings sanitize');
  let s2 = clone(store.settings);
  s2.options.audioMode = 'loud'; s2.options.volumePercent = 0; s2.options.pinChannel = 'notinlist';
  let r2 = await msg({ type: 'saveSettings', settings: s2 });
  check('bad audioMode -> low, volume clamped to 1, unknown pin cleared', r2.settings.options.audioMode === 'low' && r2.settings.options.volumePercent === 1 && r2.settings.options.pinChannels.length === 0, r2.settings.options);

  console.log('# two farming tabs (23:00)');
  liveMap = { catziilla: 's9', alwaysone: 's10' };
  s2 = clone(store.settings); s2.options.pinChannel = 'CatZiilla'; s2.options.secondTab = true; // old 1.1 pin field -> migrated
  { const rr = await msg({ type: 'saveSettings', settings: s2 });
    check('legacy pinChannel migrated', JSON.stringify(rr.settings.options.pinChannels) === '["catziilla"]', rr.settings.options); }
  await settle(20);
  const tab2 = st().pin.tabId;
  check('tab 2 created', tab2 && tab2 !== st().tabId && tabs.has(tab2), st().pin);
  const both = [st().current, st().pin.current].sort().join();
  check('the two tabs watch two different live channels', both === 'alwaysone,catziilla', [st().current, st().pin.current]);
  check('tab urls match', farmUrl() === 'https://www.twitch.tv/' + st().current && tabs.get(tab2).url === 'https://www.twitch.tv/' + st().pin.current, [farmUrl(), tabs.get(tab2).url]);
  role = await msg({ type: 'hello' }, tab2);
  check('tab 2 is a farm tab', role.farm === true);
  g = await msg({ type: 'getStatus' });
  check('status: tab2 card + queue shows tab numbers', g.tab2 && g.tab2.current === st().pin.current && g.queue.filter((q) => q.tab).length === 2, [g.tab2, g.queue.map((q) => q.name + ':' + q.tab)]);

  console.log('# tab 2 progress + claim');
  const t2ch = st().pin.current;
  const beat2 = (ch, extra = {}) => msg({ type: 'heartbeat', page: 'channel', channel: ch, raid: false, playing: true, offline: false, ...extra }, tab2);
  advance(30000); await beat2(t2ch); advance(20000); await beat2(t2ch);
  check('tab 2 status watching with progress', st().pin.status === 'watching' && st().credit[t2ch].watchedMs === 20000, [st().pin, st().credit[t2ch]]);
  await msg({ type: 'claimed', channel: t2ch, balance: '5' }, tab2); await settle(10);
  check('tab 2 claim -> done, recorded as tab 2', st().credit[t2ch].done && (store.history || []).some((h) => h.channel === t2ch && h.where === 'tab 2'), st().credit[t2ch]);

  console.log('# tab 2 moves to the next pending channel');
  liveMap.newbie = 's12';
  { const sx = clone(store.settings); sx.channels.push({ name: 'newbie', enabled: true, profileId: 'always' }); await msg({ type: 'saveSettings', settings: sx }); }
  await settle(20);
  check('tab 2 went to newbie, tab 1 kept its channel', st().pin.current === 'newbie' && tabs.get(tab2).url === 'https://www.twitch.tv/newbie' && st().current !== 'newbie', [st().current, st().pin.current]);

  console.log('# tab 2 raid');
  advance(30000);
  tabs.get(tab2).url = 'https://www.twitch.tv/raidtarget?referrer=raid';
  await beat2('raidtarget', { raid: true }); await settle(20);
  check('tab 2 raid logged', store.log.some((l) => l.type === 'raid' && /Tab 2/.test(l.text)));
  check('tab 2 stays in the raid', st().pin.current === 'raidtarget', st().pin.current);
  advance(61000); await beat(st().current); await tick(); await settle(12);
  check('tab 2 leaves after a minute', st().pin.current !== 'raidtarget', st().pin.current);

  console.log('# tab 2 health check');
  const rl = calls.reload;
  advance(200000); await beat(st().current); await tick(); await settle(12);
  check('stale tab 2 reloaded (tab 1 alive)', calls.reload >= rl + 1 && store.log.some((l) => /Tab 2 stopped responding/.test(l.text)), calls.reload - rl);

  console.log('# second tab off closes it');
  s2 = clone(store.settings); s2.options.secondTab = false;
  await msg({ type: 'saveSettings', settings: s2 }); await settle(12);
  check('tab 2 closed', !tabs.has(tab2) && st().pin.tabId === null);
  check('tab 1 untouched', tabs.has(st().tabId) && st().running);

  console.log('# closing tab 2 switches to one tab');
  s2 = clone(store.settings); s2.options.secondTab = true;
  await msg({ type: 'saveSettings', settings: s2 }); await settle(20);
  const tab2b = st().pin.tabId;
  await chrome.tabs.remove(tab2b); await settle(8);
  check('secondTab turned off after user closed tab 2', store.settings.options.secondTab === false && st().running, store.settings.options);

  console.log('# browser restart');
  for (const f of listeners.startup) f();
  await settle(10);
  check('new farm tab after restart', st().tabId && tabs.has(st().tabId) && st().running);

  console.log('# closing farm tab stops');
  await chrome.tabs.remove(st().tabId); await settle();
  check('stopped when tab closed', st().running === false && st().status === 'stopped');

  console.log('# pin priority list');
  {
    // one tab: pinned channels go first, in pin order
    liveMap = { alwaysone: 'm1', catziilla: 'm2' };
    let sx = clone(store.settings);
    sx.options.pinChannels = ['lexigraham', 'catziilla', 'alwaysone', 'nope', 'lexigraham'];
    sx.options.secondTab = false;
    let rr = await msg({ type: 'saveSettings', settings: sx });
    check('pins sanitized (valid, unique, max 3)', JSON.stringify(rr.settings.options.pinChannels) === '["lexigraham","catziilla","alwaysone"]', rr.settings.options.pinChannels);
    advance(31 * 60000); // let the earlier test's 30-min skip expire
    await msg({ type: 'start' }); await settle(15);
    check('lexigraham offline -> first live pin catziilla', st().current === 'catziilla' && !st().pin.tabId, [st().current, st().pin.tabId]);
    liveMap.lexigraham = 'm3';
    advance(60000); await tick(); await settle(10);
    let gs = await msg({ type: 'getStatus' });
    check('queue lists pins first (lexigraham is a Morning channel, not scheduled at 23:00)', gs.queue.slice(0, 2).map((q) => q.name).join() === 'catziilla,alwaysone' && gs.queue[0].pin === 2, gs.queue.map((q) => q.name));
    check('finishCurrent keeps catziilla until done', st().current === 'catziilla', st().current);

    console.log('# mark done / undo');
    const target = st().current;
    rr = await msg({ type: 'markDone', name: target, done: true }); await settle(8);
    gs = await msg({ type: 'getStatus' });
    const q = gs.queue.find((x) => x.name === target) || {};
    check('marked done', rr.ok && q.credited && q.doneReason === 'manual', [rr, q]);
    rr = await msg({ type: 'markDone', name: target, done: false }); await settle(4);
    gs = await msg({ type: 'getStatus' });
    check('undo -> not credited', !(gs.queue.find((x) => x.name === target) || {}).credited);
    rr = await msg({ type: 'markDone', name: 'nobodylive', done: true });
    check('cannot mark an offline channel', !!rr.error, rr);

    console.log('# your own watching counts');
    liveMap.solo = 'm4';
    sx = clone(store.settings); sx.channels.push({ name: 'solo', enabled: true, profileId: 'always' }); sx.options.pinChannels = [];
    await msg({ type: 'saveSettings', settings: sx }); await settle(12);
    for (let i = 0; i < 48; i++) { advance(20000); await msg({ type: 'heartbeat', page: 'channel', channel: 'solo', playing: true }, 4242); }
    await settle(6);
    gs = await msg({ type: 'getStatus' });
    const sq = gs.queue.find((x) => x.name === 'solo') || {};
    check('own tab watching -> done (you)', sq.credited && sq.doneReason === 'you', sq);
    await msg({ type: 'stop' }); await settle(6);
  }

  console.log('# wait for the bonus chest');
  {
    liveMap = { chesty: 'c1', mine: 'c2' };
    let sx = clone(store.settings);
    sx.channels = [{ name: 'chesty', enabled: true, profileId: 'always' }, { name: 'mine', enabled: true, profileId: 'always' }];
    sx.options.pinChannels = []; sx.options.waitForChest = true; sx.options.chestMaxMinutes = 5; // < watchMinutes
    let rr = await msg({ type: 'saveSettings', settings: sx });
    check('chest max never below watch time', rr.settings.options.chestMaxMinutes === rr.settings.options.watchMinutes, rr.settings.options);
    sx.options.chestMaxMinutes = 25;
    rr = await msg({ type: 'saveSettings', settings: sx });
    await msg({ type: 'start' }); await settle(15);
    check('farm on chesty', st().current === 'chesty', st().current);
    const farm = st().tabId;
    advance(30000);
    await msg({ type: 'heartbeat', page: 'channel', channel: 'chesty', playing: true }, farm);
    for (let i = 0; i < 51; i++) { advance(20000); await msg({ type: 'heartbeat', page: 'channel', channel: 'chesty', playing: true }, farm); }
    await settle(6);
    check('17 min, no chest -> still on chesty, waiting', st().current === 'chesty' && !st().credit.chesty.done && /waiting for the bonus chest/.test(st().statusText), [st().statusText, st().credit.chesty]);
    await msg({ type: 'claimed', channel: 'chesty', balance: '9K' }, farm); await settle(10);
    check('chest claimed -> done and moved on', st().credit.chesty.done && st().current === 'mine', [st().credit.chesty, st().current]);

    // timeout path on "mine"
    const farm2 = st().tabId;
    advance(30000);
    await msg({ type: 'heartbeat', page: 'channel', channel: 'mine', playing: true }, farm2);
    for (let i = 0; i < 78; i++) { advance(20000); await msg({ type: 'heartbeat', page: 'channel', channel: 'mine', playing: true }, farm2); }
    await settle(6);
    check('no chest by 25 min -> done anyway', st().credit.mine.done && st().credit.mine.doneReason === 'watch', st().credit.mine);
    check('timeout logged', store.log.some((l) => /no bonus chest showed up/.test(l.text)));
    await msg({ type: 'stop' }); await settle(6);

    // your own tab: watch time + chest claimed in that tab
    liveMap.mine = 'c3';
    advance(60000);
    await msg({ type: 'refresh' }); await settle(4);
    for (let i = 0; i < 48; i++) { advance(20000); await msg({ type: 'heartbeat', page: 'channel', channel: 'mine', playing: true }, 5151); }
    check('stopped: your own watching is not counted', !(st().credit.mine.streamKey === 'c3' && st().credit.mine.watchedMs > 0), st().credit.mine);
    { const s2 = clone(store.settings); s2.channels = [{ name: 'busy', enabled: true, profileId: 'always' }, { name: 'mine', enabled: true, profileId: 'always' }]; s2.options.rushLongStreams = false; s2.options.secondTab = false; await msg({ type: 'saveSettings', settings: s2 }); }
    liveMap.busy = 'z1';
    await msg({ type: 'start' }); await settle(15);
    for (let i = 0; i < 48; i++) { advance(20000); await msg({ type: 'heartbeat', page: 'channel', channel: 'mine', playing: true }, 5151); }
    await settle(4);
    check('own tab 16 min, no chest -> not done yet', !st().credit.mine.done, st().credit.mine);
    await msg({ type: 'claimed', channel: 'mine' }, 5151); await settle(4);
    check('chest in own tab -> done (you)', st().credit.mine.done && st().credit.mine.doneReason === 'you', st().credit.mine);
    await msg({ type: 'stop' }); await settle(6);
    { const s2 = clone(store.settings); s2.options.rushLongStreams = true; await msg({ type: 'saveSettings', settings: s2 }); await settle(4); }
  }

  console.log('# watch now');
  {
    liveMap = { aaa: 'w1', bbb: 'w2', ccc: 'w3', pinme: 'w4' };
    const sx = clone(store.settings);
    sx.channels = ['aaa', 'bbb', 'ccc', 'pinme'].map((name) => ({ name, enabled: true, profileId: 'always' }));
    sx.options.pinChannels = []; sx.options.waitForChest = false;
    await msg({ type: 'saveSettings', settings: sx });
    await msg({ type: 'start' }); await settle(15);
    check('starts on aaa', st().current === 'aaa', st().current);
    let r = await msg({ type: 'watchNow', name: 'ccc' }); await settle(12);
    check('watch now jumps to ccc (finishCurrent ignored)', r.ok && st().current === 'ccc' && farmUrl() === 'https://www.twitch.tv/ccc', [r, st().current]);
    advance(60000); await tick(); await settle(8);
    check('stays on ccc on the next check', st().current === 'ccc', st().current);
    r = await msg({ type: 'watchNow', name: 'zzz' });
    check('unknown channel refused', !!r.error, r);
    // finish ccc by watch time -> forced clears, back to aaa
    const farm = st().tabId;
    advance(30000); await msg({ type: 'heartbeat', page: 'channel', channel: 'ccc', playing: true }, farm);
    for (let i = 0; i < 46; i++) { advance(20000); await msg({ type: 'heartbeat', page: 'channel', channel: 'ccc', playing: true }, farm); }
    await settle(10);
    check('ccc done -> forced cleared, back to aaa', st().credit.ccc.done && !st().forced && st().current === 'aaa', [st().forced, st().current]);
    // watch now on an already-done channel holds 30 min
    r = await msg({ type: 'watchNow', name: 'ccc' }); await settle(12);
    check('done channel: watch now still goes', st().current === 'ccc' && st().forced && !st().forced.untilDone, st().forced);
    advance(31 * 60000); await tick(); await settle(10);
    check('after 30 min back to pending aaa', st().current === 'aaa' && !st().forced, [st().current, st().forced]);
    // skip clears forced
    await msg({ type: 'watchNow', name: 'bbb' }); await settle(12);
    await msg({ type: 'skip' }); await settle(12);
    check('skip on forced channel clears it', !st().forced && st().current !== 'bbb', [st().forced, st().current]);
    await msg({ type: 'stop' }); await settle(6);
  }

  console.log('# one-tab mode + streak report');
  {
    liveMap = { aaa: 'h1', bbb: 'h2', fav: 'h3' };
    const sx = clone(store.settings);
    sx.channels = ['aaa', 'bbb', 'fav'].map((name) => ({ name, enabled: true, profileId: 'always' }));
    sx.options.pinChannels = ['fav']; sx.options.secondTab = false; sx.options.waitForChest = true; sx.options.chestMaxMinutes = 20;
    await msg({ type: 'saveSettings', settings: sx });
    await msg({ type: 'start' }); await settle(15);
    check('one-tab: pinned fav goes first, no second tab', st().current === 'fav' && !st().pin.tabId, [st().current, st().pin.tabId]);
    let gs = await msg({ type: 'getStatus' });
    check('one-tab: no tab 2 card, fav first in the queue', gs.tab2 === null && gs.queue[0].name === 'fav' && gs.queue[0].tab === 1, gs.queue[0]);

    const farm = st().tabId;
    advance(30000); await msg({ type: 'heartbeat', page: 'channel', channel: 'fav', playing: true }, farm);
    for (let i = 0; i < 50; i++) { advance(20000); await msg({ type: 'heartbeat', page: 'channel', channel: 'fav', playing: true }, farm); }
    await msg({ type: 'claimed', channel: 'fav', balance: '1K' }, farm); await settle(12);
    gs = await msg({ type: 'getStatus' });
    const h = gs.history.find((x) => x.channel === 'fav');
    check('report: fav done with chest', h && h.chests === 1 && h.minutes >= 16 && h.where === 'farm tab', h);
    check('then moved to aaa', st().current === 'aaa', st().current);

    // timeout without chest is reported as such
    const farm2 = st().tabId;
    advance(30000); await msg({ type: 'heartbeat', page: 'channel', channel: 'aaa', playing: true }, farm2);
    for (let i = 0; i < 62; i++) { advance(20000); await msg({ type: 'heartbeat', page: 'channel', channel: 'aaa', playing: true }, farm2); }
    await settle(10);
    gs = await msg({ type: 'getStatus' });
    const ha = gs.history.find((x) => x.channel === 'aaa');
    check('report: aaa done without chest', ha && ha.chests === 0 && ha.minutes >= 20, ha);

    // a chest that comes after "done" (e.g. in your own tab) is added
    await msg({ type: 'claimed', channel: 'aaa' }, 999); await settle(4);
    gs = await msg({ type: 'getStatus' });
    check('late chest added to report', gs.history.find((x) => x.channel === 'aaa').extraChests === 1, gs.history[0]);

    // marked + undo
    await msg({ type: 'markDone', name: 'bbb', done: true }); await settle(4);
    gs = await msg({ type: 'getStatus' });
    check('report: marked', gs.history.some((x) => x.channel === 'bbb' && x.where === 'marked'));
    await msg({ type: 'markDone', name: 'bbb', done: false }); await settle(4);
    gs = await msg({ type: 'getStatus' });
    check('undo removes it from report', !gs.history.some((x) => x.channel === 'bbb'));

    // switching the second tab back on opens it for fav
    const sy = clone(store.settings); sy.options.secondTab = true;
    await msg({ type: 'saveSettings', settings: sy }); await settle(15);
    check('second tab on -> pin tab for fav', st().pin.tabId && tabs.get(st().pin.tabId).url === 'https://www.twitch.tv/fav', st().pin);
    sy.options.secondTab = false;
    await msg({ type: 'saveSettings', settings: sy }); await settle(15);
    check('second tab off -> pin tab closed', !st().pin.tabId, st().pin);
    await msg({ type: 'stop' }); await settle(6);
  }

  console.log('# Twitch streak popup');
  {
    liveMap = { toasty: 't1' };
    const sx = clone(store.settings);
    sx.channels = [{ name: 'toasty', enabled: true, profileId: 'always' }];
    sx.options.pinChannels = []; sx.options.secondTab = false; sx.options.waitForChest = false; sx.options.shareStreaks = true;
    const rr = await msg({ type: 'saveSettings', settings: sx });
    check('shareStreaks saved', rr.settings.options.shareStreaks === true);
    await msg({ type: 'start' }); await settle(15);
    const farm = st().tabId;
    advance(30000); await msg({ type: 'heartbeat', page: 'channel', channel: 'toasty', playing: true }, farm);
    advance(20000); await msg({ type: 'heartbeat', page: 'channel', channel: 'toasty', playing: true }, farm);
    await msg({ type: 'streakToast', channel: 'toasty', streak: 265, earned: '450', shared: true }, farm); await settle(6);
    check('streak popup logged', store.log.some((l) => /265-stream streak on toasty \(\+450 points\) · shared in chat/.test(l.text)), store.log[0]);
    advance(20000); await msg({ type: 'heartbeat', page: 'channel', channel: 'toasty', playing: true }, farm); await settle(8);
    check('Twitch confirmation counts as the watch time', st().credit.toasty.done && st().credit.toasty.twitchStreak === 265, st().credit.toasty);
    const gs = await msg({ type: 'getStatus' });
    check('report shows the real streak', gs.history.some((h) => h.channel === 'toasty' && h.twitchStreak === 265), gs.history[0]);
    await msg({ type: 'stop' }); await settle(6);
  }

  console.log('# big channel list (Twitch 15-field limit)');
  {
    const sx = clone(store.settings);
    sx.channels = Array.from({ length: 40 }, (_, i) => ({ name: i === 30 ? 'gothicsnowangel' : 'chan' + i, enabled: true, profileId: 'always' }));
    sx.options.pinChannels = []; sx.options.secondTab = false; sx.options.waitForChest = false; sx.options.whenAllDone = 'top';
    await msg({ type: 'saveSettings', settings: sx });
    liveMap = { gothicsnowangel: 'g1' };
    await msg({ type: 'start' }); await settle(15);
    check('40 channels: live check works', !st().apiError && st().current === 'gothicsnowangel', [st().apiError, st().current]);
    await msg({ type: 'markDone', name: 'gothicsnowangel', done: true }); await settle(8);
    liveMap = {};
    advance(61000); await tick(); await settle(12);
    check('offline after marked done: tab leaves the channel', st().current === null && st().status === 'offline', [st().current, st().status]);
    check('no alias-limit error', !st().apiError, st().apiError);

    console.log('# live check keeps failing, no recent scan');
    liveMap = { chan3: 'c3' };
    advance(61000); await tick(); await settle(12);
    check('on chan3', st().current === 'chan3', st().current);
    gqlFail = true;
    store.state.lastScan = null;
    advance(61000); await tick(); await settle(8);
    check('short outage: keeps last known live', st().current === 'chan3', st().current);
    for (let i = 0; i < 6; i++) { advance(61000); await tick(); await settle(4); }
    check('long outage: old live flags dropped', st().current === null && /Live check failed/.test(st().statusText), [st().current, st().statusText]);
    gqlFail = false;
    await msg({ type: 'stop' }); await settle(6);
  }

  console.log('# catch long streams first');
  {
    const sx = clone(store.settings);
    sx.channels = ['fav', 'mid', 'marathon', 'pinme'].map((name) => ({ name, enabled: true, profileId: 'always' }));
    sx.options.pinChannels = []; sx.options.secondTab = false; sx.options.waitForChest = false; sx.options.finishCurrent = true;
    const rr = await msg({ type: 'saveSettings', settings: sx });
    check('rush on by default, 3 h', rr.settings.options.rushLongStreams === true && rr.settings.options.rushHours === 3, rr.settings.options);
    liveMap = { fav: 'f1', mid: 'm1', marathon: 'r1' };
    liveSince = { fav: NOW - 20 * 60000, mid: NOW - 4 * 3600000, marathon: NOW - 6 * 3600000 - 5 * 60000 };
    await msg({ type: 'start' }); await settle(15);
    check('longest stream goes first', st().current === 'marathon', st().current);
    check('log says why', store.log.some((l) => /live 6h 05m, catching it before it ends/.test(l.text)), store.log[0]);
    const gs = await msg({ type: 'getStatus' });
    const q = Object.fromEntries(gs.queue.map((x) => [x.name, x]));
    check('queue has live timers and rush flags', q.fav.liveMs === 20 * 60000 && !q.fav.rush && q.mid.rush && q.marathon.rush, gs.queue.map((x) => [x.name, x.liveMs, x.rush]));
    // a pinned channel going live still goes first after the current one
    sx.options.pinChannels = ['pinme'];
    await msg({ type: 'saveSettings', settings: sx });
    liveMap.pinme = 'p1'; liveSince.pinme = NOW;
    advance(61000); await tick(); await settle(10);
    check('finish current first (no cut-in)', st().current === 'marathon', st().current);
    await msg({ type: 'markDone', name: 'marathon', done: true }); await settle(12);
    check('then the pin', st().current === 'pinme', st().current);
    await msg({ type: 'markDone', name: 'pinme', done: true }); await settle(12);
    check('then the next long stream before list order', st().current === 'mid', st().current);
    // turned off: plain list order
    sx.options.rushLongStreams = false; sx.options.pinChannels = [];
    await msg({ type: 'saveSettings', settings: sx });
    await msg({ type: 'stop' }); await settle(6);
    liveMap = { fav: 'f2', mid: 'm2', marathon: 'r2' }; // new streams: nothing credited
    advance(61000);
    await msg({ type: 'start' }); await settle(15);
    check('option off: list order', st().current === 'fav', st().current);
    await msg({ type: 'stop' }); await settle(6);
    liveSince = {};
  }

  console.log('# wake a background tab that will not start');
  {
    const sx = clone(store.settings);
    sx.channels = ['onea', 'twob'].map((name) => ({ name, enabled: true, profileId: 'always' }));
    sx.options.pinChannels = []; sx.options.secondTab = true; sx.options.waitForChest = false; sx.options.rushLongStreams = false;
    const rr = await msg({ type: 'saveSettings', settings: sx });
    check('wake + labels on by default', rr.settings.options.wakeTabs === true && rr.settings.options.labelTabs === true);
    liveMap = { onea: 'o1', twob: 't1' }; liveSince = {};
    await msg({ type: 'start' }); await settle(20);
    const t1 = st().tabId, t2 = st().pin.tabId;
    check('two tabs on two channels', st().current === 'onea' && st().pin.current === 'twob', [st().current, st().pin.current]);
    const hello = await msg({ type: 'hello' }, t2);
    check('tab 2 told its slot', hello.farm && hello.slot === 2, hello);
    const mine = await chrome.tabs.create({ url: 'https://example.com/' });
    await chrome.tabs.update(mine.id, { active: true });
    calls.activated.length = 0;
    advance(5000); await msg({ type: 'heartbeat', page: 'channel', channel: 'twob', playing: false }, t2); await settle(6);
    check('no wake right after loading', calls.activated.length === 0, calls.activated);
    advance(15000); await msg({ type: 'heartbeat', page: 'channel', channel: 'twob', playing: false }, t2); await settle(40);
    check('stuck background tab shown, then your tab back', JSON.stringify(calls.activated) === JSON.stringify([t2, mine.id]), calls.activated);
    check('wake logged', store.log.some((l) => /Tab 2: twob's player didn't start in the background/.test(l.text)), store.log[0]);
    advance(20000); await msg({ type: 'heartbeat', page: 'channel', channel: 'twob', playing: false }, t2); await settle(20);
    check('not again within a minute', calls.activated.length === 2, calls.activated);
    advance(20000); await msg({ type: 'heartbeat', page: 'channel', channel: 'twob', playing: true }, t2); await settle(6);
    advance(60000); await msg({ type: 'heartbeat', page: 'channel', channel: 'twob', playing: false }, t2); await settle(20);
    check('a stream that played once is left alone', calls.activated.length === 2, calls.activated);
    // you switched to the farming tab yourself while it was shown: stay there
    await msg({ type: 'skip', which: 2 }); await settle(20);
    st();
    await msg({ type: 'stop' }); await chrome.tabs.remove(mine.id); await settle(6);
  }

  console.log('# raid into a channel in your list');
  {
    const sx = clone(store.settings);
    sx.channels = ['raider', 'friend', 'other'].map((name) => ({ name, enabled: true, profileId: 'always' }));
    sx.options.pinChannels = []; sx.options.secondTab = false; sx.options.waitForChest = false; sx.options.rushLongStreams = false;
    await msg({ type: 'saveSettings', settings: sx });
    liveMap = { raider: 'r1', friend: 'f1', other: 'o1' }; liveSince = {};
    await msg({ type: 'start' }); await settle(15);
    check('starts on raider', st().current === 'raider', st().current);
    advance(30000);
    delete liveMap.raider;
    tabs.get(st().tabId).url = 'https://www.twitch.tv/friend?referrer=raid';
    await beat('friend', { raid: true }); await settle(8);
    check('logged as staying', store.log.some((l) => /raider raided friend — joined the raid \(friend is in your list, staying\)/.test(l.text)), store.log[0]);
    advance(61000); await beat('friend'); await tick(); await settle(12);
    check('listed raid target needing its streak: stays', st().current === 'friend' && farmUrl().startsWith('https://www.twitch.tv/friend'), [st().current, farmUrl()]);
    for (let i = 0; i < 50; i++) { advance(20000); await beat('friend'); }
    await settle(12);
    check('after its streak: carries on', st().current === 'other', st().current);
    await msg({ type: 'stop' }); await settle(6);
  }

  console.log('# a finished channel restarts its stream');
  {
    const sx = clone(store.settings);
    sx.channels = ['other', 'charlyne'].map((name) => ({ name, enabled: true, profileId: 'always' }));
    sx.options.pinChannels = []; sx.options.secondTab = false; sx.options.waitForChest = false; sx.options.rushLongStreams = false; sx.options.whenAllDone = 'top';
    await msg({ type: 'saveSettings', settings: sx });
    liveMap = { charlyne: 'c1', other: 'o1' }; liveSince = {};
    await msg({ type: 'start' }); await settle(15);
    await msg({ type: 'markDone', name: 'charlyne', done: true }); await settle(12);
    await msg({ type: 'markDone', name: 'other', done: true }); await settle(12);
    check('both done: farming the top channel', st().current === 'other' && st().credit.charlyne.done, [st().current]);
    liveMap.charlyne = 'c2'; // she restarted: new stream id
    advance(61000); await tick(); await settle(12);
    check('restart logged', store.log.some((l) => /charlyne started a new stream — its streak counts again/.test(l.text)), store.log.slice(0, 3));
    check('restarted channel needs its streak again', !(await msg({ type: 'getStatus' })).queue.find((q) => q.name === 'charlyne').credited);
    check('and the tab goes there', st().current === 'charlyne', st().current);

    console.log('# restart while the live check is failing (scan fallback)');
    await msg({ type: 'markDone', name: 'charlyne', done: true }); await settle(12);
    gqlFail = true;
    let scan = await msg({ type: 'scan' }); let scanTab = st().scanTabId;
    await msg({ type: 'followingLive', names: ['other'], loggedIn: true }, scanTab); await settle(10); // charlyne went offline
    advance(61000); await tick(); await settle(10);
    check('scan: charlyne offline', !st().live.charlyne.live, st().live.charlyne);
    advance(61000);
    scan = await msg({ type: 'scan' }); scanTab = st().scanTabId;
    await msg({ type: 'followingLive', names: ['other', 'charlyne'], loggedIn: true }, scanTab); await settle(10); // back live
    advance(61000); await tick(); await settle(12);
    check('scan: back live with a new key, not the old stream id', st().live.charlyne.live && st().live.charlyne.streamId !== 'c2', st().live.charlyne);
    check('scan: restarted channel is not counted as done', !(await msg({ type: 'getStatus' })).queue.find((q) => q.name === 'charlyne').credited);
    gqlFail = false;
    await msg({ type: 'stop' }); await settle(6);
  }

  console.log('# the channel in the tab restarts its stream');
  {
    const sx = clone(store.settings);
    sx.channels = ['charlyne', 'other'].map((name) => ({ name, enabled: true, profileId: 'always' }));
    sx.options.pinChannels = []; sx.options.secondTab = false; sx.options.waitForChest = false; sx.options.rushLongStreams = false; sx.options.whenAllDone = 'top';
    await msg({ type: 'saveSettings', settings: sx });
    liveMap = { charlyne: 'k1' }; liveSince = {};
    await msg({ type: 'start' }); await settle(15);
    check('on charlyne', st().current === 'charlyne' && farmUrl() === 'https://www.twitch.tv/charlyne', [st().current, farmUrl()]);
    const r0 = calls.reload;
    advance(61000); await beat('charlyne'); await tick(); await settle(10);
    check('same stream: no reload', calls.reload === r0, calls.reload - r0);
    liveMap.charlyne = 'k2'; // ended and came back 2 minutes later as a new stream
    advance(61000); await beat('charlyne', { playing: true }); await tick(); await settle(12);
    check('new stream behind the tab: reloaded', calls.reload === r0 + 1, calls.reload - r0);
    check('reload logged', store.log.some((l) => /charlyne restarted the stream — reloaded the tab to play the new one/.test(l.text)), store.log.slice(0, 3));
    const q = (await msg({ type: 'getStatus' })).queue.find((x) => x.name === 'charlyne');
    check('progress starts fresh for the new stream', q.watchedMs === 0 && !q.credited, q);
    advance(61000); await beat('charlyne'); await tick(); await settle(10);
    check('only once per restart', calls.reload === r0 + 1, calls.reload - r0);
    await msg({ type: 'stop' }); await settle(6);
  }

  console.log('# ⚡ priority channel (short streams) cuts in');
  {
    const sx = clone(store.settings);
    sx.channels = [
      { name: 'longone', enabled: true, profileId: 'always' },
      { name: 'papaya', enabled: true, profileId: 'morning', quick: true }
    ];
    sx.options.pinChannels = []; sx.options.secondTab = false; sx.options.waitForChest = false; sx.options.rushLongStreams = false; sx.options.finishCurrent = true;
    const rr = await msg({ type: 'saveSettings', settings: sx });
    check('⚡ flag saved', rr.settings.channels.find((c) => c.name === 'papaya').quick === true);
    setHour(23); // papaya's "morning" schedule is not active now
    liveMap = { longone: 'l1' }; liveSince = {};
    await msg({ type: 'start' }); await settle(15);
    check('starts on longone', st().current === 'longone', st().current);
    for (let i = 0; i < 15; i++) { advance(20000); await beat('longone'); } // 5 minutes watched
    liveMap.papaya = 'p1'; // she goes live, at an hour outside her schedule
    advance(20000); await beat('longone'); await tick(); await settle(15);
    check('cuts in right away, outside her schedule', st().current === 'papaya' && farmUrl() === 'https://www.twitch.tv/papaya', [st().current, farmUrl()]);
    check('log says why', store.log.some((l) => /longone → papaya \(⚡ priority, went live/.test(l.text)), store.log.slice(0, 2));
    const q = (await msg({ type: 'getStatus' })).queue;
    check('queue: ⚡ first, interrupted channel kept its minutes', q[0].name === 'papaya' && q[0].quick && q.find((x) => x.name === 'longone').watchedMs >= 5 * 60000, q.map((x) => [x.name, x.watchedMs]));
    advance(30000);
    await msg({ type: 'markDone', name: 'papaya', done: true }); await settle(15);
    check('then back to the interrupted channel', st().current === 'longone', st().current);
    advance(61000); await beat('longone'); await tick(); await settle(10);
    check('a ⚡ channel that is done does not cut in again', st().current === 'longone', st().current);
    await msg({ type: 'stop' }); await settle(6);
  }

  console.log('# sound blocked by the browser');
  {
    const sx = clone(store.settings);
    sx.channels = [{ name: 'quiet', enabled: true, profileId: 'always' }];
    sx.options.pinChannels = []; sx.options.secondTab = false; sx.options.audioMode = 'low';
    await msg({ type: 'saveSettings', settings: sx });
    liveMap = { quiet: 'q1' }; liveSince = {};
    await msg({ type: 'start' }); await settle(15);
    const blocked = async () => (await msg({ type: 'getStatus' })).soundBlocked.join();
    advance(20000); await beat('quiet');
    check('no hint when sound is fine', (await blocked()) === '', await blocked());
    advance(20000); await beat('quiet', { soundBlocked: true });
    check('hint for tab 1 when blocked', (await blocked()) === '1', await blocked());
    const other = await chrome.tabs.create({ url: 'https://example.com/' });
    await chrome.tabs.update(other.id, { active: true });
    calls.activated.length = 0; st().lastPlayingAt = 0;
    advance(20000); await beat('quiet', { playing: false, soundBlocked: true }); await settle(10);
    check('paused by the browser: says so', st().status === 'blocked' && /paused/.test(st().statusText), [st().status, st().statusText]);
    check('and the tab is not flashed for nothing', calls.activated.length === 0, calls.activated);
    advance(20000); await beat('quiet', { soundBlocked: false });
    check('hint goes away once sound works', (await blocked()) === '', await blocked());
    await msg({ type: 'stop' }); await settle(6);
    check('no hint when stopped', (await blocked()) === '', await blocked());
  }

  console.log('# one live channel needs one tab');
  {
    const sx = clone(store.settings);
    sx.channels = ['aone', 'btwo'].map((name) => ({ name, enabled: true, profileId: 'always' }));
    sx.options.pinChannels = []; sx.options.secondTab = true; sx.options.rushLongStreams = false; sx.options.audioMode = 'low';
    await msg({ type: 'saveSettings', settings: sx });
    liveMap = { aone: 'a1' }; liveSince = {};
    await msg({ type: 'start' }); await settle(20);
    const p2 = async () => (await msg({ type: 'getStatus' })).tab2;
    check('one live channel: tab 2 not open', st().current === 'aone' && st().pin.tabId == null && st().pin.status === 'parked' && (await p2()).open === false, [st().current, st().pin]);

    liveMap.btwo = 'b1'; advance(61000); await beat('aone'); await tick(); await settle(20);
    const t1 = st().tabId, t2 = st().pin.tabId;
    check('second channel starts: tab 2 opens on it', t2 != null && st().pin.current === 'btwo' && tabs.get(t2).url === 'https://www.twitch.tv/btwo', st().pin);

    await chrome.tabs.update(t2, { active: true }); calls.removed.length = 0; // tab 2 is the one on screen
    delete liveMap.btwo; advance(61000); await beat('aone'); await tick(); await settle(20);
    check('it ends: tab 2 closed, playing tab shown', calls.removed.join() === String(t2) && tabs.get(t1).active && st().pin.tabId == null, [calls.removed, st().pin]);
    check('"use 2 tabs" stays on, still running', store.settings.options.secondTab === true && st().running && st().current === 'aone');

    liveMap.btwo = 'b2'; advance(61000); await beat('aone'); await tick(); await settle(20);
    const t3 = st().pin.tabId;
    check('next start opens tab 2 again', t3 != null && st().pin.current === 'btwo', st().pin);

    await chrome.tabs.update(t1, { active: true }); calls.removed.length = 0; // tab 1 on screen, and its channel ends
    delete liveMap.aone; advance(61000); await msg({ type: 'heartbeat', page: 'channel', channel: 'btwo', playing: true }, t3); await tick(); await settle(20);
    check('tab 1 ran out: playing tab 2 becomes tab 1', st().tabId === t3 && st().current === 'btwo' && st().running && st().pin.tabId == null, [st().tabId, t3, st().current, st().running]);
    check('idle tab closed, playing tab shown and not reloaded', calls.removed.join() === String(t1) && tabs.get(t3).active && tabs.get(t3).url === 'https://www.twitch.tv/btwo', calls.removed);
    const h = await msg({ type: 'hello' }, t3);
    check('it now labels itself tab 1', h.farm && h.slot === 1, h);

    const mine = await chrome.tabs.create({ url: 'https://example.com/' });
    liveMap.aone = 'a2'; advance(61000); await beat('btwo'); await tick(); await settle(20);
    await chrome.tabs.update(mine.id, { active: true });
    delete liveMap.aone; advance(61000); await beat('btwo'); await tick(); await settle(20);
    check('your own tab is never switched away from', tabs.get(mine.id).active && st().pin.tabId == null, st().pin);

    delete liveMap.btwo; advance(61000); await beat('btwo'); await tick(); await settle(20);
    check('nothing live: one waiting tab, no second', st().running && st().status === 'offline' && st().tabId === t3 && st().pin.tabId == null, [st().status, st().pin]);
    await msg({ type: 'stop' }); await settle(6);
  }

  console.log('# sidebar flame as a backup');
  {
    const sx = clone(store.settings);
    sx.channels = ['longlady', 'fav'].map((name) => ({ name, enabled: true, profileId: 'always' }));
    sx.options.pinChannels = []; sx.options.secondTab = false; sx.options.waitForChest = false; sx.options.rushLongStreams = false; sx.options.whenAllDone = 'top';
    sx.channels.reverse();
    await msg({ type: 'saveSettings', settings: sx });
    liveMap = { longlady: 'L1', fav: 'F1' }; liveSince = {};
    await msg({ type: 'start' }); await settle(15);
    const watch = async (ch) => { for (let i = 0; i < 48; i++) { advance(20000); await beat(ch, { flames: [ch] }); } await settle(15); };
    const back = () => store.log.filter((l) => /flame for longlady/.test(l.text)).length;
    await watch('fav'); await watch('longlady');
    check('both done, back on the favourite', st().credit.longlady.done && st().credit.fav.done && st().current === 'fav', [st().current, st().credit]);
    await beat('fav', { flames: ['longlady'] }); await settle(10);
    check('flame just after finishing: ignored', back() === 0 && st().credit.longlady.done);
    advance(11 * 60000); await beat('fav', { flames: null }); await beat('fav', { flames: [] }); await settle(10);
    check('no flame: nothing happens', back() === 0 && st().current === 'fav');
    await beat('fav', { flames: ['longlady', 'stranger'] }); await settle(15);
    check('same stream, flame is back: goes there', back() === 1 && st().current === 'longlady' && !st().credit.longlady.done, [st().current, store.log[0]]);
    check('shown in the queue, only for your channels', (await msg({ type: 'getStatus' })).queue.find((x) => x.name === 'longlady').flame && st().flames.join() === 'longlady', st().flames);
    await watch('longlady');
    advance(30 * 60000); await beat('fav', { flames: ['longlady'] }); await settle(15);
    check('flame that never goes away: no loop', back() === 1 && st().current === 'fav', [back(), st().current]);
    advance(3 * 3600000); await beat('fav', { flames: ['longlady'] }); await settle(15);
    check('but tried again after 3 hours', back() === 2, back());
    await msg({ type: 'markDone', name: 'longlady', done: true }); await settle(10);
    advance(4 * 3600000); await beat('fav', { flames: ['longlady'] }); await settle(15);
    check('your own "done" mark is respected', back() === 2, back());
    await msg({ type: 'stop' }); await settle(6);
  }

  console.log('# stop means off');
  {
    const sx = clone(store.settings);
    sx.channels = ['offone', 'offtwo'].map((name) => ({ name, enabled: true, profileId: 'always' }));
    sx.options.pinChannels = []; sx.options.secondTab = true; sx.options.rushLongStreams = false; sx.options.claimInAllTabs = true;
    await msg({ type: 'saveSettings', settings: sx });
    liveMap = { offone: 'x1', offtwo: 'x2' }; liveSince = {};
    await msg({ type: 'start' }); await settle(25);
    const a = st().tabId, b = st().pin.tabId;
    check('running: tabs may claim', a != null && b != null && (await msg({ type: 'hello' }, 4242)).on === true, [a, b]);
    await chrome.tabs.update(a, { active: true }); calls.removed.length = 0;
    await msg({ type: 'stop' }); await settle(10);
    check('stopped: no tab may claim, yours included', (await msg({ type: 'hello' }, 4242)).on === false && (await msg({ type: 'hello' }, a)).farm === false);
    check('hidden farming tab closed, the one on screen kept', calls.removed.join() === String(b) && tabs.has(a), calls.removed);
    check('"use 2 tabs" is still on', store.settings.options.secondTab === true);
    const logs = store.log.length, credit = JSON.stringify(st().credit);
    await msg({ type: 'streakToast', channel: 'offone', streak: 5 }, a);
    for (let i = 0; i < 5; i++) { advance(20000); await msg({ type: 'heartbeat', me: 'someoneelse', page: 'channel', channel: 'offone', playing: true, flames: ['offtwo'] }, a); }
    await tick(); await settle(6);
    check('stopped: nothing counted, logged or opened', store.log.length === logs && JSON.stringify(st().credit) === credit && st().pin.tabId == null, store.log[0]);
    await msg({ type: 'start' }); await settle(25);
    check('start again: reuses the tab left open, reopens tab 2', st().tabId === a && st().pin.tabId != null && st().running, [st().tabId, a, st().pin.tabId]);
    await chrome.tabs.update(a, { active: false }).catch(() => {}); tabs.get(a).active = false; calls.removed.length = 0;
    await msg({ type: 'stop' }); await settle(10);
    check('neither on screen: both closed, still just stopped', calls.removed.length === 2 && !st().running && st().tabId == null && store.settings.options.secondTab === true, calls.removed);
  }

  console.log('# keep the computer awake');
  {
    const sx = clone(store.settings);
    sx.channels = ['awakeone', 'awaketwo'].map((name) => ({ name, enabled: true, profileId: 'always' }));
    sx.options.pinChannels = []; sx.options.secondTab = false;
    await msg({ type: 'saveSettings', settings: sx }); await settle(4);
    check('stopped: the computer may sleep', chrome.power.level === null, chrome.power.level);
    liveMap = { awakeone: 'w1' }; liveSince = {};
    await msg({ type: 'start' }); await settle(15);
    check('watching: computer and screen stay on', st().current === 'awakeone' && chrome.power.level === 'display', chrome.power.level);
    liveMap = {}; advance(60000); await tick(); await settle(6);
    check('nothing live: the computer may sleep', st().running && !st().current && chrome.power.level === null, chrome.power.level);
    liveMap = { awaketwo: 'w2' }; advance(60000); await tick(); await settle(10);
    check('live again: kept awake again', st().current === 'awaketwo' && chrome.power.level === 'display', chrome.power.level);
    await msg({ type: 'stop' }); await settle(6);
    check('Stop: the computer may sleep', chrome.power.level === null, chrome.power.level);
    await msg({ type: 'start' }); await settle(15);
    const off = clone(store.settings); off.options.keepAwake = false;
    await msg({ type: 'saveSettings', settings: off }); await settle(8);
    check('setting off while watching: the computer may sleep', st().current === 'awaketwo' && chrome.power.level === null, chrome.power.level);
    delete off.options.keepAwake;
    await msg({ type: 'saveSettings', settings: off }); await settle(8);
    check('on by default, also for older settings', store.settings.options.keepAwake === true && chrome.power.level === 'display', chrome.power.level);
    await msg({ type: 'stop' }); await settle(6);
    const power = chrome.power; delete chrome.power;
    await msg({ type: 'start' }); await settle(15);
    check('no power API (Firefox): still runs', st().running && st().current === 'awaketwo', st().statusText);
    await msg({ type: 'stop' }); await settle(6);
    chrome.power = power;
  }

  console.log('# who am I / followed / empty list');
  {
    await msg({ type: 'start' }); await settle(15);
    await msg({ type: 'hello', me: 'OGComfuzio' }, 777);
    await msg({ type: 'followingLive', names: ['nalaplayss', 'MagicMagyTv', 'bad name!'], loggedIn: true }, 777);
    await msg({ type: 'followingLive', names: ['littleswedish'], loggedIn: true }, 777);
    await msg({ type: 'followingLive', names: ['shouldnotstick'], loggedIn: false }, 777);
    const g2 = await msg({ type: 'getStatus' });
    check('me remembered (lowercased)', g2.me === 'ogcomfuzio', g2.me);
    check('followed accumulates across scans', ['nalaplayss', 'magicmagytv', 'littleswedish'].every((n) => g2.followed.includes(n)) && !g2.followed.includes('shouldnotstick'), g2.followed);

    const sx = clone(store.settings); sx.channels = [];
    await msg({ type: 'saveSettings', settings: sx }); await settle(4);
    await msg({ type: 'start' }); await settle(12);
    check('empty list explained', st().running && st().status === 'offline' && /list is empty/.test(st().statusText), st().statusText);
    check('toolbar tooltip shows reason', /list is empty/.test(chrome.action._title || ''), chrome.action._title);
    await msg({ type: 'stop' }); await settle(6);
    check('tooltip says stopped', chrome.action._title === 'Streak Keeper: stopped', chrome.action._title);
  }

  console.log('# suggested channels');
  {
    liveMap.ogcomfuzio = 'p1';
    advance(31 * 60000);
    const before = promoHits;
    let pr = await msg({ type: 'getPromos' });
    check('promo download attempted', promoHits === before + 1, promoHits);
    check('404 -> built-in list', pr.show && pr.channels.map((c) => c.name).join() === 'ogcomfuzio,nalaplayss', pr);
    check('promo live flags', pr.channels[0].live === true && pr.channels[1].live === false, pr.channels);
    pr = await msg({ type: 'getPromos' });
    check('failed download retried only after 30 min', promoHits === before + 1, promoHits);

    advance(31 * 60000);
    const today = new Date(NOW);
    const iso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    const plus = (n) => iso(new Date(today.getTime() + n * 86400000));
    promoReply = {
      promoteUrl: 'https://e-arena.gr/promote',
      channels: [
        { name: 'https://www.twitch.tv/OGComfuzio', label: 'Developer', text: 'hi   there' },
        { name: 'bad name!', text: 'x' },
        { name: 'paidone', sponsored: true, label: 'Totally organic', text: 'Paid', from: plus(-1), until: plus(6) },
        { name: 'expired', sponsored: true, until: plus(-1) },
        { name: 'future', from: plus(2) },
        { name: 'ogcomfuzio', text: 'duplicate' },
        { name: 'todayonly', from: iso(today), until: iso(today) }
      ]
    };
    pr = await msg({ type: 'getPromos' });
    check('remote list used', pr.promoteUrl === 'https://e-arena.gr/promote' && pr.channels.map((c) => c.name).join() === 'ogcomfuzio,paidone,todayonly', pr.channels.map((c) => c.name));
    check('url name cleaned + text squashed', pr.channels[0].text === 'hi there');
    check('sponsored label forced', pr.channels[1].sponsored && pr.channels[1].label === 'Sponsored', pr.channels[1]);

    promoReply = { promoteUrl: 'https://evil.example/e-arena.gr', channels: [{ name: 'ogcomfuzio' }] };
    advance(7 * 3600000);
    pr = await msg({ type: 'getPromos' });
    check('foreign promote link rejected', pr.promoteUrl === 'https://e-arena.gr', pr.promoteUrl);
    promoReply = { promoteUrl: 'https://e-arena.gr/promote', channels: [{ name: 'ogcomfuzio' }, { name: 'paidone', sponsored: true }, { name: 'todayonly' }] };
    advance(7 * 3600000);
    pr = await msg({ type: 'getPromos' });

    promoReply = 'garbage';
    advance(7 * 3600000);
    pr = await msg({ type: 'getPromos' });
    check('bad download keeps last good list', pr.channels.length === 3, pr.channels.map((c) => c.name));

    const runningBefore = st().running;
    const sx = clone(store.settings); sx.options.showSuggestions = false;
    await msg({ type: 'saveSettings', settings: sx }); await settle(4);
    const hits = promoHits;
    advance(8 * 3600000); await tick();
    pr = await msg({ type: 'getPromos' });
    check('hidden -> show false, no download', pr.show === false && promoHits === hits, [pr, promoHits, hits]);
    check('promos never in rotation', !store.settings.channels.some((c) => ['ogcomfuzio', 'paidone', 'nalaplayss'].includes(c.name)) && st().running === runningBefore);
  }

  console.log(`\n${passes} passed, ${fails} failed`);
  process.exit(fails ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(2); });
