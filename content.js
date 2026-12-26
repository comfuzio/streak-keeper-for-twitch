/*! Streak Keeper for Twitch | (c) 2026 e-arena.gr | All rights reserved. See LICENSE.txt. */
(() => {
  'use strict';

  /* ====================================================================
   * Twitch Streak Keeper - content script (runs on www.twitch.tv)
   * - Claims the Channel Points bonus chest (MutationObserver driven)
   * - In the farming tab: mutes, drops to lowest quality, clicks through
   *   content gates, keeps the player running, sends heartbeats
   * - On /directory/following/live: reports which followed channels are live
   * ================================================================== */

  if (window.__tskLoaded) return;
  window.__tskLoaded = true;

  const RESERVED = new Set([
    'directory', 'videos', 'settings', 'search', 'downloads', 'p', 'subscriptions',
    'inventory', 'drops', 'wallet', 'friends', 'turbo', 'jobs', 'popout', 'moderator',
    'u', 'login', 'signup', 'messages', 'payments', 'prime', 'store', 'broadcast'
  ]);

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const rand = (min, max) => Math.floor(min + Math.random() * (max - min));

  let role = { farm: false, scan: false, options: {} };
  let timers = [];
  let lastPath = location.pathname;
  let pageLoadedAt = Date.now();
  let claiming = false;
  const AUDIO_ENFORCE_MS = 60 * 1000;
  let audioBusy = false;
  let audioUntil = 0;       // enforce audio setting until this time
  let audioArmed = false;   // window starts when playback first starts on a page
  let lastAudioKey = null;
  let soundAllowed = null;  // may this page play with sound? null = not asked yet
  let gatePending = false;
  let qualityDone = false;
  let qualityAttempts = 0;
  let qualityBusy = false;
  let followingSent = false;
  let lastVideoTime = -1;
  let lastResumeAt = 0;
  let prefsApplied = false;

  /* -------------------------------------------------------------- utils */

  const alive = () => {
    try {
      return !!(chrome.runtime && chrome.runtime.id);
    } catch {
      return false;
    }
  };

  function shutdown() {
    timers.forEach(clearInterval);
    timers = [];
    if (observer) observer.disconnect();
    document.removeEventListener('click', onGesture, true);
    document.removeEventListener('keydown', onGesture, true);
  }

  function send(msg) {
    return new Promise((resolve) => {
      if (!alive()) return resolve(null);
      try {
        chrome.runtime.sendMessage(msg, (resp) => {
          void chrome.runtime.lastError;
          resolve(resp || null);
        });
      } catch {
        resolve(null);
      }
    });
  }

  /** The logged-in Twitch username, from Twitch's own "login" cookie (no token is read). */
  function myLogin() {
    const m = document.cookie.match(/(?:^|;\s*)login=([a-z0-9_]{2,25})(?:;|$)/i);
    if (m) return m[1].toLowerCase();
    try {
      // Fallback: Twitch's own saved profile. Only the username is taken from it.
      const u = JSON.parse(localStorage.getItem('twilight-user') || 'null');
      return u && typeof u.login === 'string' && /^[a-z0-9_]{2,25}$/i.test(u.login) ? u.login.toLowerCase() : null;
    } catch {
      return null;
    }
  }

  function updateRole(resp) {
    if (resp && typeof resp.farm === 'boolean') {
      role = { on: !!resp.on, farm: resp.farm, scan: !!resp.scan, slot: resp.slot === 2 ? 2 : 1, options: resp.options || {} };
      labelTab();
      applyLight();
      if (role.farm && !prefsApplied) {
        applyPlayerPrefs();
        checkSound();
      }
      const key = audioKey(role.options);
      if (lastAudioKey !== null && key !== lastAudioKey) {
        audioUntil = Date.now() + AUDIO_ENFORCE_MS; // setting changed: apply it now
        if (role.farm) applyPlayerPrefs();
      }
      lastAudioKey = key;
    }
  }

  function pageInfo() {
    const path = location.pathname;
    const parts = path.split('/').filter(Boolean);
    const raid = raidLanding || new URLSearchParams(location.search).get('referrer') === 'raid';
    if (path.startsWith('/directory/following')) return { page: 'following', channel: null, raid: false };
    if (parts.length === 1) {
      const name = parts[0].toLowerCase();
      if (!RESERVED.has(name) && /^[a-z0-9_]{2,25}$/.test(name)) return { page: 'channel', channel: name, raid };
    }
    if (parts[0] === 'popout' && parts[1]) return { page: 'popout', channel: parts[1].toLowerCase(), raid: false };
    return { page: 'other', channel: null, raid: false };
  }

  function getVideo() {
    return (
      document.querySelector('[data-a-target="video-player"] video') ||
      document.querySelector('.video-player video') ||
      document.querySelector('video')
    );
  }

  /* --------------------------------------------------- player settings */

  const audioKey = (o) => `${o.audioMode}:${o.volumePercent}`;

  // Twitch reads these on player creation. Note: they are shared with your normal Twitch tabs.
  function applyPlayerPrefs() {
    prefsApplied = true;
    try {
      const o = role.options;
      if (o.lowQuality) localStorage.setItem('video-quality', JSON.stringify({ default: '160p30' }));
      if (o.audioMode === 'mute') localStorage.setItem('video-muted', JSON.stringify({ default: true }));
      if (o.audioMode === 'low') {
        localStorage.setItem('video-muted', JSON.stringify({ default: false }));
        localStorage.setItem('volume', String((o.volumePercent || 1) / 100));
      }
    } catch {
      /* storage blocked */
    }
  }

  function setSlider(slider, value) {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    setter.call(slider, String(value));
    slider.dispatchEvent(new Event('input', { bubbles: true }));
    slider.dispatchEvent(new Event('change', { bubbles: true }));
  }

  /*
   * Audio is enforced only for the first AUDIO_ENFORCE_MS of playback on each page (Twitch starts
   * with muted autoplay and then restores its own volume), and again whenever the audio setting
   * changes. After that it is hands-off, so you can turn the farming tab up while actively watching.
   */
  function enforceAudio(video) {
    const o = role.options;
    if (!o.audioMode || o.audioMode === 'none' || audioBusy || video.readyState < 2) return;
    if (Date.now() > audioUntil) return;
    const muteBtn = document.querySelector('button[data-a-target="player-mute-unmute-button"]');

    if (o.audioMode === 'mute') {
      if (video.muted) return;
      audioBusy = true;
      if (muteBtn) muteBtn.click();
      setTimeout(() => {
        if (!video.muted) video.muted = true;
        audioBusy = false;
      }, 800);
      return;
    }

    // 'low': unmuted, volume at volumePercent
    const target = Math.min(100, Math.max(1, o.volumePercent || 1)) / 100;
    if (!video.muted && Math.abs(video.volume - target) < 0.005) return;
    audioBusy = true;
    if (video.muted && muteBtn) muteBtn.click();
    setTimeout(() => {
      const slider = document.querySelector('input[data-a-target="player-volume-slider"]');
      if (slider) setSlider(slider, target);
      setTimeout(() => {
        if (video.muted) video.muted = false;
        if (Math.abs(video.volume - target) >= 0.005) video.volume = target;
        audioBusy = false;
      }, 500);
    }, 500);
  }

  /*
   * Browsers refuse sound in a page nobody has clicked in, unless they trust the site. Twitch then
   * falls back to muted playback, and Chrome:
   *   - pauses the video whenever a script tries to unmute it,
   *   - pauses it for as long as the tab is hidden. Nothing a script does restarts it there.
   * Only a real click in the page, or Sound: Allow for twitch.tv in the browser, lifts this.
   * An AudioContext follows the same rule, so it answers the question without touching the player.
   */
  async function checkSound() {
    if (navigator.userActivation && navigator.userActivation.hasBeenActive) {
      soundAllowed = true;
      return;
    }
    let ac = null;
    try {
      ac = new AudioContext();
      for (let i = 0; i < 6 && ac.state !== 'running'; i++) await sleep(250);
      if (soundAllowed !== true) soundAllowed = ac.state === 'running';
    } catch {
      soundAllowed = true; // can't tell: behave as if it is fine
    }
    if (ac) ac.close().catch(() => {});
  }

  const soundIsBlocked = () => role.farm && soundAllowed === false;

  /** A real click or key press in a blocked farming tab: the browser allows sound now, so use it. */
  function onGesture(e) {
    if (!e.isTrusted || !soundIsBlocked()) return;
    if (navigator.userActivation && !navigator.userActivation.hasBeenActive) return; // e.g. the Escape key
    soundAllowed = true;
    setTimeout(() => {
      const video = getVideo();
      if (!video) return;
      if (video.paused) video.play().catch(() => {});
      // Already unmuted: that click was on Twitch's own unmute button, so keep the volume you chose.
      if (video.muted) {
        audioUntil = Date.now() + AUDIO_ENFORCE_MS;
        enforceAudio(video);
      }
      setTimeout(heartbeat, 2500);
    }, 400);
  }

  async function ensureLowQuality() {
    if (qualityBusy) return;
    qualityBusy = true;
    qualityAttempts += 1;
    try {
      const settingsBtn = document.querySelector('button[data-a-target="player-settings-button"]');
      if (!settingsBtn) return;
      settingsBtn.click();
      await sleep(rand(500, 900));
      const qualityItem = document.querySelector('[data-a-target="player-settings-menu-item-quality"]');
      if (!qualityItem) {
        settingsBtn.click();
        return;
      }
      qualityItem.click();
      await sleep(rand(500, 900));
      const menu = document.querySelector('[data-a-target="player-settings-menu"]') || document;
      const radios = [...menu.querySelectorAll('input[type="radio"]')];
      if (radios.length) {
        const lowest = radios[radios.length - 1]; // list is ordered high -> low, 160p last
        if (!lowest.checked) {
          const label = lowest.id ? menu.querySelector(`label[for="${CSS.escape(lowest.id)}"]`) : null;
          (label || lowest).click();
          await sleep(400);
        }
        qualityDone = lowest.checked;
      }
      if (document.querySelector('[data-a-target="player-settings-menu"]')) settingsBtn.click();
    } finally {
      qualityBusy = false;
    }
  }

  function clickGates() {
    const selectors = [
      '[data-a-target="content-classification-gate-overlay-start-watching-button"]',
      '[data-a-target="player-overlay-mature-accept"]'
    ];
    if (gatePending) return true;
    for (const s of selectors) {
      const b = document.querySelector(s);
      if (b) {
        gatePending = true;
        setTimeout(() => {
          if (b.isConnected) b.click();
          gatePending = false;
        }, rand(1500, 4000));
        return true;
      }
    }
    return false;
  }

  function resumeIfPaused(video) {
    const now = Date.now();
    if (!video.paused || now - pageLoadedAt < 15000 || now - lastResumeAt < 20000) return;
    if (soundIsBlocked()) {
      // Only muted playback is allowed, and only while the tab is shown.
      if (document.visibilityState !== 'visible') return;
      video.muted = true;
    }
    lastResumeAt = now;
    video.play().catch(() => {
      const playBtn = document.querySelector('button[data-a-target="player-play-pause-button"]');
      if (playBtn) playBtn.click();
    });
  }

  function isPlaying() {
    const v = getVideo();
    if (!v || v.paused || v.ended || v.readyState < 2) {
      lastVideoTime = v ? v.currentTime : -1;
      return false;
    }
    const advancing = v.currentTime !== lastVideoTime;
    lastVideoTime = v.currentTime;
    return advancing;
  }

  function looksOffline() {
    if (Date.now() - pageLoadedAt < 30000) return false;
    if (getVideo()) return false;
    return !!document.querySelector(
      '[data-a-target="player-overlay-content-gate"], .channel-root__player--offline, [data-test-selector="offline-embed"], .offline-recommendations-video-player'
    );
  }

  /* ------------------------------------------------------- bonus chest */

  // Two native selector lookups: cheap enough to run often on a page with a busy chat.
  const CLAIM_SELECTOR = 'button[aria-label*="claim bonus" i], .community-points-summary button[aria-label*="bonus" i][aria-label*="claim" i], [data-test-selector="community-points-summary"] button[aria-label*="bonus" i][aria-label*="claim" i]';

  function findClaimButton() {
    const b = document.querySelector(CLAIM_SELECTOR);
    if (b) return b;
    const icon = document.querySelector('[class*="claimable-bonus"]'); // non-English Twitch: the icon's class
    return icon ? icon.closest('button') : null;
  }

  function readBalance() {
    const el = document.querySelector('[data-test-selector="balance-string"]');
    return el ? el.textContent.trim() : null;
  }

  // Stopped means off everywhere, your normal Twitch tabs included.
  const mayClaim = () => role.on && (role.farm || role.options.claimInAllTabs);

  async function tryClaim() {
    if (claiming || !alive()) return;
    if (!mayClaim() || !findClaimButton()) return;
    claiming = true;
    try {
      await sleep(rand(1500, 4000)); // human-like pause
      // Our copy of "is it on?" can be 20 s old: ask again, so nothing is claimed after Stop.
      const now = await send({ type: 'hello' });
      if (!now) return;
      updateRole(now);
      if (!mayClaim()) return;
      const btn = findClaimButton();
      if (btn && btn.isConnected && !btn.disabled) {
        btn.click();
        await sleep(2000);
        const info = pageInfo();
        send({ type: 'claimed', channel: info.channel, balance: readBalance() });
      }
    } finally {
      setTimeout(() => {
        claiming = false;
      }, 5000);
    }
  }

  /* -------------------------------------- Twitch "N-stream streak reached!" */

  const STREAK_RE = /(\d[\d,.\s]*)\s*-?\s*stream streak reached/i;
  const seenToasts = new Set();
  let toastBusy = false;

  /** The element whose own text says "…-stream streak reached" (English Twitch UI). */
  function findStreakText() {
    try {
      const r = document.evaluate(
        "//body//*[not(self::script or self::style or self::noscript or self::textarea)][contains(translate(normalize-space(text()), 'STREAKRCHD', 'streakrchd'), 'stream streak reached')]",
        document.body,
        null,
        XPathResult.FIRST_ORDERED_NODE_TYPE,
        null
      );
      return r.singleNodeValue;
    } catch {
      return null;
    }
  }

  const buttonsIn = (root) => [...root.querySelectorAll('button, [role="button"]')];
  const isShareBtn = (b) => /^\s*share\s*$/i.test(b.textContent || '') || /^share/i.test(b.getAttribute('aria-label') || '');

  /** Walks up from the text to the notification box that also holds the Share button. */
  function toastBox(node) {
    let el = node;
    for (let i = 0; i < 8 && el && el !== document.body; i++, el = el.parentElement) {
      if (buttonsIn(el).some(isShareBtn)) return el;
    }
    return node.parentElement;
  }

  async function checkStreakToast() {
    if (toastBusy || !alive()) return;
    const t = findStreakText();
    if (!t) return;
    const box = toastBox(t);
    const text = (box && box.textContent) || t.textContent || '';
    const m = text.match(STREAK_RE);
    if (!m) return;
    const streak = parseInt(m[1].replace(/[^\d]/g, ''), 10);
    const channel = pageInfo().channel;
    const key = `${channel}:${streak}`;
    if (!streak || seenToasts.has(key) || sessionStorage.getItem('tsk-streak-' + key)) return;
    seenToasts.add(key);
    sessionStorage.setItem('tsk-streak-' + key, '1');
    const earnedM = text.match(/earned\D{0,6}([\d,.]+)/i);
    const earned = earnedM ? earnedM[1] : null;

    let shared = false;
    if (role.farm && role.options.shareStreaks && box) {
      toastBusy = true;
      try {
        await sleep(rand(1500, 4000));
        const btn = buttonsIn(box).find(isShareBtn);
        if (btn && btn.isConnected) {
          btn.click();
          shared = true;
          // Some versions open a small confirm step with its own Share/Send button.
          await sleep(2500);
          const confirm = buttonsIn(document.body).find(
            (b) => b !== btn && b.isConnected && !b.disabled && /^\s*(share|send)\s*$/i.test(b.textContent || '') && b.closest('[role="dialog"], [aria-modal="true"], .chat-input, [data-a-target*="chat"]')
          );
          if (confirm) {
            await sleep(rand(800, 1600));
            confirm.click();
          }
        }
      } finally {
        toastBusy = false;
      }
    }
    send({ type: 'streakToast', channel, streak, earned, shared });
  }

  /* Twitch's chat changes the page many times a second, so the observer only does cheap work:
     at most one bonus-button lookup every 1.5 s, and the streak search only when a newly added
     element (outside the chat list) mentions a streak. */
  let observer = null;
  let observerQueued = false;
  let streakHint = false;
  const OBSERVER_EVERY_MS = 1500;
  const STREAK_HINT_RE = /stream streak/i;

  function mentionsStreak(node) {
    if (node.nodeType !== 1 || node.closest('[role="log"], .chat-scrollable-area__message-container')) return false;
    const t = node.textContent;
    return !!t && t.length < 2000 && STREAK_HINT_RE.test(t);
  }

  function startObserver() {
    observer = new MutationObserver((records) => {
      if (!role.on) return;
      if (!streakHint) {
        outer: for (const r of records) {
          for (const n of r.addedNodes) {
            if (mentionsStreak(n)) {
              streakHint = true;
              break outer;
            }
          }
        }
      }
      if (observerQueued) return;
      observerQueued = true;
      setTimeout(() => {
        observerQueued = false;
        tryClaim();
        if (streakHint) {
          streakHint = false;
          checkStreakToast();
        }
      }, OBSERVER_EVERY_MS);
    });
    observer.observe(document.documentElement, { childList: true, subtree: true });
  }

  /* --------------------------------------------------- sidebar flames */
  // Twitch puts a flame next to a followed live channel whose streak still needs you to watch, and
  // takes it away once the streak counts. Recognised by its drawing, so it works in any language.
  const FLAME_SELECTOR = 'path[d^="M11 4.5L9 2L4.80069"], svg[fill="#FFB31A" i], path[fill="#FFB31A" i]';

  /** The sidebar lists only the first live channels: open up the rest, in farming tabs only. */
  let sidebarOpened = false;
  async function openSidebar() {
    if (sidebarOpened || Date.now() - pageLoadedAt < 10000) return;
    sidebarOpened = true;
    for (let i = 0; i < 4 && alive(); i++) {
      const more = document.querySelector('[data-a-target="side-nav-show-more-button"]');
      if (!more) return;
      more.click();
      await sleep(rand(1200, 2500));
    }
  }

  /** Channels with a flame, or null when the sidebar isn't there to read. */
  function sidebarFlames() {
    const cards = document.querySelectorAll('#side-nav a[href^="/"], .side-nav a[href^="/"]');
    if (!cards.length) return null;
    const names = new Set();
    for (const a of cards) {
      const name = a.getAttribute('href').slice(1).split(/[/?#]/)[0].toLowerCase();
      if (/^[a-z0-9_]{2,25}$/.test(name) && !RESERVED.has(name) && a.querySelector(FLAME_SELECTOR)) names.add(name);
    }
    return [...names];
  }

  /* --------------------------------------------- followed channels scan */

  function collectFollowingLive() {
    const names = new Set();
    const links = document.querySelectorAll(
      'a[data-a-target="preview-card-channel-link"], a[data-a-target="preview-card-image-link"], a[data-test-selector="preview-card-avatar"]'
    );
    links.forEach((a) => {
      try {
        const seg = new URL(a.href, location.origin).pathname.split('/').filter(Boolean)[0];
        if (seg && /^[a-z0-9_]{2,25}$/i.test(seg) && !RESERVED.has(seg.toLowerCase())) names.add(seg.toLowerCase());
      } catch {
        /* bad href */
      }
    });
    return [...names];
  }

  async function scrapeFollowing() {
    for (let i = 0; i < 25; i++) {
      const found = collectFollowingLive();
      if (found.length) {
        await sleep(2500); // let lazy cards finish rendering
        return { names: collectFollowingLive(), loggedIn: true };
      }
      if (i > 6 && document.querySelector('[data-a-target="login-button"]')) return { names: [], loggedIn: false };
      await sleep(1000);
    }
    return { names: [], loggedIn: !document.querySelector('[data-a-target="login-button"]') };
  }

  /* ------------------------------------------------------------ loops */

  async function heartbeat() {
    if (!alive()) return shutdown();
    const info = pageInfo();
    const playing = info.page === 'channel' ? isPlaying() : false;
    const resp = await send({
      type: 'heartbeat',
      me: myLogin(),
      page: info.page,
      channel: info.channel,
      raid: info.raid,
      playing,
      offline: info.page === 'channel' && !playing && looksOffline(),
      soundBlocked: info.page === 'channel' && soundIsBlocked(),
      flames: role.farm ? sidebarFlames() : null
    });
    updateRole(resp);
  }

  let raidLanding = false; // this page was reached through a raid (Twitch may drop ?referrer=raid later)

  function onPathChange() {
    raidLanding = new URLSearchParams(location.search).get('referrer') === 'raid';
    pageLoadedAt = Date.now();
    audioArmed = false;
    audioUntil = 0;
    qualityDone = false;
    qualityAttempts = 0;
    followingSent = false;
    lastVideoTime = -1;
    setTimeout(heartbeat, 3000);
  }

  function watchPath() {
    if (!alive()) return shutdown();
    if (location.pathname !== lastPath) {
      lastPath = location.pathname;
      onPathChange();
    }
  }

  let loopCount = 0;

  async function loop() {
    if (!alive()) return shutdown();
    tryClaim();
    if (role.farm && ++loopCount % 6 === 0) checkStreakToast(); // backup for a popup the observer missed
    const info = pageInfo();

    if (info.page === 'following' && (role.farm || role.scan) && !followingSent) {
      followingSent = true;
      const result = await scrapeFollowing();
      send({ type: 'followingLive', names: result.names, loggedIn: result.loggedIn });
      return;
    }

    if (!role.farm || info.page !== 'channel') return;
    clickGates();
    openSidebar();
    const video = getVideo();
    if (!video) return;
    if (!audioArmed && !video.paused && video.readyState >= 2) {
      audioArmed = true;
      audioUntil = Date.now() + AUDIO_ENFORCE_MS;
    }
    if (soundAllowed) enforceAudio(video); // when blocked, trying to unmute would pause the stream
    if (
      role.options.lowQuality &&
      !qualityDone &&
      qualityAttempts < 3 &&
      video.readyState >= 2 &&
      Date.now() - pageLoadedAt > 8000
    ) {
      ensureLowQuality();
    }
    resumeIfPaused(video);
  }

  /* ----------------------------------------------------- light farming tabs */
  // Chat messages (and their animated emotes) are most of the page's drawing work. Farming tabs
  // don't need them, so they are hidden there. The bonus chest sits under the chat box and stays.
  const LIGHT_CSS = `
    .chat-scrollable-area__message-container,
    [data-test-selector="chat-scrollable-area__message-container"] { display: none !important; }`;

  function applyLight() {
    const want = role.farm && role.options.lightTabs !== false;
    let el = document.getElementById('tsk-light');
    if (want && !el && document.documentElement) {
      el = document.createElement('style');
      el.id = 'tsk-light';
      el.textContent = LIGHT_CSS;
      (document.head || document.documentElement).append(el);
    } else if (!want && el) {
      el.remove();
    }
  }

  /* ------------------------------------------------- tab title and icon */
  // Farming tabs get "▶ channel · SK 1" as title and a numbered icon, so they're easy to tell apart.
  let ownTitle = null; // what we last set (Twitch rewrites the title on its own)
  let iconSlot = 0;
  let savedIcons = null;

  function slotIcon(n) {
    const c = document.createElement('canvas');
    c.width = c.height = 32;
    const g = c.getContext('2d');
    g.fillStyle = '#9147ff';
    g.beginPath();
    if (g.roundRect) g.roundRect(0, 0, 32, 32, 7); else g.rect(0, 0, 32, 32);
    g.fill();
    g.fillStyle = '#fff';
    g.font = 'bold 24px sans-serif';
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.fillText(String(n), 16, 18);
    return c.toDataURL('image/png');
  }

  function iconLinks() {
    return [...document.querySelectorAll('link[rel~="icon"]')];
  }

  function setIcon(n) {
    if (!document.head) return;
    if (!n) {
      if (savedIcons) {
        iconLinks().forEach((l) => l.dataset.tsk && l.remove());
        savedIcons.forEach(([l, href]) => { l.href = href; });
        savedIcons = null;
      }
      iconSlot = 0;
      return;
    }
    const links = iconLinks();
    if (iconSlot === n && links.length && links.every((l) => l.dataset.tskIcon === String(n))) return;
    if (!savedIcons) savedIcons = links.filter((l) => !l.dataset.tsk).map((l) => [l, l.getAttribute('href')]);
    const url = slotIcon(n);
    if (!links.length) {
      const l = document.createElement('link');
      l.rel = 'icon';
      l.dataset.tsk = '1';
      document.head.append(l);
      links.push(l);
    }
    links.forEach((l) => { l.href = url; l.dataset.tskIcon = String(n); });
    iconSlot = n;
  }

  function labelTab() {
    const on = role.farm && role.options.labelTabs !== false;
    const info = pageInfo();
    if (!on) {
      if (ownTitle && document.title === ownTitle) document.title = info.channel ? `${info.channel} - Twitch` : 'Twitch';
      ownTitle = null;
      setIcon(0);
      return;
    }
    const v = info.page === 'channel' ? getVideo() : null;
    const playing = !!(v && !v.paused && !v.ended && v.readyState >= 2); // no isPlaying(): it tracks progress between heartbeats
    const what = info.page === 'channel' && info.channel ? `${playing ? '▶' : '⏳'} ${info.channel}` : '…';
    const want = `${what} · SK ${role.slot}`;
    if (document.title !== want) document.title = want;
    ownTitle = want;
    setIcon(role.slot);
  }

  async function init() {
    startObserver();
    document.addEventListener('click', onGesture, true);
    document.addEventListener('keydown', onGesture, true);
    updateRole(await send({ type: 'hello', me: myLogin() }));
    timers.push(setInterval(watchPath, 1000));
    timers.push(setInterval(labelTab, 3000));
    timers.push(setInterval(loop, 5000));
    timers.push(setInterval(heartbeat, 20000));
    setTimeout(heartbeat, 3000);
  }

  init();
})();
