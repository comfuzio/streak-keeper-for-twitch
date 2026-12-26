# Chrome Web Store listing: Streak Keeper for Twitch

Copy each block into the matching field of the Developer Dashboard.

---

## Package
Upload: `dist/streak-keeper-for-twitch-1.3.6.zip`

### Changes in 1.3.6
No permissions beyond the `power` one from 1.3.5. If 1.3.5 was never published, also do its steps below.

What's new: "Keep the computer and screen on" is now a setting. It's on by default; leave it on for overnight farming.

### Changes in 1.3.5
**One new permission: `power`.**
- Privacy practices: add the `power` justification (below).
- Privacy policy page: re-upload `store/privacy-policy.html` (now lists `power`).
- Description: add the "Keeps your computer awake" bullet (already in the text below).

What's new: your computer and its screen stay on while a channel is being watched, so overnight farming no longer stops when the computer goes to sleep. Press Stop and it sleeps as usual. Also includes 1.3.4: Stop now switches everything off.

### Changes in 1.3.4 (never uploaded, included in 1.3.5)
No new permissions and no listing text to change.

What's new: Stop now switches everything off. Bonus chests are no longer claimed in your normal Twitch tabs while stopped, and hidden farming tabs are closed.

### Changes in 1.3.3
No new permissions and no listing text to change.

What's new: a channel that still has Twitch's streak flame in the sidebar goes back in the queue, even if the extension had counted it as done.

### Changes in 1.3.2
No new permissions and no listing text to change.

What's new: when only one of your channels is live, the second tab closes until another one starts, so an idle page no longer sits on screen instead of the stream.

### Changes in 1.3.1
No new permissions and no listing text to change.

What's new: fixes streams that kept pausing when the browser blocks sound for twitch.tv; the popup says when that happens and how to allow it; clicking once in such a tab starts it at your chosen volume.

### Changes in 1.3.0
No new permissions. Optionally add to the Description's ★ FEATURES list:
`• ⚡ Priority for short streams: streamers who go live at random times for an hour or two are watched the moment they go live`

What's new: ⚡ priority channels, a farming tab reloads when its channel restarts the stream, a "Report a bug or suggest a feature" link (GitHub) in the popup, tidier Settings and Channels rows.

### Changes in 1.2.1
No new permissions, so nothing to change in Privacy practices. Optionally add this line to the Description's ★ FEATURES list:
`• Light on your PC: farming tabs run at 160p with chat messages hidden, so your CPU and GPU stay free for gaming and streaming`

What's new: about 20% less CPU per farming tab (chat hidden there), much less work in every Twitch tab, restarted streams are counted as new streams again, a warning if the browser blocks access to twitch.tv, and the new view-and-contribute license text.

### Changes in 1.2.0 (done)
- Description: replace the ★ PRIVACY paragraph and add the "Suggested channels" bullet (both already updated below).
- Privacy practices: add the `https://e-arena.gr/*` host permission justification (below).
- Privacy policy page: re-upload `store/privacy-policy.html` (now mentions e-arena.gr).

## Store listing tab

**Name** (from the manifest): `Streak Keeper for Twitch`

**Summary** (from the manifest, 128 chars):
> Keeps your Twitch watch streaks alive: rotates through your channels, watches two streams at once and auto-claims bonus points.

**Description:**

```
Never lose a Twitch watch streak again.

Streak Keeper rotates through the channels you care about, watches each live stream long enough to count, claims the Channel Points bonus chest the moment it appears, and moves on to the next channel on your list.

★ HOW IT WORKS
• Add the channels you follow and put them in order of priority.
• Assign each channel to a time profile ("Morning", "Night", or your own hours), or to Always Active.
• Press Start. A background tab opens and goes to the highest-priority live channel that still needs credit for today's stream.
• As soon as the bonus chest is claimed (or after the watch time you choose), it rotates to the next live channel.

★ TWO STREAMS AT ONCE
Turn on a second farming tab and two channels are watched at the same time, each tab moving on to the next channel that still needs its streak. Pin your favourites so they always go first.

★ FEATURES
• Auto-claims the Channel Points bonus chest, in the farming tabs and (optionally) in your normal Twitch tabs
• Time-based schedules that can wrap past midnight, with an Always Active fallback
• Handles offline channels and raids: it joins the raid, stays if the raided channel is on your list, otherwise moves on after a minute
• 1% volume mode: the stream plays unmuted but quietly. Muted and "don't touch" are also available
• Forces 160p to save bandwidth
• Human-like random delays (1.5–4 s) before every click and channel switch
• Self-healing: frozen, crashed or discarded tabs are reloaded automatically, and a background tab whose stream won't start is shown for a moment, then you're returned to your tab
• Keeps your computer and its screen awake while a channel is being watched, and lets it sleep as usual after you press Stop
• Farming tabs are labelled with the channel and a numbered icon
• Optional scan of your Following › Live page
• Dashboard with current target, progress, rotation queue and an activity log of every claim
• Live timers: see how long each channel has been live. Streams that have been on for hours and still need your streak go next, so you catch them before they end
• Finishes the channel it's on before moving to one that just went live, so no watch time is wasted
• "When every streak is done": go back to your favourite channel at the top of your list, or stay put
• Today's streaks report: see which channels got their streak, the watch minutes and whether the chest was claimed. When Twitch shows its "N-stream streak reached!" popup, the real streak number appears there too
• Optional: share your streak milestones in chat (clicks Twitch's own "Share" button on that popup). Off by default
• Suggested channels: a small card with channels to discover. You add them yourself; nothing is watched automatically. Paid placements are marked "Sponsored", and you can hide the card in Settings

★ PRIVACY
No accounts, no analytics, no tracking. Everything is stored locally in your browser. The extension talks to twitch.tv and, while the Suggested channels card is on, downloads the public suggestions list from e-arena.gr. No personal data is sent.

Made by e-arena.gr. Not affiliated with, endorsed or sponsored by Twitch Interactive, Inc. "Twitch" is a trademark of Twitch Interactive, Inc.
```

**Category:** Lifestyle › Entertainment
**Language:** English

**Graphic assets** (all in `store/`):
| Field | File |
|---|---|
| Store icon (128×128) | `icons/icon128.png` (inside the zip; also upload it in the listing) |
| Screenshots (1280×800) | `screenshot-1-dashboard.png`, `screenshot-2-two-streams.png`, `screenshot-3-schedules.png`, `screenshot-4-settings.png`, `screenshot-5-streaks.png` |
| Small promo tile (440×280) | `promo-small-440x280.png` |

**Official URL / Homepage URL:** `https://e-arena.gr` (or the article URL once it's published)
**Support URL:** the e-arena.gr article or contact page

---

## Privacy practices tab

**Single purpose description:**
```
Helps users keep their Twitch watch streaks and collect Channel Points by automatically watching the Twitch channels they choose, on a schedule they set, in a background tab, and by claiming the Channel Points bonus when it appears.
```

**Permission justifications:**

`storage`
```
Saves the user's channel list, time schedules, settings and a local activity log so they persist between browser sessions. Nothing leaves the device.
```

`alarms`
```
Runs a check once per minute to see which scheduled channels are live, rotate to the next channel, and recover the watching tab if it has frozen, crashed or been discarded. Manifest V3 service workers are suspended between events, so alarms are the only reliable way to keep this schedule running.
```

`power`
```
Keeps the computer and its screen on while the extension is watching a channel the user chose. When the screen turns off, the browser does not start the next stream and the computer then goes to sleep, which stops the watching the user asked for. The request is released when the user presses Stop or when none of their channels are live.
```

`tabs`
```
Opens, navigates, reloads and closes the extension's own watching tabs (the rotating tab, the optional second rotating tab, and a short-lived background tab used to read the user's Following › Live page). It is also used to tell those tabs apart from the user's own Twitch tabs.
```

Host permission `https://www.twitch.tv/*`
```
The content script runs on Twitch pages to click the Channel Points bonus chest, set the player's quality and volume as configured, continue past content-warning overlays on channels the user chose, report whether the stream is playing, and read the list of live channels from the user's Following page.
```

Host permission `https://gql.twitch.tv/*`
```
Checks whether the user's chosen channels are currently live (one request per minute containing only those channel names), so the extension knows which channel to switch to.
```

Host permission `https://e-arena.gr/*`
```
Downloads the public "Suggested channels" list (a JSON file at e-arena.gr/streak-keeper/promos.json) about every 6 hours, only while the user has the suggestions card turned on. The request sends no user data. The list is shown as text in the popup; it contains no code and is never used to watch channels automatically.
```

**Are you using remote code?** No, I am not using remote code.

**Data usage.** Tick **none** of the data categories. The extension does not collect or transmit user data. Settings and the activity log stay in `chrome.storage.local`. Followed-channel names read from the Following page are kept locally and never sent anywhere.

Tick all three certifications:
- I do not sell or transfer user data to third parties, outside of the approved use cases
- I do not use or transfer user data for purposes that are unrelated to my item's single purpose
- I do not use or transfer user data to determine creditworthiness or for lending purposes

**Privacy policy URL:** where you publish `store/privacy-policy.html` on e-arena.gr, for example `https://e-arena.gr/streak-keeper-privacy`

---

## Distribution tab
- **Visibility:** Public (or Unlisted if you only want people with the link, e.g. readers of the article)
- **Regions:** All regions

## Test instructions (for the reviewer)
```
1. Log in to twitch.tv in the browser.
2. Open the extension popup › Channels, add one or two channels that are currently live (any channel on twitch.tv/directory works) and leave them on "Always Active".
3. Dashboard › Start. A pinned background tab opens and goes to the first live channel; the dashboard shows "Watching for Bonus".
4. Optional: Settings › tick "Use 2 farming tabs"; a second tab opens on another live channel and rotates too.
5. The bonus chest is claimed automatically when Twitch shows it (about every 15 minutes); the claim appears in "Recent activity".
No account or credentials for the extension itself are needed.
```
