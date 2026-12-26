/*! Streak Keeper for Twitch | (c) 2026 e-arena.gr | All rights reserved. See LICENSE.txt. */
'use strict';

const $ = (s) => document.querySelector(s);

const STATUS_LABELS = {
  idle: 'Idle',
  stopped: 'Stopped',
  searching: 'Searching',
  watching: 'Watching for Bonus',
  claimed: 'Bonus Claimed',
  streak: 'Streak Claimed',
  offline: 'Channel Offline',
  blocked: 'Paused by browser',
  parked: 'Not needed now',
  error: 'Error'
};

let S = null;          // editable copy of settings
let lastStatus = null; // last getStatus response
let lastSettingsJson = '';

/* ------------------------------------------------------------ helpers */

function send(msg) {
  return new Promise((resolve) => {
    chrome.runtime.sendMessage(msg, (resp) => {
      void chrome.runtime.lastError;
      resolve(resp || {});
    });
  });
}

function el(tag, props = {}, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v == null || v === false) continue;
    if (k === 'class') e.className = v;
    else if (k === 'text') e.textContent = v;
    else if (k === 'value' || k === 'checked' || k === 'disabled') e[k] = v;
    else if (k.startsWith('on') && typeof v === 'function') e.addEventListener(k.slice(2), v);
    else e.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat()) {
    if (kid == null || kid === false) continue;
    e.append(kid instanceof Node ? kid : document.createTextNode(String(kid)));
  }
  return e;
}

const pad = (n) => String(n).padStart(2, '0');
const hourLabel = (h) => `${pad(h)}:00`;
const fmtTime = (t) => {
  const d = new Date(t);
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
};
const ago = (t) => {
  const s = Math.round((Date.now() - t) / 1000);
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  return `${Math.round(s / 3600)} h ago`;
};

function cleanName(s) {
  return String(s || '')
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\/(www\.)?twitch\.tv\//, '')
    .replace(/^@/, '')
    .split(/[/?#]/)[0]
    .trim();
}

function hourSelect(value, onchange) {
  const sel = el('select', { class: 'hour', onchange });
  for (let h = 0; h < 24; h++) sel.append(el('option', { value: String(h), text: hourLabel(h) }));
  sel.value = String(value);
  return sel;
}

function profileSelect(value, onchange) {
  const sel = el('select', { onchange });
  for (const p of S.profiles) sel.append(el('option', { value: p.id, text: p.name }));
  sel.value = value;
  return sel;
}

async function save() {
  const resp = await send({ type: 'saveSettings', settings: S });
  if (resp.settings) S = structuredClone(resp.settings);
  renderEditors();
  refresh();
}

/* ---------------------------------------------------------- dashboard */

const SOUND_STEPS = /Firefox/.test(navigator.userAgent)
  ? 'To fix it: on twitch.tv, click the icon left of the address › Autoplay › Allow Audio and Video, then reload the tab.'
  : 'To fix it: on twitch.tv, click the icon left of the address › Site settings › Sound › Allow, then reload the tab.';
let soundTab = 1;

function renderSound(tabs) {
  $('#soundBox').hidden = !tabs.length;
  if (!tabs.length) return;
  soundTab = tabs[0];
  $('#soundTitle').textContent = `🔇 Browser blocks sound in ${tabs.length > 1 ? 'both tabs' : `tab ${tabs[0]}`}`;
  $('#soundShow').textContent = `Show tab ${soundTab}`;
  $('#soundSteps').textContent = SOUND_STEPS;
}

$('#soundShow').addEventListener('click', async () => {
  const r = await send({ type: 'showTab', which: soundTab === 2 ? 'pin' : 'main' });
  if (r && r.error) $('#statusText').textContent = r.error;
});

function renderDashboard(st) {
  const { state, queue, log } = st;

  const runBtn = $('#runBtn');
  runBtn.textContent = state.running ? 'Stop' : 'Start';
  runBtn.classList.toggle('on', !!state.running);

  $('#cur').textContent = state.current || '—';
  const status = state.running ? state.status : state.status === 'idle' ? 'idle' : 'stopped';
  const badge = $('#badge');
  badge.textContent = STATUS_LABELS[status] || status;
  badge.className = `badge s-${status}`;
  $('#statusText').textContent = state.statusText || '';
  renderSound(st.soundBlocked || []);

  const needMs = (st.settings.options.watchMinutes || 15) * 60000;
  const curItem = queue.find((q) => q.name === state.current);
  const pct = curItem ? (curItem.credited ? 100 : Math.min(100, (curItem.watchedMs / needMs) * 100)) : 0;
  $('#bar').style.width = `${state.running ? pct : 0}%`;

  $('#skipBtn').disabled = !state.running || !state.current;
  $('#showTabBtn').disabled = !state.running || state.tabId == null;
  $('#hourNow').textContent = `· now ${hourLabel(new Date().getHours())}`;

  $('#tab2Section').hidden = !st.settings.options.secondTab;
  renderTab2(st);
  renderReport(st);

  const q = $('#queue');
  q.replaceChildren();
  if (!queue.length) {
    q.append(
      el('li', {
        class: 'empty',
        text: st.settings.channels.length
          ? 'No channels scheduled for this hour.'
          : 'Your list is empty: add channels in the Channels tab, or press Scan following and add the ones below.'
      })
    );
  }
  for (const item of queue) {
    const tags = [];
    if (item.tab) tags.push(el('span', { class: 'tag tabtag', text: `tab ${item.tab}`, title: `Playing in farming tab ${item.tab}` }));
    if (item.flame && item.live) tags.push(el('span', { class: 'tag rush', text: '🔥', title: 'Twitch shows a flame: this channel still needs you for its streak' }));
    if (item.quick) tags.push(el('span', { class: 'tag rush', text: '⚡', title: '⚡ Priority: watched as soon as it goes live' }));
    if (item.pin) tags.push(el('span', { class: 'tag', text: `📌${item.pin}`, title: 'Pinned: goes first' }));
    tags.push(el('span', { class: 'tag', text: item.profile }));
    if (item.live && item.liveMs) tags.push(liveTag(item));
    if (item.credited) {
      const how = { you: 'done · you watched', manual: 'done · marked' }[item.doneReason] || 'done ✓';
      tags.push(el('span', { class: 'tag hot', text: how, title: 'Streak done for this stream' }));
    } else if (item.live) {
      tags.push(el('span', { class: 'tag good', text: 'to watch', title: 'Live, and not watched yet in this browser for this stream' }));
    }
    if (item.skipped) tags.push(el('span', { class: 'tag', text: 'skipped' }));
    if (item.claims) tags.push(el('span', { class: 'tag hot', text: `${item.claims}× chest` }));
    if (item.live && !item.tab) {
      tags.push(el('button', { class: 'icon', text: '▶', title: 'Watch now: go to this channel next and stay until it is done', onclick: () => watchNowClick(item.name) }));
    }
    if (item.live && !item.credited) {
      tags.push(el('button', { class: 'icon', text: '✓', title: 'I already watched this stream (e.g. in another browser): mark it done', onclick: () => markDone(item.name, true) }));
    } else if (item.live && item.doneReason === 'manual') {
      tags.push(el('button', { class: 'icon', text: 'undo', title: 'Mark as not done', onclick: () => markDone(item.name, false) }));
    }
    q.append(
      el(
        'li',
        { class: item.tab ? 'current' : '' },
        el('span', { class: `dot ${item.live ? 'live' : ''}`, title: item.live ? 'Live' : 'Offline' }),
        el('span', { class: 'name' }, el('a', { class: 'chlink', href: `https://www.twitch.tv/${item.name}`, target: '_blank', rel: 'noopener', title: `Open ${item.name} in a new tab (watching it yourself counts too)`, text: item.name })),
        tags,
        openBtn(item.name)
      )
    );
  }

  const scan = state.lastScan;
  if (scan) {
    const targets = new Set(st.settings.channels.map((c) => c.name));
    const hits = scan.names.filter((n) => targets.has(n));
    $('#scanResult').textContent = scan.loggedIn === false
      ? `Following scan ${ago(scan.at)}: not logged in to Twitch.`
      : `Following scan ${ago(scan.at)}: ${scan.names.length} followed live · targets live: ${hits.join(', ') || 'none'}`;
  } else {
    $('#scanResult').textContent = state.scanTabId ? 'Scanning Following page…' : '';
  }
  renderScanAdd(st);
  $('#apiError').textContent = state.apiError ? `Live API error: ${state.apiError} (using scan fallback)` : '';

  const logEl = $('#log');
  logEl.replaceChildren();
  if (!log.length) logEl.append(el('li', { class: 'empty', text: 'Nothing yet.' }));
  for (const entry of log) {
    logEl.append(
      el('li', {}, el('time', { text: fmtTime(entry.t) }), el('span', { class: `t-${entry.type}`, text: entry.text }))
    );
  }
}

function addChannels(names) {
  const always = S.profiles.find((p) => p.always) || S.profiles[0];
  let added = 0;
  for (const name of names) {
    if (S.channels.some((c) => c.name === name)) continue;
    S.channels.push({ name, enabled: true, profileId: always.id });
    added++;
  }
  if (added) save();
}

function renderScanAdd(st) {
  const box = $('#scanAdd');
  const scan = st.state.lastScan;
  const mine = new Set(st.settings.channels.map((c) => c.name));
  const names = scan && scan.loggedIn !== false ? scan.names.filter((n) => !mine.has(n) && n !== st.me) : [];
  const key = names.join(',');
  if (box.dataset.key === key) return; // unchanged: don't rebuild under the mouse
  box.dataset.key = key;
  box.replaceChildren();
  box.hidden = !names.length;
  if (!names.length) return;
  box.append(
    el(
      'div',
      { class: 'head' },
      el('span', { text: `Live channels you follow that aren't in your list (${names.length}). Click to add:` }),
      el('button', { class: 'icon', text: `Add all`, title: 'Add all of them (Always Active)', onclick: () => addChannels(names) })
    ),
    el(
      'div',
      { class: 'chips' },
      names.map((n) => el('button', { text: `+ ${n}`, title: `Add ${n} to your list (Always Active)`, onclick: () => addChannels([n]) }))
    )
  );
}

const MAX_PINS = 3;

const WHERE_LABEL = { 'farm tab': 'tab 1', 'tab 2': 'tab 2', pinned: 'tab 2', 'your tab': 'you watched', marked: 'marked by you' };

function renderReport(st) {
  const ul = $('#report');
  const midnight = new Date();
  midnight.setHours(0, 0, 0, 0);
  const today = (st.history || []).filter((h) => h.t >= midnight.getTime());
  $('#reportCount').textContent = today.length ? `· ${today.length} done` : '';
  const key = JSON.stringify(today);
  if (ul.dataset.key === key) return;
  ul.dataset.key = key;
  ul.replaceChildren();
  if (!today.length) {
    ul.append(el('li', { class: 'empty muted', text: 'No streaks finished yet today.' }));
    return;
  }
  for (const h of today) {
    const chests = (h.chests || 0) + (h.extraChests || 0);
    const tags = [];
    if (h.reason === 'manual') tags.push(el('span', { class: 'tag', text: 'marked by you' }));
    else {
      if (h.twitchStreak) tags.push(el('span', { class: 'tag good', text: `🔥${h.twitchStreak}${h.shared ? ' · shared' : ''}`, title: `Twitch confirmed a ${h.twitchStreak}-stream watch streak` }));
      tags.push(el('span', { class: 'tag', text: `${h.minutes} min` }));
      tags.push(
        chests
          ? el('span', { class: 'tag good', text: chests > 1 ? `${chests}× chest` : 'chest ✓' })
          : el('span', { class: 'tag warn', text: 'no chest', title: 'Moved on after the time limit without a bonus chest' })
      );
      tags.push(el('span', { class: 'tag', text: WHERE_LABEL[h.where] || h.where || '' }));
    }
    ul.append(el('li', { title: `Streak done on ${h.channel} at ${fmtTime(h.t)}` }, el('time', { text: fmtTime(h.t) }), el('span', { class: 'name', text: `✓ ${h.channel}` }), tags));
  }
}

/** Small "open in a new tab" button; the tab is yours, the extension's own tab is left alone. */
function openBtn(name) {
  return el('a', { class: 'icon btnlink', href: `https://www.twitch.tv/${name}`, target: '_blank', rel: 'noopener', text: '↗', title: `Open ${name} in a new tab` });
}

async function watchNowClick(name) {
  const r = await send({ type: 'watchNow', name });
  if (r.error) $('#statusText').textContent = r.error;
  else if (!r.running) $('#statusText').textContent = `${name} will be watched first when you press Start.`;
  refresh();
}

async function markDone(name, done) {
  await send({ type: 'markDone', name, done });
  refresh();
}

function togglePin(name) {
  const pins = S.options.pinChannels;
  const i = pins.indexOf(name);
  if (i >= 0) pins.splice(i, 1);
  else if (pins.length < MAX_PINS) pins.push(name);
  save();
}

function renderTab2(st) {
  const card = $('#tab2Card');
  card.replaceChildren();
  const t = st.tab2;
  if (!t) return;
  const needMs = (st.settings.options.watchMinutes || 15) * 60000;
  const status = st.state.running ? t.status || 'idle' : 'stopped';
  const tags = [];
  if (t.credited) tags.push(el('span', { class: 'tag hot', text: 'done ✓' }));
  if (t.claims) tags.push(el('span', { class: 'tag hot', text: `${t.claims}× chest` }));
  card.append(
    el(
      'div',
      { class: 'row' },
      el('span', { class: 'label', text: 'Tab 2' }),
      el('strong', { text: t.current || '—' }),
      el('span', { class: `badge s-${status}`, text: STATUS_LABELS[status] || status })
    ),
    el('p', { class: 'muted small pinline' }, el('span', { text: t.statusText || '' }), tags),
    el('div', { class: 'progress' }, el('div', { style: `height:100%;background:linear-gradient(90deg,#9147ff,#00c46a);width:${t.current ? (t.credited ? 100 : Math.min(100, (t.watchedMs / needMs) * 100)) : 0}%` })),
    el(
      'div',
      { class: 'btns' },
      el('button', { text: 'Skip', title: 'Skip this tab\'s channel for 30 minutes', disabled: !st.state.running || !t.current, onclick: async () => { await send({ type: 'skip', which: 2 }); refresh(); } }),
      el('button', { text: 'Show tab', title: 'Switch to tab 2', disabled: !st.state.running || !t.open, onclick: async () => { const r = await send({ type: 'showTab', which: 'pin' }); if (r.error) $('#statusText').textContent = r.error; } })
    )
  );
}

/* -------------------------------------------------- suggested channels */

let lastPromos = null;

async function loadPromos() {
  lastPromos = await send({ type: 'getPromos' });
  renderPromos();
}

function addSuggested(name) {
  if (S.channels.some((c) => c.name === name)) return;
  const always = S.profiles.find((p) => p.always) || S.profiles[0];
  S.channels.push({ name, enabled: true, profileId: always.id });
  save();
}

function renderPromos() {
  const box = $('#promoBox');
  const pr = lastPromos;
  if (!pr || !pr.show || !pr.channels || !pr.channels.length || !S) {
    box.hidden = true;
    return;
  }
  box.hidden = false;
  $('#promoteLink').href = pr.promoteUrl || 'https://e-arena.gr';
  const mine = new Set(S.channels.map((c) => c.name));
  const me = lastStatus && lastStatus.me;
  const followed = new Set((lastStatus && lastStatus.followed) || []);
  const list = $('#promos');
  list.replaceChildren();
  for (const p of pr.channels) {
    const added = mine.has(p.name);
    const isMe = p.name === me;
    const url = `https://www.twitch.tv/${p.name}`;
    list.append(
      el(
        'li',
        {},
        el('span', { class: `dot ${p.live ? 'live' : ''}`, title: p.live ? 'Live now' : 'Offline' }),
        el('span', { class: 'name' }, el('a', { href: url, target: '_blank', rel: 'noopener', title: 'Open on Twitch', text: p.name })),
        isMe
          ? el('span', { class: 'tag me', text: 'You', title: "That's your channel" })
          : el('span', { class: `tag ${p.sponsored ? 'sponsored' : ''}`, text: p.label }),
        el('span', { class: 'ptext', title: p.text || '', text: p.text || '' }),
        isMe
          ? null
          : followed.has(p.name)
            ? el('span', { class: 'tag fol', text: '✓ Following', title: 'You follow this channel on Twitch' })
            : el('a', { class: 'icon btnlink', href: url, target: '_blank', rel: 'noopener', text: 'Follow', title: 'Open the channel on Twitch to follow it' }),
        isMe
          ? null
          : el('button', {
              class: 'icon',
              text: added ? 'In list' : '+ List',
              title: added ? 'Already in your Streak Keeper list' : 'Add to your Streak Keeper list, so its streak is kept (Always Active)',
              disabled: added,
              onclick: () => addSuggested(p.name)
            })
      )
    );
  }
}

$('#hidePromos').addEventListener('click', () => {
  S.options.showSuggestions = false;
  save();
});

/* ------------------------------------------------------------ editors */

function renderChannels() {
  const live = (lastStatus && lastStatus.state.live) || {};
  const list = $('#channelList');
  list.replaceChildren();
  if (!S.channels.length) list.append(el('li', { class: 'empty', text: 'Add a channel above.' }));

  S.channels.forEach((c, i) => {
    const isLive = !!(live[c.name] && live[c.name].live);
    list.append(
      el(
        'li',
        { class: c.enabled ? '' : 'disabled' },
        el('input', {
          type: 'checkbox',
          checked: c.enabled,
          title: 'Enabled',
          onchange: (e) => {
            c.enabled = e.target.checked;
            save();
          }
        }),
        el('span', { class: `dot ${isLive ? 'live' : ''}`, title: isLive ? 'Live' : 'Offline / unknown' }),
        el('span', { class: 'name' }, el('a', { class: 'chlink', href: `https://www.twitch.tv/${c.name}`, target: '_blank', rel: 'noopener', title: `Open ${c.name} in a new tab`, text: c.name })),
        (() => {
          const n = S.options.pinChannels.indexOf(c.name) + 1;
          const full = !n && S.options.pinChannels.length >= MAX_PINS;
          return el('button', {
            class: `icon pinbtn ${n ? 'on' : ''}`,
            text: n ? `📌${S.options.pinChannels.length > 1 ? n : ''}` : '📌',
            title: n
              ? `Pin #${n}: click to unpin`
              : full
                ? `You already have ${MAX_PINS} pins: unpin one first`
                : 'Pin: this channel always goes first (pins are taken in order 📌1, 📌2, 📌3)',
            disabled: full,
            onclick: () => togglePin(c.name)
          });
        })(),
        el('button', {
          class: `icon pinbtn ${c.quick ? 'on' : ''}`,
          text: '⚡',
          title: c.quick
            ? '⚡ Priority: goes live → watched right away, even in the middle of another channel. Click to turn off.'
            : '⚡ Priority for short or random streams: when this channel goes live, switch to it right away (at any hour). Click to turn on.',
          onclick: () => {
            c.quick = !c.quick;
            save();
          }
        }),
        profileSelect(c.profileId, (e) => {
          c.profileId = e.target.value;
          save();
        }),
        el('button', {
          class: 'icon',
          text: '↑',
          title: 'Move up',
          disabled: i === 0,
          onclick: () => {
            [S.channels[i - 1], S.channels[i]] = [S.channels[i], S.channels[i - 1]];
            save();
          }
        }),
        el('button', {
          class: 'icon',
          text: '↓',
          title: 'Move down',
          disabled: i === S.channels.length - 1,
          onclick: () => {
            [S.channels[i + 1], S.channels[i]] = [S.channels[i], S.channels[i + 1]];
            save();
          }
        }),
        el('button', {
          class: 'icon del',
          text: '✕',
          title: 'Remove',
          onclick: () => {
            S.channels.splice(i, 1);
            save();
          }
        })
      )
    );
  });

  const np = $('#newProfile');
  const keep = np.value;
  np.replaceChildren(...S.profiles.map((p) => el('option', { value: p.id, text: p.name })));
  np.value = S.profiles.some((p) => p.id === keep) ? keep : (S.profiles.find((p) => p.always) || S.profiles[0]).id;
}

function renderProfiles() {
  const active = new Set((lastStatus && lastStatus.activeProfiles) || []);
  const list = $('#profileList');
  list.replaceChildren();

  S.profiles.forEach((p, i) => {
    const count = S.channels.filter((c) => c.profileId === p.id).length;
    const nameInput = el('input', {
      type: 'text',
      value: p.name,
      maxlength: '30',
      onchange: (e) => {
        p.name = e.target.value.trim() || 'Profile';
        save();
      }
    });
    const children = [nameInput];
    if (p.always) {
      children.push(el('span', { class: 'tag', text: 'all day · fallback' }));
    } else {
      children.push(
        hourSelect(p.start, (e) => {
          p.start = +e.target.value;
          save();
        }),
        el('span', { class: 'muted', text: '→' }),
        hourSelect(p.end, (e) => {
          p.end = +e.target.value;
          save();
        })
      );
    }
    children.push(el('span', { class: `tag ${active.has(p.id) ? 'good' : ''}`, text: active.has(p.id) ? 'active' : `${count} ch` }));
    if (!p.always) {
      children.push(
        el('button', {
          class: 'icon del',
          text: '✕',
          title: 'Delete profile (its channels move to Always Active)',
          onclick: () => {
            S.profiles.splice(i, 1);
            save();
          }
        })
      );
    }
    list.append(el('li', {}, children));
  });
}

function renderSettings() {
  document.querySelectorAll('[data-opt]').forEach((input) => {
    const key = input.dataset.opt;
    if (input.type === 'checkbox') input.checked = !!S.options[key];
    else if (document.activeElement !== input) input.value = S.options[key];
  });
  $('#volumeRow').classList.toggle('dim', S.options.audioMode !== 'low');
  $('#chestRow').classList.toggle('dim', !S.options.waitForChest);
  $('#rushRow').classList.toggle('dim', !S.options.rushLongStreams);
}

function fmtDur(ms) {
  const m = Math.floor(ms / 60000);
  return m >= 60 ? `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, '0')}m` : `${m}m`;
}

/** "live 2h 05m" timer; long streams that still need the streak are flagged to go next. */
function liveTag(item) {
  const since = new Date(Date.now() - item.liveMs).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  return item.rush
    ? el('span', { class: 'tag rush', text: `⏳ live ${fmtDur(item.liveMs)}`, title: `Live since ${since}. Long stream that still needs its streak: it goes next (after pins) so you catch it before it ends.` })
    : el('span', { class: 'tag', text: `live ${fmtDur(item.liveMs)}`, title: `Live since ${since}` });
}

function renderEditors() {
  renderChannels();
  renderProfiles();
  renderSettings();
}

/* ------------------------------------------------------------- events */

document.querySelectorAll('.tab').forEach((tab) => {
  tab.addEventListener('click', () => {
    document.querySelectorAll('.tab').forEach((t) => t.classList.toggle('active', t === tab));
    document.querySelectorAll('.panel').forEach((p) => p.classList.toggle('active', p.id === `tab-${tab.dataset.tab}`));
    if (tab.dataset.tab !== 'dashboard') renderEditors();
  });
});

$('#runBtn').addEventListener('click', async () => {
  const running = lastStatus && lastStatus.state.running;
  $('#runBtn').disabled = true;
  await send({ type: running ? 'stop' : 'start' });
  $('#runBtn').disabled = false;
  refresh();
});

$('#skipBtn').addEventListener('click', async () => {
  await send({ type: 'skip' });
  refresh();
});

$('#refreshBtn').addEventListener('click', async () => {
  $('#refreshBtn').disabled = true;
  await send({ type: 'refresh' });
  $('#refreshBtn').disabled = false;
  refresh();
});

$('#showTabBtn').addEventListener('click', async () => {
  const r = await send({ type: 'showTab' });
  if (r.error) $('#statusText').textContent = r.error;
});

$('#scanBtn').addEventListener('click', async () => {
  await send({ type: 'scan' });
  $('#scanResult').textContent = 'Scanning Following page in a background tab…';
});

$('#clearLog').addEventListener('click', async () => {
  await send({ type: 'clearLog' });
  refresh();
});

$('#addForm').addEventListener('submit', (e) => {
  e.preventDefault();
  const name = cleanName($('#newName').value);
  if (!/^[a-z0-9_]{2,25}$/.test(name)) {
    $('#newName').setCustomValidity('Enter a valid Twitch username (letters, digits, underscore).');
    $('#newName').reportValidity();
    return;
  }
  if (S.channels.some((c) => c.name === name)) {
    $('#newName').setCustomValidity('That channel is already in the list.');
    $('#newName').reportValidity();
    return;
  }
  S.channels.push({ name, enabled: true, profileId: $('#newProfile').value });
  $('#newName').value = '';
  save();
});
$('#newName').addEventListener('input', (e) => e.target.setCustomValidity(''));

$('#addProfile').addEventListener('click', () => {
  S.profiles.splice(S.profiles.length - 1, 0, {
    id: 'p' + Date.now().toString(36),
    name: `Profile ${S.profiles.length}`,
    start: 12,
    end: 18,
    always: false
  });
  save();
});

$('#awakeRow').hidden = !chrome.power; // Firefox can't do this

document.querySelectorAll('[data-opt]').forEach((input) => {
  input.addEventListener('change', () => {
    const key = input.dataset.opt;
    if (input.type === 'checkbox') S.options[key] = input.checked;
    else if (input.tagName === 'SELECT') S.options[key] = input.value;
    else S.options[key] = parseInt(input.value, 10) || 0;
    save();
  });
});

/* ------------------------------------------------- backup / transfer */

let pendingImport = null;

function exportJson() {
  return JSON.stringify(
    { app: 'streak-keeper', format: 1, exportedAt: new Date().toISOString(), settings: S },
    null,
    2
  );
}

function backupMsg(text, kind) {
  const m = $('#backupMsg');
  m.textContent = text;
  m.className = `muted small ${kind || ''}`;
}

$('#exportFile').addEventListener('click', () => {
  const url = URL.createObjectURL(new Blob([exportJson()], { type: 'application/json' }));
  const d = new Date();
  const a = el('a', { href: url, download: `streak-keeper-${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}.json` });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
  backupMsg(`Exported ${S.channels.length} channels.`, 'ok');
});

$('#exportCopy').addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText(exportJson());
    backupMsg(`Copied ${S.channels.length} channels. Paste it in the import box on the other browser.`, 'ok');
  } catch {
    $('#importText').value = exportJson();
    $('#importText').select();
    backupMsg('Could not copy automatically: the text is selected in the box below, press Ctrl+C.', 'err');
  }
});

/** Accepts an Export file or a bare settings object; returns settings or throws a readable error. */
function parseImport(text) {
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error('That is not exported Streak Keeper text.');
  }
  if (data && data.app && data.app !== 'streak-keeper') throw new Error('That file is from a different app.');
  const s = data && data.settings ? data.settings : data;
  if (!s || !Array.isArray(s.channels)) throw new Error('No channel list found in it.');
  return s;
}

function previewImport(text) {
  try {
    pendingImport = parseImport(text);
  } catch (e) {
    pendingImport = null;
    $('#importPreview').hidden = true;
    backupMsg(e.message, 'err');
    return;
  }
  const n = pendingImport.channels.length;
  const p = Array.isArray(pendingImport.profiles) ? pendingImport.profiles.length : 0;
  $('#importInfo').textContent = `Found ${n} channel${n === 1 ? '' : 's'}${p ? `, ${p} schedules` : ''}. This replaces your current list.`;
  $('#importPreview').hidden = false;
  backupMsg('');
}

$('#importFileBtn').addEventListener('click', () => $('#importFile').click());
$('#importFile').addEventListener('change', async (e) => {
  const f = e.target.files && e.target.files[0];
  e.target.value = '';
  if (!f) return;
  if (f.size > 1024 * 1024) return backupMsg('That file is too big to be a Streak Keeper export.', 'err');
  previewImport(await f.text());
});
$('#importText').addEventListener('input', (e) => {
  const t = e.target.value.trim();
  if (t) previewImport(t);
  else {
    $('#importPreview').hidden = true;
    backupMsg('');
  }
});
$('#importCancel').addEventListener('click', () => {
  pendingImport = null;
  $('#importPreview').hidden = true;
  $('#importText').value = '';
  backupMsg('');
});
$('#importApply').addEventListener('click', async () => {
  if (!pendingImport) return;
  const resp = await send({ type: 'saveSettings', settings: pendingImport });
  if (!resp.settings) return backupMsg('Import failed: ' + (resp.error || 'unknown error'), 'err');
  S = structuredClone(resp.settings);
  pendingImport = null;
  $('#importPreview').hidden = true;
  $('#importText').value = '';
  renderEditors();
  refresh();
  backupMsg(`Imported ${S.channels.length} channels.`, 'ok');
});

/* --------------------------------------------------------------- boot */

async function refresh() {
  const st = await send({ type: 'getStatus' });
  if (!st || !st.state) return;
  lastStatus = st;
  const serverJson = JSON.stringify(st.settings);
  const editing = ['INPUT', 'SELECT'].includes(document.activeElement && document.activeElement.tagName);
  // Pick up changes made by the background (e.g. pinned tab closed -> unpinned).
  if (!S || (serverJson !== lastSettingsJson && !editing)) {
    S = structuredClone(st.settings);
    renderEditors();
  }
  const wasShowing = lastSettingsJson && JSON.parse(lastSettingsJson).options.showSuggestions;
  lastSettingsJson = serverJson;
  renderDashboard(st);
  if (st.settings.options.showSuggestions !== wasShowing) loadPromos();
  else renderPromos();
}

/* Firefox lets you switch off an extension's access to a site (Extensions › Streak Keeper › Permissions).
   Without twitch.tv nothing works, so say so and offer to turn it back on. */
const NEEDED = { origins: ['https://www.twitch.tv/*', 'https://gql.twitch.tv/*'] };

function checkAccess() {
  if (!chrome.permissions || !chrome.permissions.contains) return;
  chrome.permissions.contains(NEEDED, (ok) => {
    void chrome.runtime.lastError;
    $('#permBox').hidden = ok !== false;
  });
}

$('#permBtn').addEventListener('click', () => {
  chrome.permissions.request(NEEDED, () => {
    void chrome.runtime.lastError;
    checkAccess();
  });
});

checkAccess();
refresh();
setInterval(refresh, 2000);
setInterval(loadPromos, 60000);
