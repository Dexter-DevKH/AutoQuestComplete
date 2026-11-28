> [!CAUTION]
> As of April 7th, 2026, Discord has expressed their intent to crack down on automating quest completion.
> Use this plugin at your own risk. You most likely **WILL** get flagged by doing so.

# AutoQuestComplete

A plugin for **BetterDiscord** and **Sunbird (Phoenix)** that automatically completes multiple Discord quests simultaneously once accepted.

## Supported Platforms & Quest Types

| Quest Task | BetterDiscord (`AutoQuestComplete.plugin.js`) | Sunbird (`AutoQuestComplete-Sunbird.js`) |
| :--- | :---: | :---: |
| Watch Video (`WATCH_VIDEO`) | ✅ | ✅ |
| Watch Video on Mobile (`WATCH_VIDEO_ON_MOBILE`) | ✅ | ✅ |
| Play Activity (`PLAY_ACTIVITY`) | ✅ | ✅ |
| Play on Desktop (`PLAY_ON_DESKTOP`) | ✅ | ❌ *(Desktop store patch required)* |
| Stream on Desktop (`STREAM_ON_DESKTOP`) | ✅ *(Auto-queued)* | ❌ *(Desktop store patch required)* |
| Console / Achievements | ❌ *(Manual)* | ❌ *(Manual)* |

---

## Installation

### BetterDiscord
1. Download `AutoQuestComplete.plugin.js`:
   - **Direct link:** [AutoQuestComplete.plugin.js](https://raw.githubusercontent.com/Dexter-DevKH/AutoQuestComplete/main/AutoQuestComplete.plugin.js) (press `Ctrl+S` / `Cmd+S` to save)
   - **Terminal:**
     ```bash
     curl -o AutoQuestComplete.plugin.js [https://raw.githubusercontent.com/Dexter-DevKH/AutoQuestComplete/main/AutoQuestComplete.plugin.js](https://raw.githubusercontent.com/Dexter-DevKH/AutoQuestComplete/main/AutoQuestComplete.plugin.js)
     ```
2. Move the file into your BetterDiscord `plugins` folder.
3. Enable **AutoQuestComplete** in **User Settings → Plugins**.

### Sunbird (Phoenix)
1. Download `AutoQuestComplete-Sunbird.js`:
   - **Direct link:** [AutoQuestComplete-Sunbird.js](https://raw.githubusercontent.com/Dexter-DevKH/AutoQuestComplete/main/AutoQuestComplete-Sunbird.js)
   - **Terminal:**
     ```bash
     curl -o AutoQuestComplete-Sunbird.js [https://raw.githubusercontent.com/Dexter-DevKH/AutoQuestComplete/main/AutoQuestComplete-Sunbird.js](https://raw.githubusercontent.com/Dexter-DevKH/AutoQuestComplete/main/AutoQuestComplete-Sunbird.js)
     ```
2. Open Discord → **User Settings → Sunbird** (or **Settings → Phoenix** on mobile).
3. Install the plugin from the downloaded `.js` file (or paste the raw GitHub URL) and toggle it **ON**.

---

## Usage

1. Open the Discord **Quests** menu and accept any supported quest(s).
2. The plugin automatically detects enrolled quests and completes them in the background.
   - **BetterDiscord:** Runs video, desktop game, and activity quests concurrently, queues multiple stream quests automatically, and supports new-quest notifications & reward filters in plugin settings.
   - **Sunbird:** Runs automatically once enabled, waits for Phoenix's API session to initialize, and advances eligible video and activity quests in the background. Configure sync interval and console logging under **User Settings → Sunbird → AutoQuestComplete**.

---

## Credits & License

- Originally based on [aamiaa/CompleteDiscordQuest](https://github.com/aamiaa/CompleteDiscordQuest), rewritten and expanded for BetterDiscord and Sunbird by [@Dexter-DevKH](https://github.com/Dexter-DevKH).
- Licensed under the [GPL-3.0 License](LICENSE).
