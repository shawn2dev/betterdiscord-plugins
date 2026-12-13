# betterdiscord-plugins

BetterDiscord plugins by Shawny.

## ShawnyHelper

Reduces AFK voice channel moves caused by Discord idle/AFK handling.

For shawnybot client-header testing, the plugin forwards interaction headers to the configured Worker endpoint. The bot attaches them as `client-headers.json` in its command log. Detected shawnybot HTTP commands wait up to three seconds for header ingestion before being sent; other requests remain immediate. Header ingestion failures do not prevent the command from being sent. Request headers can contain credentials, so keep the log channel restricted.

Right-click a text or announcement channel and select **Unfollow All Threads**, or select **Unfollow All Posts** on a forum channel, to unfollow its threads in bulk after confirmation. This closes followed threads in the sidebar without deleting or archiving them. Only followed threads available in the client's local stores are included. Requests run sequentially with a 1.5-second interval. Discord rate limits are retried using the server's retry delay, or exponential backoff if none is provided. After five unsuccessful retries for a thread, the batch stops; run it again later for the remaining threads. Other failures are reported. Disabling the plugin cancels pending waits and stops further requests.

**Install:** BetterDiscord → Plugins → Download → paste:

```
https://raw.githubusercontent.com/shawn2dev/betterdiscord-plugins/main/ShawnyHelper.plugin.js
```

Or clone this repo and copy `ShawnyHelper.plugin.js` into your BetterDiscord plugins folder.

Updates: BetterDiscord no longer uses `@updateUrl` for third-party plugins. ShawnyHelper checks GitHub on startup and prompts when a newer version is available.

## Macro

Schedule chat messages or slash commands to a specific guild/channel at set times (24-hour clock).

**Install:** BetterDiscord → Plugins → Download → paste:

```
https://raw.githubusercontent.com/shawn2dev/betterdiscord-plugins/main/Macro.plugin.js
```

**Features:**

- Run chat or `/slash` commands at a configured hour, minute, and second
- Target guild and channel IDs (or fill from the current channel)
- Repeat modes: once, daily, or every N hours
- Slash commands fire ~1–1.5s early (configurable ping lead) for bot timing
- Auto-updates from GitHub (same as ShawnyHelper)

## XpUserMenu

Adds experience add/remove submenus to the Discord user context menu. The default amount presets are 500, 1000, and 2000 XP; presets and localized command names can be edited in plugin settings.

**Install:** Copy `XpUserMenu.plugin.js` into your BetterDiscord plugins folder and enable it. The plugin checks for updates after startup and hourly, and applies newer versions automatically.

Commands are sent through Discord's internal interaction API, which is undocumented and may change without notice.
