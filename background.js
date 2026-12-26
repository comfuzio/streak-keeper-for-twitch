/*! Streak Keeper for Twitch | (c) 2026 e-arena.gr | All rights reserved. See LICENSE.txt. */
'use strict';

/* ======================================================================
 * Twitch Streak Keeper - background service worker
 * Owns all state: schedules, live detection, farm-tab control, recovery.
 * ==================================================================== */

const GQL_URL = 'https://gql.twitch.tv/gql';
const GQL_CLIENT_ID = 'kimne78kx3ncx6brgo4mv6wki5h1ko'; // Twitch web client's public id
const TWITCH = 'https://www.twitch.tv/';
const FOLLOWING_URL = TWITCH + 'directory/following/live';

const LIVE_TTL_MS = 55 * 1000;            // how often live status is re-queried
const STALE_HEARTBEAT_MS = 150 * 1000;    // no heartbeat for this long -> reload tab
const STUCK_NOT_PLAYING_MS = 180 * 1000;  // live but player not advancing -> reload
const NAV_GRACE_MS = 25 * 1000;           // ignore channel mismatch right after navigating
const RAID_DWELL_MS = 60 * 1000;          // after a raid lands, stay this long so the raid counts, then carry on
const MAX_BEAT_GAP_MS = 90 * 1000;        // max watch time credited between two heartbeats
const SCAN_TIMEOUT_MS = 90 * 1000;
const SCAN_FALLBACK_VALID_MS = 20 * 60 * 1000;
const STALE_LIVE_MS = 5 * 60 * 1000;        // live flags older than this are dropped when the check keeps failing
const SKIP_DURATION_MS = 30 * 60 * 1000;
const FORCE_DONE_MS = 30 * 60 * 1000;     // "Watch now" on an already-done channel holds it this long
const MAX_LOG = 150;
const MAX_PINS = 3;

const DEFAULT_SETTINGS = {
  channels: [],
  profiles: [
    { id: 'morning', name: 'Morning', start: 6, end: 14, always: false },
    { id: 'night', name: 'Night', start: 18, end: 2, always: false },
    { id: 'always', name: 'Always Active', start: 0, end: 0, always: true }
  ],
  options: {
    audioMode: 'low',      // 'low' = unmuted at volumePercent, 'mute', 'none' = leave audio alone
    volumePercent: 1,
    pinChannels: [],       // up to MAX_PINS channels that always go first, in this order
    secondTab: false,      // true: two farming tabs rotate at the same time (two channels at once)
    lowQuality: true,
    rotateOnClaim: true,
    watchMinutes: 15,
    waitForChest: true,    // after the watch time, stay until the bonus chest is claimed...
    chestMaxMinutes: 35,   // ...but never longer than this in total
    shareStreaks: false,   // click Twitch's "Share" on the "N-stream streak reached!" popup in farming tabs
    claimInAllTabs: true,
    pinTab: false,         // pinned tabs show only an icon, so off by default (the tab title shows the channel)
    keepAwake: true,       // computer and screen stay on while a channel is being watched
    wakeTabs: true,        // briefly show a background farming tab whose stream won't start, then switch back
    labelTabs: true,       // tab title "▶ channel · SK 1" and a numbered tab icon
    lightTabs: true,       // farming tabs: hide chat messages (less CPU/GPU); the bonus chest still works
    autoScanMinutes: 0,
    whenAllDone: 'top',    // every streak credited: 'top' = go to the highest-priority live channel, 'stay' = keep the current one
    showSuggestions: true, // "Suggested channels" card in the popup (display only, never auto-watched)
    finishCurrent: true,   // a channel that goes live higher in the list waits until the current one is credited
    rushLongStreams: true, // streams live for rushHours+ that still need their streak go next (after pins)
    rushHours: 3
  }
};

const DEFAULT_STATE = {
  running: false,
  tabId: null,
  current: null,
  status: 'idle',
  statusText: 'Not running',
  statusAt: 0,
  navAt: 0,
  lastHeartbeat: 0,
  lastPlayingAt: 0,
  live: {},
  liveCheckedAt: 0,
  apiError: null,
  credit: {},
  skipped: {},
  lastScan: null,
  scanTabId: null,
  scanStartedAt: 0,
  pin: null
};

const DEFAULT_PIN = {
  // second farming tab (kept under the old "pin" key so saved state carries over)
  tabId: null,
  current: null,
  statusAt: 0,
  status: 'idle',
  statusText: '',
  navAt: 0,
  lastHeartbeat: 0,
  lastPlayingAt: 0
};

/* ---------------------------------------------------------------- utils */

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const rand = (min, max) => Math.floor(min + Math.random() * (max - min));
const humanDelay = () => sleep(rand(1500, 4000));

function cleanName(s) {
  return String(s || '')
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\/(www\.)?twitch\.tv\//, '')
    .replace(/^@/, '')
    .split(/[/?#]/)[0]
    .trim();
}
const validName = (s) => /^[a-z0-9_]{2,25}$/.test(s);

const RESERVED_PATHS = new Set([
  'directory', 'videos', 'settings', 'search', 'downloads', 'p', 'subscriptions',
  'inventory', 'drops', 'wallet', 'friends', 'turbo', 'jobs', 'popout', 'moderator',
  'u', 'login', 'signup', 'messages', 'payments', 'prime', 'store', 'broadcast'
]);

function channelFromUrl(url) {
  try {
    const u = new URL(url);
    if (u.hostname !== 'www.twitch.tv') return null;
    const parts = u.pathname.split('/').filter(Boolean);
    if (parts.length !== 1) return null;
    const name = parts[0].toLowerCase();
    return !RESERVED_PATHS.has(name) && validName(name) ? name : null;
  } catch {
    return null;
  }
}

const clampInt = (v, min, max, def) => {
  const n = parseInt(v, 10);
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : def;
};

/* Serialize every state mutation so events never clobber each other. */
let queue = Promise.resolve();
function serial(fn) {
  const run = queue.then(fn, fn);
  queue = run.catch((e) => console.warn('[TSK]', e));
  return run;
}
function later(fn, ms = 1000) {
  setTimeout(() => serial(fn), ms);
}

/* -------------------------------------------------------------- storage */

function mergeSettings(s) {
  s = s || {};
  return {
    channels: Array.isArray(s.channels) ? s.channels : structuredClone(DEFAULT_SETTINGS.channels),
    profiles: Array.isArray(s.profiles) && s.profiles.length ? s.profiles : structuredClone(DEFAULT_SETTINGS.profiles),
    options: Object.assign({}, DEFAULT_SETTINGS.options, s.options || {})
  };
}

function sanitizeSettings(raw) {
  const m = mergeSettings(raw);
  const profiles = m.profiles.map((p) => ({
    id: String(p.id || 'p' + Date.now()),
    name: String(p.name || 'Profile').slice(0, 30),
    start: clampInt(p.start, 0, 23, 0),
    end: clampInt(p.end, 0, 23, 0),
    always: !!p.always
  }));
  if (!profiles.some((p) => p.always)) {
    profiles.push({ id: 'always', name: 'Always Active', start: 0, end: 0, always: true });
  }
  const alwaysId = profiles.find((p) => p.always).id;
  const ids = new Set(profiles.map((p) => p.id));
  const seen = new Set();
  const channels = m.channels
    .map((c) => ({
      name: cleanName(c.name),
      enabled: c.enabled !== false,
      profileId: ids.has(String(c.profileId)) ? String(c.profileId) : alwaysId,
      quick: c.quick === true // ⚡ priority: short/random streams, cut in as soon as they go live
    }))
    .filter((c) => validName(c.name) && !seen.has(c.name) && seen.add(c.name));
  const o = m.options;
  const audioMode = ['low', 'mute', 'none'].includes(o.audioMode) ? o.audioMode : 'low';
  const rawPins = Array.isArray(o.pinChannels) && o.pinChannels.length ? o.pinChannels : o.pinChannel ? [o.pinChannel] : [];
  const pins = [];
  for (const n of rawPins.map(cleanName)) {
    if (validName(n) && !pins.includes(n) && channels.some((c) => c.name === n)) pins.push(n);
  }
  const options = {
    audioMode,
    volumePercent: clampInt(o.volumePercent, 1, 100, 1),
    pinChannels: pins.slice(0, MAX_PINS),
    secondTab: o.secondTab === true,
    lowQuality: !!o.lowQuality,
    rotateOnClaim: !!o.rotateOnClaim,
    claimInAllTabs: !!o.claimInAllTabs,
    pinTab: !!o.pinTab,
    watchMinutes: clampInt(o.watchMinutes, 1, 240, 15),
    waitForChest: o.waitForChest !== false,
    shareStreaks: o.shareStreaks === true,
    chestMaxMinutes: Math.max(clampInt(o.watchMinutes, 1, 240, 15), clampInt(o.chestMaxMinutes, 1, 240, 35)),
    autoScanMinutes: clampInt(o.autoScanMinutes, 0, 240, 0),
    whenAllDone: o.whenAllDone === 'stay' ? 'stay' : 'top',
    showSuggestions: o.showSuggestions !== false,
    finishCurrent: o.finishCurrent !== false,
    keepAwake: o.keepAwake !== false,
    wakeTabs: o.wakeTabs !== false,
    labelTabs: o.labelTabs !== false,
    lightTabs: o.lightTabs !== false,
    rushLongStreams: o.rushLongStreams !== false,
    rushHours: clampInt(o.rushHours, 1, 24, 3)
  };
  return { channels, profiles, options };
}

async function load() {
  const d = await chrome.storage.local.get(['settings', 'state', 'log']);
  const settings = mergeSettings(d.settings);
  const state = Object.assign(structuredClone(DEFAULT_STATE), d.state || {});
  state.pin = Object.assign({}, DEFAULT_PIN, state.pin || {});
  return { settings, state, log: Array.isArray(d.log) ? d.log : [] };
}

async function saveState(state) {
  await chrome.storage.local.set({ state });
  updateBadge(state);
  await keepAwake(state);
}

/* While a channel is being watched, keep the computer and its screen on. The screen matters too: once
   it turns off, the browser counts every window as hidden and won't start the next stream. */
async function keepAwake(state) {
  if (!chrome.power) return; // Firefox has no such API
  const { settings } = await chrome.storage.local.get('settings');
  const on = mergeSettings(settings).options.keepAwake;
  try {
    if (on && state.running && (state.current || state.pin.current)) chrome.power.requestKeepAwake('display');
    else chrome.power.releaseKeepAwake();
  } catch {
    /* not supported in this browser build */
  }
}

async function addLog(type, channel, text) {
  const { log } = await chrome.storage.local.get('log');
  const arr = Array.isArray(log) ? log : [];
  arr.unshift({ t: Date.now(), type, channel: channel || null, text });
  if (arr.length > MAX_LOG) arr.length = MAX_LOG;
  await chrome.storage.local.set({ log: arr });
}

function setStatus(state, status, text) {
  state.status = status;
  state.statusText = text;
  state.statusAt = Date.now();
}

function updateBadge(state) {
  const map = {
    watching: ['ON', '#00a86b'],
    claimed: ['✓', '#9147ff'],
    streak: ['✓', '#9147ff'],
    searching: ['…', '#d98c00'],
    offline: ['zz', '#6b6b6b'],   // running, but nothing on the list is live right now
    blocked: ['!', '#d98c00'],     // the browser doesn't let the tab play
    error: ['!', '#d13438']
  };
  const [text, color] = state.running ? map[state.status] || ['ON', '#9147ff'] : ['', '#000000'];
  chrome.action.setBadgeText({ text }).catch(() => {});
  chrome.action.setBadgeBackgroundColor({ color }).catch(() => {});
  const title = state.running ? `Streak Keeper: ${state.statusText || 'running'}` : 'Streak Keeper: stopped';
  chrome.action.setTitle({ title: title.slice(0, 200) }).catch(() => {});
}

/* ------------------------------------------------------------ schedules */

function profileActive(p, hour) {
  if (p.always) return true;
  const s = +p.start;
  const e = +p.end;
  if (s === e) return true;
  return s < e ? hour >= s && hour < e : hour >= s || hour < e;
}

/** Ordered list of channels eligible right now. Tier 0 = active time slot, tier 1 = Always Active. */
function priorityList(settings, date = new Date()) {
  const hour = date.getHours();
  const byId = Object.fromEntries(settings.profiles.map((p) => [p.id, p]));
  const fallbackProfile = settings.profiles.find((p) => p.always);
  const timed = [];
  const always = [];
  for (const c of settings.channels) {
    if (!c.enabled) continue;
    const p = byId[c.profileId] || fallbackProfile;
    if (!p) continue;
    const quick = c.quick === true;
    if (p.always) always.push({ name: c.name, profile: p.name, tier: 1, quick });
    else if (profileActive(p, hour)) timed.push({ name: c.name, profile: p.name, tier: 0, quick });
    else if (quick) always.push({ name: c.name, profile: p.name, tier: 1, quick }); // ⚡ channels count at any hour
  }
  const seen = new Set();
  return [...timed, ...always].filter((x) => !seen.has(x.name) && seen.add(x.name));
}

/* ------------------------------------------------------- live detection */

// Twitch allows at most 15 root fields per query, so ask with users(logins: [...]) in groups of 100.
const GQL_LOGINS_PER_FIELD = 100;
const GQL_MAX_FIELDS = 15;

async function fetchLive(names) {
  if (!names.length) return {};
  const groups = [];
  for (let i = 0; i < names.length; i += GQL_LOGINS_PER_FIELD) groups.push(names.slice(i, i + GQL_LOGINS_PER_FIELD));
  const out = {};
  for (let i = 0; i < groups.length; i += GQL_MAX_FIELDS) {
    Object.assign(out, await fetchLiveBatch(groups.slice(i, i + GQL_MAX_FIELDS)));
  }
  return out;
}

async function fetchLiveBatch(groups) {
  const fields = groups
    .map((g, i) => `g${i}: users(logins: ${JSON.stringify(g)}) { login stream { id type createdAt } }`)
    .join('\n');
  const res = await fetch(GQL_URL, {
    method: 'POST',
    headers: { 'Client-Id': GQL_CLIENT_ID, 'Content-Type': 'text/plain;charset=UTF-8' },
    body: JSON.stringify({ query: `query { ${fields} }` })
  });
  if (!res.ok) throw new Error('Twitch GQL HTTP ' + res.status);
  const json = await res.json();
  if (!json || !json.data) {
    const why = json && Array.isArray(json.errors) && json.errors[0] && json.errors[0].message;
    throw new Error('Twitch GQL returned no data' + (why ? ` (${String(why).slice(0, 120)})` : ''));
  }
  const out = {};
  groups.forEach((g, gi) => {
    const list = json.data['g' + gi];
    if (!Array.isArray(list)) throw new Error('Twitch GQL returned no data');
    g.forEach((n, i) => {
      const u = list[i];
      out[n] = {
        live: !!(u && u.stream),
        streamId: u && u.stream ? String(u.stream.id) : null,
        since: u && u.stream && u.stream.createdAt ? Date.parse(u.stream.createdAt) || null : null,
        exists: !!u
      };
    });
  });
  return out;
}

async function refreshLive(settings, state, force) {
  const names = settings.channels.filter((c) => c.enabled).map((c) => c.name);
  for (const pin of settings.options.pinChannels) if (!names.includes(pin)) names.push(pin);
  const now = Date.now();
  if (!force && now - state.liveCheckedAt < LIVE_TTL_MS) return;
  state.liveCheckedAt = now;
  const restarted = [];
  try {
    const result = await fetchLive(names);
    for (const n of names) {
      const next = { ...result[n], checkedAt: now, source: 'api' };
      if (next.live && next.streamId && isRestart(state, n, next.streamId)) restarted.push(n);
      state.live[n] = next;
    }
    state.apiError = null;
  } catch (e) {
    state.apiError = String((e && e.message) || e);
    // Fall back to the most recent Following-page scan. The scan has no stream ids: a channel that
    // was offline and is live again is a new stream (a restart), so it gets a new key, never the old id.
    if (state.lastScan && now - state.lastScan.at < SCAN_FALLBACK_VALID_MS) {
      for (const n of names) {
        const prev = state.live[n];
        const live = state.lastScan.names.includes(n);
        const streamId = !live ? null : prev && prev.live && prev.streamId ? prev.streamId : `scan-${state.lastScan.at}`;
        if (live && isRestart(state, n, streamId)) restarted.push(n);
        state.live[n] = { live, streamId, checkedAt: state.lastScan.at, source: 'scan' };
      }
    } else {
      // No usable answer for a while: don't keep trusting old "live" flags.
      for (const n of names) {
        const l = state.live[n];
        if (l && l.live && now - (l.checkedAt || 0) > STALE_LIVE_MS) state.live[n] = { ...l, live: false, source: 'stale' };
      }
    }
  }
  for (const n of restarted) {
    await addLog('info', n, `${n} started a new stream — its streak counts again, back in the queue`);
  }
}

/** Twitch's own stream id (not a "scan-…" or "day-…" stand-in). */
const realStreamId = (k) => !!k && !/^(scan|day)-/.test(String(k));

/** A channel whose earlier stream is done went live with a different stream (restart or new broadcast). */
function isRestart(state, name, newKey) {
  const c = state.credit[name];
  if (!c || !c.done || !c.streamKey || c.streamKey === newKey || c.restartLogged) return false;
  // A scan's stand-in key turning into Twitch's real id is the same stream, not a restart.
  if (String(c.streamKey).startsWith('scan-') && realStreamId(newKey)) return false;
  c.restartLogged = true;
  return true;
}

/* --------------------------------------------------- streak / credit */

function streamKey(state, name) {
  const l = state.live[name];
  return (l && l.streamId) || 'day-' + new Date().toISOString().slice(0, 10);
}

function isCredited(state, name) {
  const c = state.credit[name];
  return !!(c && c.done && c.streamKey === streamKey(state, name));
}

function creditFor(state, name) {
  const key = streamKey(state, name);
  let c = state.credit[name];
  if (!c || c.streamKey !== key) {
    c = { streamKey: key, watchedMs: 0, claims: 0, done: false, doneReason: null, lastBeat: 0 };
    state.credit[name] = c;
  }
  return c;
}

/* ------------------------------------------------------------ farming tabs */
// Tab 1 is the rotation record on `state` itself; tab 2 (optional) is `state.pin`.
// Both carry: tabId, current, status, statusText, statusAt, navAt, lastHeartbeat, lastPlayingAt.

const slots = (settings, state) => (settings.options.secondTab ? [state, state.pin] : [state]);
const slotLabel = (state, rec) => (rec === state ? 'Tab 1' : 'Tab 2');
const otherSlot = (state, rec) => (rec === state ? state.pin : state);

/** Ordered live candidates: pinned channels first (in pin order), then the schedule order. */
function candidates(settings, state) {
  const pins = settings.options.pinChannels;
  const rank = (n) => {
    const i = pins.indexOf(n);
    return i < 0 ? MAX_PINS : i;
  };
  return priorityList(settings)
    .filter((x) => state.live[x.name] && state.live[x.name].live)
    .map((x, i) => [x, i])
    .sort((a, b) => rank(a[0].name) - rank(b[0].name) || a[1] - b[1])
    .map((a) => a[0]);
}

/** How long a channel has been live (ms), or 0 if unknown. */
function liveFor(state, name, now = Date.now()) {
  const l = state.live[name];
  return l && l.live && l.since ? Math.max(0, now - l.since) : 0;
}

function fmtDur(ms) {
  const m = Math.floor(ms / 60000);
  return m >= 60 ? `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, '0')}m` : `${m}m`;
}

/** A live stream that still needs its streak and has been on long enough that it may end soon. */
function isRush(settings, state, name, now = Date.now()) {
  return (
    settings.options.rushLongStreams &&
    !isCredited(state, name) &&
    liveFor(state, name, now) >= settings.options.rushHours * 3600000
  );
}

/** Next channel that still needs its streak: pins first, then long-running streams (longest first), then list order. */
function nextPending(settings, state, pool, now) {
  const pending = pool.filter((x) => !isCredited(state, x.name));
  if (!pending.length) return null;
  const pinned = pending.find((x) => settings.options.pinChannels.includes(x.name));
  if (pinned) return pinned;
  const rush = pending
    .filter((x) => isRush(settings, state, x.name, now))
    .sort((a, b) => liveFor(state, b.name, now) - liveFor(state, a.name, now));
  return rush[0] || pending[0];
}

/** Highest-priority live channel for this tab whose current stream is not done, skipping the other tab's channel. */
function pickTarget(settings, state, rec = state) {
  const now = Date.now();
  const other = settings.options.secondTab ? otherSlot(state, rec) : null;
  const taken = other && other.current ? other.current : null;
  const live = candidates(settings, state).filter((x) => x.name !== taken);
  if (!live.length) return null;

  // "Watch now" applies to tab 1.
  const f = state.forced;
  if (f && rec === state) {
    const hit = live.find((x) => x.name === f.name);
    const over = !hit || (f.untilDone ? isCredited(state, f.name) : now > f.until);
    if (over) state.forced = null;
    else return hit;
  }
  const pool0 = f && rec !== state ? live.filter((x) => x.name !== f.name) : live;
  const skipped = state.skipped || {};
  const available = pool0.filter((x) => !(skipped[x.name] > now));
  const pool = available.length ? available : pool0;
  if (!pool.length) return null;
  // ⚡ Priority channels (short or random streams) cut in right away, even mid-channel. The channel they
  // interrupt keeps its watched minutes and is finished later.
  const quick = pool.filter((x) => x.quick && !isCredited(state, x.name));
  if (quick.length) return quick.find((x) => x.name === rec.current) || quick[0];
  if (settings.options.finishCurrent && rec.current) {
    // Don't abandon a channel half-way: stay until it is done, then move on in list order.
    const cur = pool.find((x) => x.name === rec.current);
    if (cur && !isCredited(state, cur.name)) return cur;
  }
  const pending = nextPending(settings, state, pool, now);
  if (pending) return pending;
  // Everything done: farm points on the favourites (top of the list) or stay where we are.
  if (settings.options.whenAllDone === 'stay') return pool.find((x) => x.name === rec.current) || pool[0];
  return pool[0];
}

/* ------------------------------------------------------------ tab control */

async function getTab(id) {
  if (id == null) return null;
  try {
    return await chrome.tabs.get(id);
  } catch {
    return null;
  }
}

async function ensureTab(settings, state, rec = state) {
  let tab = await getTab(rec.tabId);
  if (!tab) {
    tab = await chrome.tabs.create({ url: FOLLOWING_URL, active: false, pinned: !!settings.options.pinTab });
    rec.tabId = tab.id;
    rec.navAt = Date.now();
    rec.lastHeartbeat = 0;
    rec.current = null;
    await addLog('info', null, `Opened ${rec === state ? 'a new farming tab' : 'a second farming tab'}`);
  }
  try {
    await chrome.tabs.update(tab.id, { autoDiscardable: false });
  } catch {
    /* not supported in this browser build */
  }
  return tab;
}

/** rec = tab 1 (state) or tab 2 (state.pin). */
async function navigate(rec, tabId, url) {
  await chrome.tabs.update(tabId, { url });
  rec.navAt = Date.now();
  rec.lastPlayingAt = 0;
  rec.wakes = 0;
}

/* Browsers don't start video in a tab that hasn't been shown since it loaded. A farming tab that
   changed channel while you were looking at another tab can sit on "waiting for the player" forever.
   Fix: show it for a few seconds, then switch back to the tab you had open (unless you moved on). */
const WAKE_AFTER_MS = 15 * 1000;   // not playing this long after loading the channel
const WAKE_EVERY_MS = 60 * 1000;
const WAKE_MAX = 3;                // per channel load
const WAKE_SHOW_MS = 4000;

function needsWake(settings, rec, msg, now) {
  return (
    settings.options.wakeTabs &&
    msg.page === 'channel' &&
    !msg.playing &&
    !msg.offline &&
    !msg.soundBlocked && // it would pause again as soon as the tab is hidden
    (rec.lastPlayingAt || 0) < (rec.navAt || 0) &&
    now - (rec.navAt || 0) > WAKE_AFTER_MS &&
    now - (rec.wokeAt || 0) > WAKE_EVERY_MS &&
    (rec.wakes || 0) < WAKE_MAX
  );
}

async function wakeTab(tabId, label, ch) {
  const tab = await getTab(tabId);
  if (!tab) return;
  if (tab.active) {
    // Already the shown tab of its window: the window itself is minimized or hidden, or the screen is off.
    await addLog('info', ch, `${label}: ${ch} won't start while its browser window is minimized or the screen is off. Leave that window open (it can be behind others) and the screen on.`);
    return;
  }
  let prev = null;
  try {
    [prev] = await chrome.tabs.query({ active: true, windowId: tab.windowId });
    await chrome.tabs.update(tabId, { active: true });
  } catch {
    return;
  }
  await addLog('recover', ch, `${label}: ${ch}'s player didn't start in the background — showed the tab for a moment`);
  await new Promise((r) => setTimeout(r, WAKE_SHOW_MS));
  try {
    const [nowActive] = await chrome.tabs.query({ active: true, windowId: tab.windowId });
    if (prev && nowActive && nowActive.id === tabId && prev.id !== tabId) await chrome.tabs.update(prev.id, { active: true });
  } catch {
    /* the tab you were on was closed */
  }
}

/** Reload a farming tab that was discarded, stopped heart-beating, or whose live player is stuck. */
async function checkTabHealth(rec, channel, state, label) {
  const tab = await getTab(rec.tabId);
  if (!tab) return;
  const now = Date.now();
  const lastSign = Math.max(rec.lastHeartbeat || 0, rec.navAt || 0);
  let why = null;
  if (tab.discarded || tab.status === 'unloaded') why = 'was discarded';
  else if (now - lastSign > STALE_HEARTBEAT_MS) why = 'stopped responding';
  else if (
    channel &&
    channelFromUrl(tab.url || '') === channel &&
    state.live[channel] &&
    state.live[channel].live &&
    now - (rec.navAt || 0) > STUCK_NOT_PLAYING_MS &&
    now - (rec.lastPlayingAt || 0) > STUCK_NOT_PLAYING_MS
  ) {
    // Reloading also picks up a browser setting you changed in the meantime.
    why = rec.soundBlocked ? 'is paused by the browser (sound not allowed for twitch.tv)' : 'player stuck (not playing)';
  }
  if (!why) return;
  await chrome.tabs.reload(tab.id);
  rec.navAt = now;
  rec.wakes = 0;
  await addLog('recover', channel, `${label} ${why} — reloaded`);
}

async function closeSecondTab(state, why) {
  const p = state.pin;
  if (p.tabId != null) {
    const t = await getTab(p.tabId);
    p.tabId = null;
    if (t) {
      try {
        await chrome.tabs.remove(t.id);
      } catch {
        /* already gone */
      }
    }
    await addLog('info', null, why);
  }
  Object.assign(p, { current: null, status: 'idle', statusText: '' });
}

/* One live channel needs one tab. An idle second tab on the Following page is worse than useless: when
   it is the one being shown, no video is on screen and the computer may go to sleep. */

/** If `idleId` is the tab being shown, show the playing tab instead (doesn't raise the window). */
async function showInstead(idleId, playingId) {
  const idle = await getTab(idleId);
  if (!idle || !idle.active || !(await getTab(playingId))) return;
  try {
    await chrome.tabs.update(playingId, { active: true });
  } catch {
    /* just closed */
  }
}

/** Tab 2 has nothing to watch: close it until another channel goes live. */
async function parkSecondTab(state) {
  const p = state.pin;
  if (p.tabId != null) {
    await showInstead(p.tabId, state.tabId);
    await closeSecondTab(state, 'Nothing else is live for tab 2 — closed it until another channel starts');
  }
  p.raid = null;
  setStatus(p, 'parked', 'Nothing else is live, so this tab is closed. It opens again when another of your channels starts.');
}

const SLOT_FIELDS = ['tabId', 'current', 'status', 'statusText', 'statusAt', 'navAt', 'lastHeartbeat', 'lastPlayingAt', 'wakes', 'wokeAt', 'loadedFor', 'loadedKey', 'soundBlocked', 'raid'];

/** Tab 1 ran out of channels while tab 2 is still playing the only live one: tab 2 becomes tab 1. */
async function promoteSecondTab(settings, state) {
  const p = state.pin;
  if (!p.current || !(await getTab(p.tabId))) return;
  if (!candidates(settings, state).some((x) => x.name === p.current)) return;
  const tab = await getTab(state.tabId);
  if (tab && inRaidDwell(state, channelFromUrl(tab.url || tab.pendingUrl || ''))) return;
  if (pickTarget(settings, state, state)) return;

  const idleId = state.tabId;
  await showInstead(idleId, p.tabId);
  for (const k of SLOT_FIELDS) state[k] = p[k];
  Object.assign(p, { tabId: null, current: null, raid: null, soundBlocked: false });
  await saveState(state); // before closing: a closed tab 1 means "stop"
  if (tab) {
    try {
      await chrome.tabs.remove(idleId);
    } catch {
      /* already gone */
    }
  }
  await addLog('info', state.current, `Only ${state.current} is live — closed the idle tab, tab 2 is now tab 1`);
}

async function startScan(state) {
  if (state.scanTabId && (await getTab(state.scanTabId))) return false;
  // Chrome blocks sound on a site after 20 or so visits where mostly nothing plays, and a scan is such
  // a visit. Opened from the farming tab, it counts as part of that tab's visit instead.
  let tab = null;
  const farm = (await getTab(state.tabId)) || (await getTab(state.pin.tabId));
  if (farm) {
    try {
      tab = await chrome.tabs.create({ url: FOLLOWING_URL, active: false, openerTabId: farm.id, windowId: farm.windowId });
    } catch {
      /* not supported here */
    }
  }
  if (!tab) tab = await chrome.tabs.create({ url: FOLLOWING_URL, active: false });
  state.scanTabId = tab.id;
  state.scanStartedAt = Date.now();
  return true;
}

/* -------------------------------------------------------------- the brain */

async function evaluate(reason, { forceLive = false } = {}) {
  const { settings, state } = await load();
  if (!state.running) {
    if (!settings.options.secondTab) await closeSecondTab(state, 'Second tab turned off — closed it');
    await saveState(state);
    return;
  }
  await refreshLive(settings, state, forceLive);
  if (settings.options.secondTab) await promoteSecondTab(settings, state);
  await evaluateSlot(settings, state, state, reason);
  if (settings.options.secondTab) await evaluateSlot(settings, state, state.pin, reason);
  else await closeSecondTab(state, 'Second tab turned off — closed it');
  await saveState(state);
}

async function evaluateSlot(settings, state, rec, reason) {
  const label = slotLabel(state, rec);
  // Tab 2 is only opened once there is something for it to watch.
  let tab = rec === state ? await ensureTab(settings, state, rec) : await getTab(rec.tabId);
  const onChannel = tab ? channelFromUrl(tab.url || tab.pendingUrl || '') : null;
  // A raid landed before its first heartbeat: don't pull the tab back.
  if (onChannel && rec.current && onChannel !== rec.current && /[?&]referrer=raid\b/.test(tab.url || '')) {
    await joinRaid(settings, state, rec, onChannel, Date.now());
  }
  if (inRaidDwell(rec, onChannel)) return;
  const target = pickTarget(settings, state, rec);

  if (!target && rec !== state) return parkSecondTab(state);

  if (!target) {
    if (rec.status !== 'offline') {
      await addLog('offline', null, 'No scheduled channels are live — waiting');
    }
    rec.current = null;
    const enabled = settings.channels.filter((c) => c.enabled).length;
    setStatus(
      rec,
      'offline',
      !settings.channels.length
        ? 'Your channel list is empty. Add channels in the Channels tab, or press Scan following and add your live follows.'
        : !enabled
          ? 'All your channels are switched off in the Channels tab.'
          : state.apiError
            ? `Live check failed (${state.apiError}). Retrying every minute.`
            : 'None of your channels are live (or scheduled for this hour). Re-checking every minute.'
    );
    if (onChannel) await navigate(rec, tab.id, FOLLOWING_URL);
    return;
  }
  if (!tab) tab = await ensureTab(settings, state, rec);

  if (onChannel === target.name) {
    // The channel restarted (new stream) while this tab was on it: Twitch doesn't switch an open page
    // to the new stream by itself, so reload it.
    const key = streamKey(state, target.name);
    if (rec.loadedFor === target.name && realStreamId(rec.loadedKey) && realStreamId(key) && rec.loadedKey !== key) {
      rec.loadedKey = key;
      rec.current = target.name;
      await chrome.tabs.reload(tab.id);
      rec.navAt = Date.now();
      rec.lastPlayingAt = 0;
      rec.wakes = 0;
      setStatus(rec, 'searching', `Loading ${target.name}'s new stream…`);
      await addLog('recover', target.name, `${label}: ${target.name} restarted the stream — reloaded the tab to play the new one`);
      return;
    }
    rec.loadedFor = target.name;
    rec.loadedKey = key;
    if (rec.current !== target.name) {
      rec.current = target.name;
      await addLog('switch', target.name, `${label}: watching ${target.name} (${reason})`);
    }
    if (rec.status === 'offline' || rec.status === 'idle' || rec.status === 'stopped') {
      setStatus(rec, 'searching', `Waiting for ${target.name}'s player…`);
    }
    return;
  }

  const prev = rec.current;
  rec.current = target.name; // claim it now so the other tab doesn't pick it during the delay
  setStatus(rec, 'searching', `Switching to ${target.name}…`);
  await saveState(state);
  await humanDelay();
  await navigate(rec, tab.id, TWITCH + target.name);
  rec.loadedFor = target.name;
  rec.loadedKey = streamKey(state, target.name);
  const why = target.quick && !isCredited(state, target.name)
    ? '⚡ priority, went live'
    : settings.options.pinChannels.includes(target.name)
    ? 'pinned'
    : isRush(settings, state, target.name)
      ? `live ${fmtDur(liveFor(state, target.name))}, catching it before it ends`
      : target.tier === 0
      ? `${target.profile} schedule`
      : 'Always Active';
  await addLog(
    'switch',
    target.name,
    `${label}: ${prev && prev !== target.name ? `${prev} → ` : ''}${target.name} (${why}; ${reason})`
  );
}

/* ------------------------------------------------------------ handlers */

async function onSlotHeartbeat(msg, settings, state, rec) {
  const label = slotLabel(state, rec);
  const now = Date.now();
  rec.lastHeartbeat = now;
  if (msg.playing) rec.lastPlayingAt = now;
  // The browser refuses sound here: the stream is muted, and paused while the tab is hidden.
  if (msg.page === 'channel') rec.soundBlocked = !!msg.soundBlocked;

  const ch = msg.channel || null;
  const graceOver = now - rec.navAt > NAV_GRACE_MS;

  // A raid carried the tab to another channel: go along with it.
  if (msg.page === 'channel' && msg.raid && rec.current && ch && ch !== rec.current) {
    await joinRaid(settings, state, rec, ch, now);
    await saveState(state);
    return;
  }

  // Manual navigation moved the tab off its channel.
  if (msg.page === 'channel' && rec.current && ch !== rec.current && graceOver) {
    await addLog('info', ch, `${label} moved to ${ch} — returning to schedule`);
    setStatus(rec, 'searching', 'Left target channel, re-evaluating…');
    await saveState(state);
    later(() => evaluate('redirect', { forceLive: true }), 500);
    return;
  }

  if (msg.page === 'channel' && rec.current && ch === rec.current) {
    const c = creditFor(state, ch);
    if (msg.playing) {
      c.watchedMs += c.lastBeat ? Math.min(now - c.lastBeat, MAX_BEAT_GAP_MS) : 0;
      c.lastBeat = now;
    } else {
      c.lastBeat = 0;
    }
    const needMs = settings.options.watchMinutes * 60000;
    const mins = Math.floor(c.watchedMs / 60000);

    if (!c.done && readyToLeave(settings, c)) {
      c.done = true;
      c.doneReason = 'watch';
      await recordDone(ch, c, rec === state ? 'farm tab' : 'tab 2');
      await addLog(
        'streak',
        ch,
        c.claims
          ? `${label}: watched ${settings.options.watchMinutes} min on ${ch} — streak credit secured`
          : `${label}: watched ${mins} min on ${ch}, no bonus chest showed up — moving on`
      );
      setStatus(rec, 'streak', `Done on ${ch} — rotating`);
      await saveState(state);
      later(() => evaluate('watch time reached'), rand(1500, 4000));
      return;
    }

    if (!c.done && c.watchedMs >= needMs) {
      if (!c.waitLogged) {
        c.waitLogged = true;
        await addLog('streak', ch, `${label}: watched ${settings.options.watchMinutes} min on ${ch} — waiting for the bonus chest`);
      }
      setStatus(rec, 'watching', `Watch time done on ${ch} · waiting for the bonus chest (max ${settings.options.chestMaxMinutes} min, now ${mins})`);
      await saveState(state);
      return;
    }

    if (c.done) {
      setStatus(rec, 'watching', `Watching ${ch} · already done, collecting points`);
    } else if (msg.playing) {
      setStatus(rec, 'watching', `Watching ${ch} for bonus · ${mins}/${settings.options.watchMinutes} min`);
    } else if (msg.offline) {
      if (state.live[ch]) state.live[ch].live = false;
      setStatus(rec, 'offline', `${ch} appears offline — rotating`);
      await saveState(state);
      later(() => evaluate('channel offline', { forceLive: true }), rand(1500, 4000));
      return;
    } else if (msg.soundBlocked) {
      setStatus(rec, 'blocked', `${ch} is paused: your browser doesn't let this tab play in the background`);
    } else {
      setStatus(rec, 'searching', `Waiting for ${ch}'s player to start…`);
    }
    if (needsWake(settings, rec, msg, now)) {
      rec.wokeAt = now;
      rec.wakes = (rec.wakes || 0) + 1;
      const tabId = rec.tabId;
      later(() => wakeTab(tabId, label, ch), 200);
    }
  }
  await saveState(state);
}

/* ------------------------------------------------------------------ raids */
// The tab follows the raid (raid points), then: a raided channel in your list becomes the current
// channel under the normal rules; any other channel is left after RAID_DWELL_MS.

const inList = (settings, name) => settings.channels.some((c) => c.name === name && c.enabled);

async function joinRaid(settings, state, rec, to, now) {
  const from = rec.current;
  if (from && state.live[from]) state.live[from].live = false; // the raider ended (or is ending) the stream
  const listed = inList(settings, to);
  rec.raid = { from: from || null, to, at: now, listed };
  rec.loadedFor = to;
  rec.loadedKey = streamKey(state, to);
  rec.current = to;
  rec.navAt = now;
  rec.lastPlayingAt = 0;
  rec.wakes = 0;
  const label = slotLabel(state, rec);
  await addLog(
    'raid',
    to,
    `${label}: ${from || 'the channel'} raided ${to} — joined the raid${listed ? ` (${to} is in your list, staying)` : `, leaving in about a minute (${to} isn't in your list)`}`
  );
  setStatus(rec, 'watching', listed ? `Joined the raid on ${to}` : `Joined the raid on ${to} · moving on in about a minute`);
  later(() => evaluate('raid finished', { forceLive: true }), RAID_DWELL_MS + 1000);
}

/** True while the tab should stay where a raid took it. */
function inRaidDwell(rec, onChannel, now = Date.now()) {
  return !!(rec.raid && rec.raid.to === onChannel && now - rec.raid.at < RAID_DWELL_MS);
}

/* -------------------------------------------------------- streak report */
// One line per finished stream, kept 7 days, shown as "Today's streaks" in the popup.

const HISTORY_DAYS = 7;

async function recordDone(channel, c, where) {
  c.doneAt = Date.now();
  const d = await chrome.storage.local.get('history');
  const now = Date.now();
  const list = (Array.isArray(d.history) ? d.history : []).filter(
    (h) => now - h.t < HISTORY_DAYS * 86400000 && !(h.channel === channel && h.streamKey === c.streamKey)
  );
  list.unshift({
    t: now,
    channel,
    streamKey: c.streamKey,
    reason: c.doneReason,
    where,
    minutes: Math.round(c.watchedMs / 60000),
    chests: c.claims || 0,
    twitchStreak: c.twitchStreak || null
  });
  await chrome.storage.local.set({ history: list.slice(0, 500) });
}

async function bumpHistoryChest(channel) {
  const d = await chrome.storage.local.get(['history', 'state']);
  const key = d.state && d.state.live && d.state.live[channel] ? d.state.live[channel].streamId : null;
  if (!key || !Array.isArray(d.history)) return;
  const h = d.history.find((x) => x.channel === channel && x.streamKey === key);
  if (!h) return; // not done yet: the claim is counted when it is recorded
  h.extraChests = (h.extraChests || 0) + 1;
  await chrome.storage.local.set({ history: d.history });
}

/** Twitch itself confirmed the watch streak ("265-stream streak reached!"). */
async function onStreakToast(msg) {
  const { settings, state } = await load();
  if (!state.running) return;
  const ch = cleanName(msg.channel);
  const n = parseInt(msg.streak, 10);
  if (!validName(ch) || !(n > 0)) return;
  await addLog(
    'streak',
    ch,
    `Twitch: ${n}-stream streak on ${ch}${msg.earned ? ` (+${msg.earned} points)` : ''}${msg.shared ? ' · shared in chat' : ''}`
  );
  if (state.live[ch] && state.live[ch].live) {
    const c = creditFor(state, ch);
    c.twitchStreak = n;
    c.streakShared = !!msg.shared;
    const d = await chrome.storage.local.get('history');
    if (Array.isArray(d.history)) {
      const h = d.history.find((x) => x.channel === ch && x.streamKey === c.streamKey);
      if (h) {
        h.twitchStreak = n;
        h.shared = !!msg.shared;
        await chrome.storage.local.set({ history: d.history });
      }
    }
    await saveState(state);
    if (state.running && !c.done) later(() => evaluate('streak confirmed by Twitch'), 1000);
  }
}

async function unrecordDone(channel, c) {
  const d = await chrome.storage.local.get('history');
  if (!Array.isArray(d.history)) return;
  await chrome.storage.local.set({ history: d.history.filter((h) => !(h.channel === channel && h.streamKey === c.streamKey)) });
}

/** Watch time reached and, if "wait for the bonus chest" is on, a chest claimed (or the time limit hit). */
function readyToLeave(settings, c) {
  const o = settings.options;
  if (c.watchedMs < o.watchMinutes * 60000 && !c.twitchStreak) return false;
  if (!o.waitForChest || c.claims > 0) return true;
  return c.watchedMs >= o.chestMaxMinutes * 60000;
}

/** You watching one of your channels yourself, in a normal tab of this browser, counts too. */
async function onOwnWatching(msg, settings, state) {
  if (!state.running) return;
  const ch = cleanName(msg.channel);
  if (msg.page !== 'channel' || !settings.channels.some((c) => c.name === ch)) return;
  if (!(state.live[ch] && state.live[ch].live)) return;
  const c = creditFor(state, ch);
  if (c.done) return;
  const now = Date.now();
  if (msg.playing) {
    if (c.ownBeat) c.watchedMs += Math.min(now - c.ownBeat, MAX_BEAT_GAP_MS);
    c.ownBeat = now;
  } else {
    c.ownBeat = 0;
  }
  if (readyToLeave(settings, c)) {
    c.done = true;
    c.doneReason = 'you';
    await recordDone(ch, c, 'your tab');
    await addLog('streak', ch, `You watched ${ch} for ${settings.options.watchMinutes} min yourself — marked done`);
    if (state.running) later(() => evaluate('you watched a channel'), 1000);
  }
  await saveState(state);
}

/** Popup: "I already watched this stream" (or undo). Applies to the current live stream only. */
async function markDone(name, done) {
  const { state } = await load();
  const ch = cleanName(name);
  if (!(state.live[ch] && state.live[ch].live)) return { error: `${ch} is not live` };
  const c = creditFor(state, ch);
  c.done = !!done;
  c.doneReason = done ? 'manual' : null;
  if (done) await recordDone(ch, c, 'marked');
  else {
    c.watchedMs = 0;
    await unrecordDone(ch, c);
  }
  await addLog(done ? 'streak' : 'info', ch, done ? `Marked ${ch} as done for this stream` : `Marked ${ch} as not done`);
  await saveState(state);
  if (state.running) later(() => evaluate(done ? 'marked done' : 'marked not done'), 300);
  return { ok: true };
}

/* Backup for the stream ids: Twitch's own flame in the sidebar means "this live channel still needs you
   for its streak". A channel we called done that still has one goes back in the queue. */
const FLAME_GRACE_MS = 10 * 60 * 1000;      // Twitch may take a moment to remove it after we finish
const FLAME_RETRY_MS = 3 * 3600 * 1000;     // same stream, still a flame after another go: don't loop on it

async function noteFlames(names, tabId) {
  const { settings, state } = await load();
  if (!state.running || tabId == null || !slots(settings, state).some((r) => r.tabId === tabId)) return;
  const now = Date.now();
  const flames = [...new Set(names.map(cleanName))].filter((n) => inList(settings, n)).sort();
  const back = [];
  for (const n of flames) {
    const c = state.credit[n];
    if (!isCredited(state, n) || !(state.live[n] && state.live[n].live)) continue;
    if (c.doneReason === 'manual') continue; // you said it's done
    if (now - (c.doneAt || 0) < (c.flameAt ? FLAME_RETRY_MS : FLAME_GRACE_MS)) continue;
    Object.assign(c, { done: false, doneReason: null, watchedMs: 0, claims: 0, lastBeat: 0, ownBeat: 0, twitchStreak: null, waitLogged: false, flameAt: now });
    back.push(n);
  }
  if (!back.length && flames.join() === (state.flames || []).join()) return;
  state.flames = flames;
  await saveState(state);
  for (const n of back) await addLog('info', n, `🔥 Twitch still shows a flame for ${n} — back in the queue`);
  if (back.length) later(() => evaluate('streak flame'), 500);
}

async function onHeartbeat(msg, tabId) {
  const { settings, state } = await load();
  if (tabId == null) return;
  const rec = state.running ? slots(settings, state).find((r) => r.tabId === tabId) : null;
  if (!rec) return onOwnWatching(msg, settings, state);
  return onSlotHeartbeat(msg, settings, state, rec);
}

async function onClaim(msg, tabId) {
  const { settings, state } = await load();
  const channel = cleanName(msg.channel) || 'unknown';
  await addLog('claim', channel, `Bonus chest claimed on ${channel}${msg.balance ? ` · balance ${msg.balance}` : ''}`);
  await bumpHistoryChest(channel);
  const rec = state.running && tabId != null ? slots(settings, state).find((r) => r.tabId === tabId) : null;
  if (!rec && settings.channels.some((x) => x.name === channel) && state.live[channel] && state.live[channel].live) {
    // A chest claimed in your own tab: counts toward "wait for the bonus chest" for that stream.
    const oc = creditFor(state, channel);
    oc.claims += 1;
    if (!oc.done && readyToLeave(settings, oc)) {
      oc.done = true;
      oc.doneReason = 'you';
      await recordDone(channel, oc, 'your tab');
      if (state.running) later(() => evaluate('you got the chest'), 1000);
    }
    await saveState(state);
    return;
  }
  if (!rec || channel !== rec.current) return;
  const c = creditFor(state, channel);
  c.claims += 1;
  if (settings.options.rotateOnClaim && !c.done) {
    c.done = true;
    c.doneReason = 'claim';
    await recordDone(channel, c, rec === state ? 'farm tab' : 'tab 2');
    setStatus(rec, 'claimed', `Bonus claimed on ${channel} — rotating`);
    await saveState(state);
    later(() => evaluate('bonus claimed'), rand(1500, 4000));
    return;
  }
  setStatus(rec, 'claimed', `Bonus claimed on ${channel}`);
  await saveState(state);
}

async function onFollowingLive(msg, tabId) {
  const { settings, state } = await load();
  const names = [...new Set((msg.names || []).map(cleanName).filter(validName))];
  const now = Date.now();
  state.lastScan = { at: now, names, loggedIn: msg.loggedIn !== false };

  // The API is the source of truth; scan results drive decisions only when the API is failing.
  if (state.apiError) {
    for (const c of settings.channels) {
      state.live[c.name] = {
        live: names.includes(c.name),
        streamId: (state.live[c.name] && state.live[c.name].streamId) || null,
        checkedAt: now,
        source: 'scan'
      };
    }
  }

  const wasScanTab = tabId != null && tabId === state.scanTabId;
  if (wasScanTab) {
    state.scanTabId = null;
    try {
      await chrome.tabs.remove(tabId);
    } catch {
      /* already closed */
    }
  }
  const targetsLive = settings.channels.map((c) => c.name).filter((n) => names.includes(n));
  if (wasScanTab || tabId === state.tabId) {
    await addLog(
      'scan',
      null,
      msg.loggedIn === false
        ? 'Following scan: not logged in to Twitch'
        : `Following scan: ${names.length} live · your targets live: ${targetsLive.join(', ') || 'none'}`
    );
  }
  await saveState(state);
  if (msg.loggedIn !== false && names.length) await rememberFollowed(names);
  if (state.running && state.apiError) later(() => evaluate('following scan'));
}

/* ---------------------------------------- who you are / who you follow */
// Only kept locally, to label suggested channels "You" / "Following" in the popup.

let knownMe = null;

async function rememberMe(login) {
  const me = cleanName(login);
  if (!validName(me) || me === knownMe) return;
  knownMe = me;
  const d = await chrome.storage.local.get('me');
  if (d.me !== me) await chrome.storage.local.set({ me });
}

/** Every followed channel ever seen live in a Following scan (the scan only shows live ones). */
async function rememberFollowed(names) {
  const d = await chrome.storage.local.get('followed');
  const set = new Set(Array.isArray(d.followed) ? d.followed : []);
  const before = set.size;
  names.forEach((n) => set.add(n));
  if (set.size !== before) await chrome.storage.local.set({ followed: [...set].slice(-1000) });
}

async function tick() {
  const { settings, state } = await load();
  const now = Date.now();

  if (state.scanTabId && now - state.scanStartedAt > SCAN_TIMEOUT_MS) {
    try {
      await chrome.tabs.remove(state.scanTabId);
    } catch {
      /* gone */
    }
    state.scanTabId = null;
    await addLog('error', null, 'Following scan timed out');
  }

  for (const [n, until] of Object.entries(state.skipped || {})) {
    if (until <= now) delete state.skipped[n];
  }

  if (!state.running) {
    await saveState(state);
    return;
  }

  for (const rec of slots(settings, state)) await checkTabHealth(rec, rec.current, state, slotLabel(state, rec));

  const scanEvery = settings.options.autoScanMinutes;
  if (scanEvery > 0 && (!state.lastScan || now - state.lastScan.at > scanEvery * 60000)) {
    await startScan(state);
  }

  await saveState(state);
  await evaluate('scheduled check');
}

async function start() {
  const { settings, state } = await load();
  state.running = true;
  state.lastHeartbeat = 0;
  state.current = null;
  Object.assign(state.pin, { current: null, lastHeartbeat: 0, navAt: Date.now() });
  setStatus(state, 'searching', 'Starting…');
  let tab = await getTab(state.tabId);
  if (!tab) {
    tab = await chrome.tabs.create({ url: FOLLOWING_URL, active: false, pinned: !!settings.options.pinTab });
    state.tabId = tab.id;
  }
  state.navAt = Date.now();
  await saveState(state);
  await addLog('info', null, 'Farming started');
  await evaluate('start', { forceLive: true });
}

async function stop(reason) {
  const { state } = await load();
  state.running = false;
  // A farming tab left playing would go on collecting points. Close it, unless it's the one on screen:
  // you may be watching it, and it's an ordinary tab from now on.
  const close = [];
  for (const rec of [state, state.pin]) {
    const tab = await getTab(rec.tabId);
    if (tab && tab.active) continue;
    if (tab) close.push(tab.id);
    rec.tabId = null;
  }
  if (state.scanTabId != null) close.push(state.scanTabId);
  state.scanTabId = null;
  state.current = null;
  state.pin.current = null;
  setStatus(state, 'stopped', reason || 'Stopped');
  setStatus(state.pin, 'stopped', '');
  await saveState(state); // before closing, so a closed tab isn't taken for one you closed
  for (const id of close) {
    try {
      await chrome.tabs.remove(id);
    } catch {
      /* already gone */
    }
  }
  await addLog('info', null, reason || 'Farming stopped');
}

async function skip(which) {
  const { state } = await load();
  const rec = which === 2 ? state.pin : state;
  if (rec.current) {
    state.skipped = state.skipped || {};
    state.skipped[rec.current] = Date.now() + SKIP_DURATION_MS;
    if (state.forced && state.forced.name === rec.current) state.forced = null;
    await addLog('info', rec.current, `Skipped ${rec.current} for 30 min`);
  }
  await saveState(state);
  await evaluate('skip');
}

/** Popup "▶ Watch now": go to this channel next and stay until it's done (or 30 min if it already was). */
async function watchNow(name) {
  const { settings, state } = await load();
  const ch = cleanName(name);
  if (!settings.channels.some((c) => c.name === ch)) return { error: `${ch} is not in your list` };
  if (!(state.live[ch] && state.live[ch].live)) return { error: `${ch} is not live` };
  if (settings.options.secondTab && ch === state.pin.current) return { error: `${ch} is already playing in tab 2` };
  const done = isCredited(state, ch);
  state.forced = { name: ch, untilDone: !done, until: Date.now() + FORCE_DONE_MS };
  if (state.skipped) delete state.skipped[ch];
  await addLog('info', ch, `Watch now: ${ch}${done ? ' (already done, staying 30 min for points)' : ''}`);
  await saveState(state);
  if (state.running) await evaluate('watch now');
  return { ok: true, running: state.running };
}

async function getStatus() {
  const { settings, state, log } = await load();
  const now = new Date();
  const queueList = priorityList(settings, now).map((x) => {
    const c = state.credit[x.name];
    const sameStream = c && c.streamKey === streamKey(state, x.name);
    return {
      ...x,
      live: !!(state.live[x.name] && state.live[x.name].live),
      liveMs: liveFor(state, x.name),
      rush: isRush(settings, state, x.name),
      flame: (state.flames || []).includes(x.name),
      credited: isCredited(state, x.name),
      skipped: (state.skipped || {})[x.name] > Date.now(),
      watchedMs: sameStream ? c.watchedMs : 0,
      claims: sameStream ? c.claims : 0,
      doneReason: sameStream && c.done ? c.doneReason : null
    };
  });
  let tab2 = null;
  if (settings.options.secondTab) {
    const n = state.pin.current;
    const c = n && state.credit[n];
    const sameStream = c && c.streamKey === streamKey(state, n);
    tab2 = {
      open: state.pin.tabId != null,
      current: n || null,
      live: !!(n && state.live[n] && state.live[n].live),
      liveMs: n ? liveFor(state, n) : 0,
      status: state.running ? state.pin.status : 'stopped',
      statusText: state.running ? state.pin.statusText : 'Starts with Start',
      watchedMs: sameStream ? c.watchedMs : 0,
      claims: sameStream ? c.claims : 0,
      credited: n ? isCredited(state, n) : false
    };
  }
  const pinOrder = (n) => {
    const i = settings.options.pinChannels.indexOf(n);
    return i < 0 ? MAX_PINS : i;
  };
  queueList.sort((a, b) => (b.quick ? 1 : 0) - (a.quick ? 1 : 0) || pinOrder(a.name) - pinOrder(b.name));
  for (const q of queueList) {
    q.tab = q.name === state.current ? 1 : settings.options.secondTab && q.name === state.pin.current ? 2 : 0;
    q.pin = settings.options.pinChannels.indexOf(q.name) + 1;
  }
  const who = await chrome.storage.local.get(['me', 'followed', 'history']);
  return {
    settings,
    state,
    tab2,
    soundBlocked: state.running
      ? [state.soundBlocked && 1, settings.options.secondTab && state.pin.soundBlocked && 2].filter(Boolean)
      : [],
    me: who.me || null,
    followed: Array.isArray(who.followed) ? who.followed : [],
    history: Array.isArray(who.history) ? who.history.slice(0, 100) : [],
    log: log.slice(0, 60),
    queue: queueList,
    activeProfiles: settings.profiles.filter((p) => profileActive(p, now.getHours())).map((p) => p.id)
  };
}

/* ------------------------------------------------------ suggested channels */
// Shown as an opt-out card in the popup. Nothing here is ever watched automatically:
// a suggested channel is only farmed if the user presses "Add" and it joins their own list.

const PROMOS_URL = 'https://e-arena.gr/streak-keeper/promos.json';
const PROMOS_TTL_MS = 6 * 60 * 60 * 1000;      // re-download the list every 6 hours
const PROMOS_RETRY_MS = 30 * 60 * 1000;        // after a failed download
const PROMOS_LIVE_TTL_MS = 2 * 60 * 1000;
const MAX_PROMOS = 6;
const BUILTIN_PROMOS = {
  promoteUrl: 'https://e-arena.gr',
  channels: [
    { name: 'ogcomfuzio', label: 'Developer', text: 'Made this extension. Follow if you like it!' },
    { name: 'nalaplayss', label: 'Featured', text: "Let's help her reach 1,000 followers!" }
  ]
};

let promoLiveCache = { at: 0, names: '', live: {} };

const promoDay = (s, endOfDay) => {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return null;
  const [y, m, d] = s.split('-').map(Number);
  return endOfDay ? new Date(y, m - 1, d, 23, 59, 59, 999).getTime() : new Date(y, m - 1, d).getTime();
};

/** Validates a downloaded (untrusted) promo list. Text is only ever shown with textContent. */
function sanitizePromos(raw) {
  const out = { promoteUrl: BUILTIN_PROMOS.promoteUrl, channels: [] };
  if (!raw || typeof raw !== 'object') return out;
  // Only links to e-arena.gr itself, so a tampered list can't send users to another site.
  if (typeof raw.promoteUrl === 'string' && /^https:\/\/(www\.)?e-arena\.gr(\/[^\s"<>]{0,200})?$/.test(raw.promoteUrl)) out.promoteUrl = raw.promoteUrl;
  const seen = new Set();
  for (const p of Array.isArray(raw.channels) ? raw.channels : []) {
    if (!p || typeof p !== 'object') continue;
    const name = cleanName(p.name);
    if (!validName(name) || seen.has(name)) continue;
    seen.add(name);
    const sponsored = p.sponsored === true;
    out.channels.push({
      name,
      sponsored,
      label: sponsored ? 'Sponsored' : String(p.label || 'Featured').slice(0, 16),
      text: String(p.text || '').replace(/\s+/g, ' ').trim().slice(0, 140),
      from: promoDay(p.from, false),
      until: promoDay(p.until, true)
    });
    if (out.channels.length >= 20) break;
  }
  return out;
}

const BUILTIN_CLEAN = sanitizePromos(BUILTIN_PROMOS);

async function refreshPromos(force) {
  const { settings } = await load();
  if (!settings.options.showSuggestions) return;
  const { promos } = await chrome.storage.local.get('promos');
  const now = Date.now();
  if (!force && promos && promos.checkedAt && now - promos.checkedAt < (promos.ok ? PROMOS_TTL_MS : PROMOS_RETRY_MS)) return;
  const next = { checkedAt: now, ok: false, data: promos && promos.data ? promos.data : null };
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 10000);
    const res = await fetch(PROMOS_URL, { cache: 'no-cache', credentials: 'omit', signal: ctrl.signal });
    clearTimeout(timer);
    if (!res.ok) throw new Error('HTTP ' + res.status);
    next.data = sanitizePromos(await res.json());
    next.ok = true;
  } catch {
    /* keep the last good list, or fall back to the built-in one */
  }
  await chrome.storage.local.set({ promos: next });
}

async function getPromos() {
  const { settings } = await load();
  if (!settings.options.showSuggestions) return { show: false, channels: [] };
  const { promos } = await chrome.storage.local.get('promos');
  const data = promos && promos.data && promos.data.channels.length ? promos.data : BUILTIN_CLEAN;
  const now = Date.now();
  const channels = data.channels
    .filter((p) => (p.from == null || p.from <= now) && (p.until == null || now <= p.until))
    .slice(0, MAX_PROMOS);
  const names = channels.map((p) => p.name);
  const key = names.join(',');
  if (names.length && (key !== promoLiveCache.names || now - promoLiveCache.at > PROMOS_LIVE_TTL_MS)) {
    try {
      promoLiveCache = { at: now, names: key, live: await fetchLive(names) };
    } catch {
      promoLiveCache = { at: now, names: key, live: {} };
    }
  }
  return {
    show: true,
    promoteUrl: data.promoteUrl,
    channels: channels.map((p) => ({
      name: p.name,
      label: p.label,
      sponsored: p.sponsored,
      text: p.text,
      live: !!(promoLiveCache.live[p.name] && promoLiveCache.live[p.name].live)
    }))
  };
}

/* ------------------------------------------------------------- wiring */

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  const tabId = sender.tab ? sender.tab.id : null;

  const handle = async () => {
    switch (msg && msg.type) {
      case 'hello':
      case 'heartbeat': {
        const on = (await load()).state.running; // stopped = off: nothing is counted or noted
        if (on && msg.me) await rememberMe(msg.me);
        if (on && msg.type === 'heartbeat') {
          await serial(() => onHeartbeat(msg, tabId));
          if (Array.isArray(msg.flames)) await serial(() => noteFlames(msg.flames, tabId));
        }
        const { settings, state } = await load();
        return {
          on: !!state.running,
          farm: state.running && tabId != null && (tabId === state.tabId || (settings.options.secondTab && tabId === state.pin.tabId)),
          slot: tabId != null && tabId === state.tabId ? 1 : 2,
          scan: tabId != null && tabId === state.scanTabId,
          options: settings.options
        };
      }
      case 'claimed':
        await serial(() => onClaim(msg, tabId));
        return { ok: true };
      case 'followingLive':
        await serial(() => onFollowingLive(msg, tabId));
        return { ok: true };
      case 'getStatus':
        return getStatus();
      case 'showTab': {
        const { state } = await load();
        const id = msg.which === 'pin' ? state.pin.tabId : state.tabId;
        const tab = await getTab(id);
        if (!tab) return { error: 'The extension tab is not open. Press Start to open it.' };
        await chrome.tabs.update(tab.id, { active: true });
        try {
          await chrome.windows.update(tab.windowId, { focused: true });
        } catch {
          /* no windows API in this browser build */
        }
        return { ok: true };
      }
      case 'streakToast':
        await serial(() => onStreakToast(msg));
        return { ok: true };
      case 'watchNow':
        return serial(() => watchNow(msg.name));
      case 'markDone':
        return serial(() => markDone(msg.name, msg.done !== false));
      case 'getPromos':
        await refreshPromos(false);
        return getPromos();
      case 'saveSettings': {
        const settings = sanitizeSettings(msg.settings);
        await chrome.storage.local.set({ settings });
        later(() => evaluate('settings changed', { forceLive: true }), 300);
        return { ok: true, settings };
      }
      case 'start':
        await serial(start);
        return { ok: true };
      case 'stop':
        await serial(() => stop('Farming stopped'));
        return { ok: true };
      case 'skip':
        await serial(() => skip(msg.which));
        return { ok: true };
      case 'refresh':
        await serial(async () => {
          const { settings, state } = await load();
          if (state.running) {
            await evaluate('manual refresh', { forceLive: true });
          } else {
            await refreshLive(settings, state, true);
            await saveState(state);
          }
        });
        return { ok: true };
      case 'scan':
        await serial(async () => {
          const { state } = await load();
          await startScan(state);
          await saveState(state);
        });
        return { ok: true };
      case 'clearLog':
        await chrome.storage.local.set({ log: [] });
        return { ok: true };
      default:
        return { error: 'unknown message' };
    }
  };

  handle().then(sendResponse, (e) => sendResponse({ error: String((e && e.message) || e) }));
  return true;
});

chrome.tabs.onRemoved.addListener((tabId) => {
  serial(async () => {
    const { state } = await load();
    if (tabId === state.scanTabId) {
      state.scanTabId = null;
      await saveState(state);
    }
    if (tabId === state.pin.tabId) {
      state.pin.tabId = null;
      state.pin.current = null;
      await saveState(state);
      const { settings } = await load();
      if (settings.options.secondTab && state.running) {
        await addLog('info', null, 'Second farming tab was closed — switched to one tab');
        settings.options.secondTab = false;
        await chrome.storage.local.set({ settings });
      }
    }
    if (tabId === state.tabId) {
      state.tabId = null;
      await saveState(state);
      if (state.running) await stop('Farming tab was closed — stopped');
    }
  });
});

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === 'tick') {
    serial(tick);
    load().then(({ state }) => state.running && refreshPromos(false)).catch(() => {});
  }
});

async function ensureAlarm() {
  const a = await chrome.alarms.get('tick');
  if (!a) chrome.alarms.create('tick', { delayInMinutes: 0.5, periodInMinutes: 1 });
}

chrome.runtime.onInstalled.addListener(async () => {
  const d = await chrome.storage.local.get(['settings']);
  await chrome.storage.local.set({ settings: sanitizeSettings(d.settings) });
  await ensureAlarm();
});

chrome.runtime.onStartup.addListener(() => {
  serial(async () => {
    const { state } = await load();
    // Tab ids do not survive a browser restart; a fresh farming tab will be opened if running.
    state.tabId = null;
    state.scanTabId = null;
    state.current = null;
    state.lastHeartbeat = 0;
    Object.assign(state.pin, { tabId: null, current: null, lastHeartbeat: 0 });
    await saveState(state);
    await ensureAlarm();
    if (state.running) await evaluate('browser started', { forceLive: true });
  });
});

ensureAlarm();
