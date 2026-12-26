<p align="center"><img src="icons/icon128.png" width="96" alt=""></p>

<h1 align="center">Streak Keeper for Twitch</h1>

<p align="center">Keeps your Twitch watch streaks alive: rotates through the channels you choose on your schedule, watches two streams at once and auto-claims Channel Points bonuses.</p>

<p align="center">
  <a href="https://chromewebstore.google.com/detail/streak-keeper-for-twitch/kmmhgigkofcbbppbkdnflghckpbaapif"><b>Chrome Web Store</b></a> (Chrome, Opera GX, Edge, Brave) ·
  Firefox: coming soon ·
  <a href="../../issues/new/choose">Report a bug / suggest a feature</a>
</p>

<p align="center"><img src="store/promo/streak-keeper-1200x628-en.jpg" width="720" alt="Streak Keeper popup: two farming tabs, rotation queue and live timers"></p>

## Features

- **Watch streaks on autopilot**: add your channels, give each a schedule (Morning, Night, your own hours, or Always Active) and press Start.
- **Auto-claims the Channel Points bonus chest**, in the farming tabs and, if you like, in your own Twitch tabs.
- **Two streams at once**: an optional second tab rotates too. 📌 Pins go first.
- **⚡ Priority for short streams**: streamers who go live at random times for an hour or two are watched the moment they go live.
- **Live timers**: streams that have been on for hours and still need your streak go next, so you catch them before they end.
- **Today's streaks** report: which channels got their streak, watch minutes, chests, and Twitch's own "N-stream streak" number.
- **Raids**: it joins the raid, stays if the raided channel is on your list, otherwise moves on after a minute.
- **Self-healing**: frozen, discarded or background tabs that won't start are fixed automatically.
- **Light on your PC**: farming tabs run at 160p with chat messages hidden, so streamers keep their CPU and GPU for the game and the stream.
- **Private**: no accounts, no analytics. Settings stay in your browser. Export and import them to move between browsers.

## Install

**From the store:** [Chrome Web Store](https://chromewebstore.google.com/detail/streak-keeper-for-twitch/kmmhgigkofcbbppbkdnflghckpbaapif). It works in Opera GX too: Opera asks to allow Chrome Web Store extensions the first time.

**From this repository**, for testing changes:
- **Chrome / Opera GX / Edge:** open `chrome://extensions` (`opera://extensions`), turn on **Developer mode**, click **Load unpacked** and pick this folder.
- **Firefox:** run `node tools/build.js`, then open `about:debugging#/runtime/this-firefox` › **Load Temporary Add-on** › `dist/firefox/manifest.json`.

Be logged in to twitch.tv in that browser, then open the popup and click **Start**.

## Contributing

Bug reports, ideas and pull requests are welcome: see [CONTRIBUTING.md](CONTRIBUTING.md). Run the tests with `node tests/background.test.js .`. Build the store packages with `node tools/build.js`.

## License

**Source-available, not open source.** You can use the extension, read the code, and fork this repository to propose changes. You may not republish it, rename it, or reuse the code in another product without written permission. See [LICENSE.txt](LICENSE.txt).

Not affiliated with, endorsed or sponsored by Twitch Interactive, Inc. "Twitch" is a trademark of Twitch Interactive, Inc.

## How it works

- **Live check**: every minute the service worker asks Twitch's public GraphQL endpoint which of your enabled channels are live. The live stream's id is used to track whether you've already earned watch/streak credit for *this* stream.
- **Priority**: channels whose time profile covers the current hour come first (in list order), then channels on *Always Active*. The first live channel that hasn't been credited yet is the target. With Settings › "Finish the current channel…" on (default), a channel that goes live higher in the list waits until the current one is credited instead of cutting in. Once every live channel is credited, the tab goes to the highest live channel in your list (Settings › "When every streak is done" › *Go to top live channel*) or stays where it is (*Stay on current*), and keeps collecting points.
- **Credit**: a channel counts as done after a bonus chest is claimed (if "rotate after claim" is on) or after the configured watch time with the player actually playing. With "stay until the bonus chest is claimed" on (default), reaching the watch time isn't enough: it waits for the chest, up to the set maximum (35 min by default), then moves on anyway.
- **Rotation**: claiming, reaching the watch time, the stream going offline, or a raid all trigger a re-evaluation and a move to the next channel. Every click and switch waits a random 1.5–4 s first.
- **Recovery**: `chrome.alarms` fires every minute. It reloads the farming tab if it was discarded, has stopped sending heartbeats for 2.5 minutes, or is live but the player hasn't advanced for 3 minutes.
- **Following scan**: "Scan following" opens `twitch.tv/directory/following/live` in a background tab, reads the live channels, then closes the tab. If the GraphQL check ever fails, the most recent scan is used as the source of live status.

- **⚡ Priority (short or random streams)**: the ⚡ button in the Channels tab. When such a channel goes live and still needs its streak, the tab switches to it right away, even in the middle of another channel, at any hour whatever its schedule. The interrupted channel keeps its watched minutes and is finished afterwards.
- **Restarts**: when a channel ends its stream and starts a new one, that's a new stream that needs its streak again. A farming tab that is still on the old stream's page is reloaded so it plays the new one.
- **Stop means off**: after Stop nothing is claimed, counted or checked, in your normal Twitch tabs either. Farming tabs are closed so they don't go on collecting points; the one on screen is left open as an ordinary tab.
- **Stays awake**: while a channel is being watched, the computer and its screen are kept on (`chrome.power`), because streams don't start while the screen is off. After Stop, or when none of your channels are live, the computer sleeps as usual. Closing a laptop's lid can still put it to sleep. On by default (Settings › Keep the computer and screen on…). Not available in Firefox.
- **🔥 Flame check**: Twitch's sidebar shows a flame next to a followed channel whose streak still needs you. The farming tabs read it as a backup: a channel already counted as done that still has a flame 10 minutes later goes back in the queue (then at most every 3 hours for the same stream). The sidebar has to be expanded.
- **One live channel, one tab**: when only one of your channels is live, the second farming tab closes and opens again when another channel starts. If the idle tab was the one on screen, the playing tab is shown instead.
- **Two farming tabs**: Settings › "Use 2 farming tabs" runs a second tab that rotates exactly like the first, so two channels are watched at once (each on a different channel). **📌 Pins** (up to 3) mark channels that always go first, in pin order.
- **Live timers / catch long streams first**: the queue shows how long each channel has been live (from Twitch's stream start time). With Settings › "Catch long streams first" on (default, 3 h), a stream that has been live that long and still needs its streak goes next after the pins, longest first, so it is watched before it ends. It never interrupts the current channel when "Finish the current channel" is on.
- **Streak popups**: when Twitch shows "N-stream streak reached!" in a tab, the number is logged, shown as 🔥N in Today's streaks, and counts as watch time for that stream. With Settings › "Share watch-streak milestones in chat" on (off by default), the farming tabs click Twitch's own *Share* button on that popup. Detection reads the English popup text.
- **Raids**: when a channel raids out, the farming tab goes along (raid points). If the raided channel is in your list it becomes the current channel under the normal rules; otherwise the tab stays about a minute so the raid counts, then carries on with the rotation.
- **Background tabs**: browsers don't start video in a tab that hasn't been shown since it loaded. If a farming tab's stream hasn't started 15 s after changing channel, it is shown for 4 s and then the tab you were on comes back (Settings › Wake a farming tab…; at most 3 times per channel, once a minute). A minimized window, or one on a screen that is off, can't be woken this way; the log says so.
- **Light farming tabs**: Settings › "Lighten farming tabs" (on by default) hides the chat messages, and their animated emotes, in farming tabs only. On busy channels this cut the page's main-thread work by about 20%. The Channel Points button under the chat stays, so chests are still claimed. The content script also keeps its own work small: at most one bonus-button lookup every 1.5 s, and the streak-popup search only runs when something mentioning a streak appears.
- **Tab labels**: farming tabs are titled "▶ channel · SK 1" (⏳ while the player is loading) and get a numbered purple icon. Farming tabs are no longer pinned by default, because pinned tabs show only the icon.
- **Audio**: Settings › Farming tab audio. *Low volume* (default, 1%) keeps the player unmuted at the set percentage. *Muted* and *Don't touch* are the alternatives. The setting is applied during the first minute of each stream and whenever you change it, then left alone, so you can turn a tab up while actually watching. Browsers can refuse sound in a tab nobody has clicked in; Twitch then plays muted, and Chrome pauses the stream whenever the tab is hidden; a script can't undo either. The popup says so when it happens. Set Sound to Allow for twitch.tv in the browser's site settings, or click once in the tab.

- **Suggested channels**: a dashboard card listing channels to discover, loaded from `https://e-arena.gr/streak-keeper/promos.json` every 6 hours (built-in list if that fails). They are never watched automatically; *+ Add* puts one in your own list. Paid entries are tagged *Sponsored*. Hide it with the card's *hide* link or Settings › Show suggested channels; while hidden, nothing is downloaded. See `store/PROMOS.md` for the file format.

## Notes

- Closing the farming tab stops farming. Use the Stop button to stop it.
- 160p and the volume or mute setting are written as Twitch player defaults (`localStorage`), so your other Twitch tabs may also open with them until you change them there.
- Twitch changes its page markup from time to time. The bonus chest is found by its aria-label ("Claim Bonus") and by its `claimable-bonus` class fragment. If Twitch is set to a language other than English, the class fragment is the match that will work.
