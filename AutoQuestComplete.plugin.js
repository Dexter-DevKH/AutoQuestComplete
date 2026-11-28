/**
 * @name AutoQuestComplete
 * @description Automatically completes multiple Discord quests simultaneously once accepted.
 * @version 1.0.4
 * @author @aamiaa & Dexter-DevKH
 * @authorLink https://github.com/Dexter-DevKH
 * @website https://github.com/Dexter-DevKH/AutoQuestComplete
 * @source https://raw.githubusercontent.com/Dexter-DevKH/AutoQuestComplete/main/AutoQuestComplete.plugin.js
 */

const { Webpack, UI, Logger, Data, Utils, Patcher, React } = BdApi;

const PLUGIN = {
    name: "AutoQuestComplete",
    version: "1.0.4",
    author: "Dexter-DevKH",
    repo: "https://github.com/Dexter-DevKH/AutoQuestComplete",
    rawUrl: "https://raw.githubusercontent.com/Dexter-DevKH/AutoQuestComplete/main/AutoQuestComplete.plugin.js",
    changelog: [
        {
            title: "v1.0.4",
            type: "added",
            items: [
                "Complete rewrite with modular architecture and BdApi.Patcher store hooks",
                "Run multiple video, desktop game, and activity quests concurrently",
                "Automatic FIFO queue for simultaneous desktop stream quests",
                "New settings: Progress Toasts toggle and Auto-Update checks",
                "Clean cancellation and store restoration when quests finish externally or plugin stops"
            ]
        }
    ]
};

const SUPPORTED_TASKS = [
    "WATCH_VIDEO",
    "WATCH_VIDEO_ON_MOBILE",
    "PLAY_ON_DESKTOP",
    "STREAM_ON_DESKTOP",
    "PLAY_ACTIVITY"
];

const TASK_LABELS = {
    WATCH_VIDEO: "Watch a video",
    WATCH_VIDEO_ON_MOBILE: "Watch a video (mobile)",
    PLAY_ON_DESKTOP: "Play the game",
    STREAM_ON_DESKTOP: "Stream the game",
    PLAY_ACTIVITY: "Play an activity",
    ACHIEVEMENT_IN_ACTIVITY: "Earn an achievement",
    PLAY_ON_PLAYSTATION: "Play on PlayStation",
    PLAY_ON_XBOX: "Play on Xbox"
};

const SETTINGS_SCHEMA = [
    {
        type: "switch",
        id: "showProgressToasts",
        name: "Show Progress Toasts",
        note: "Display toast updates on each progress tick (disable to reduce clutter during multi-quest runs).",
        value: true
    },
    {
        type: "switch",
        id: "enableNotify",
        name: "New Quest Notifications",
        note: "Show a notification whenever a new quest becomes available.",
        value: true
    },
    {
        type: "switch",
        id: "notifyUnsupported",
        name: "Notify For Unsupported Quests",
        note: "Also notify for console (PlayStation/Xbox) or achievement quests that require manual completion.",
        value: false
    },
    {
        type: "switch",
        id: "checkUpdates",
        name: "Check For Updates",
        note: "Automatically check GitHub for newer versions of this plugin on startup.",
        value: true
    },
    {
        type: "category",
        id: "notifyRewardTypes",
        name: "Notification Reward Filters",
        collapsible: true,
        shown: false,
        settings: [
            { type: "switch", id: "reward_4", name: "Orbs", note: "Notify for quests rewarding Discord Orbs.", value: true },
            { type: "switch", id: "reward_1", name: "Redeemable Code", note: "Notify for quests rewarding an in-game code.", value: true },
            { type: "switch", id: "reward_2", name: "In-Game Reward", note: "Notify for quests rewarding a direct in-game item.", value: true },
            { type: "switch", id: "reward_3", name: "Collectible", note: "Notify for quests rewarding a Discord collectible.", value: true },
            { type: "switch", id: "reward_5", name: "Nitro Trial", note: "Notify for quests rewarding a free Nitro trial.", value: true }
        ]
    }
];

/* -------------------------------------------------------------------------- */
/*                                 Utilities                                  */
/* -------------------------------------------------------------------------- */

const DiscordModules = {
    get QuestStore() { return Webpack.Stores.QuestStore; },
    get RunningGameStore() { return Webpack.Stores.RunningGameStore; },
    get ApplicationStreamingStore() { return Webpack.Stores.ApplicationStreamingStore; },
    get ChannelStore() { return Webpack.Stores.ChannelStore; },
    get GuildChannelStore() { return Webpack.Stores.GuildChannelStore; },
    get FluxDispatcher() {
        return Webpack.getByKeys("dispatch", "subscribe", "register", { searchExports: true });
    },
    get Api() {
        const mod = Webpack.getModule(m => m?.Bo?.get && m?.Bo?.post);
        if (mod?.Bo) return mod.Bo;
        return Webpack.getByKeys("get", "post", "put", "patch", "del", { searchExports: true });
    },
    get Router() {
        return Webpack.getModule(m => m?.transitionTo && m?.replaceWith && m?.getHistory, { searchExports: true });
    }
};

const QuestUtils = {
    getTasks(quest) {
        return (quest?.config?.taskConfigV2 ?? quest?.config?.taskConfig)?.tasks ?? {};
    },

    getTaskName(quest) {
        const tasks = this.getTasks(quest);
        return [...SUPPORTED_TASKS, "ACHIEVEMENT_IN_ACTIVITY"].find(name => tasks[name] != null) ?? null;
    },

    isSupported(quest) {
        const tasks = this.getTasks(quest);
        return SUPPORTED_TASKS.some(name => tasks[name] != null);
    },

    isExpired(quest) {
        const expiresAt = new Date(quest?.config?.expiresAt).getTime();
        return !Number.isFinite(expiresAt) || expiresAt <= Date.now();
    },

    isEnrolled(quest) {
        return Boolean(quest?.userStatus?.enrolledAt);
    },

    isCompleted(quest) {
        return Boolean(quest?.userStatus?.completedAt);
    },

    getName(quest) {
        return quest?.config?.messages?.questName ?? quest?.config?.messages?.gameTitle ?? "Unknown Quest";
    },

    getAppId(quest) {
        if (quest?.config?.application?.id) return quest.config.application.id;
        for (const task of Object.values(this.getTasks(quest))) {
            if (task?.applications?.[0]?.id) return task.applications[0].id;
        }
        return null;
    },

    getRewards(quest) {
        return quest?.config?.rewardsConfig?.rewards ?? [];
    },

    getRewardText(quest) {
        const parts = this.getRewards(quest).map(reward => {
            if (typeof reward?.orbQuantity === "number" && reward.orbQuantity > 0) {
                return reward.premiumOrbQuantity && reward.premiumOrbQuantity !== reward.orbQuantity
                    ? `${reward.orbQuantity} Orbs (${reward.premiumOrbQuantity} with Nitro)`
                    : `${reward.orbQuantity} Orbs`;
            }
            return reward?.messages?.name;
        }).filter(Boolean);
        return parts.length ? parts.join(", ") : null;
    },

    getTaskSummary(quest) {
        const tasks = this.getTasks(quest);
        const taskKey = Object.keys(TASK_LABELS).find(k => tasks[k] != null);
        if (!taskKey) return null;
        const seconds = tasks[taskKey]?.target ?? 0;
        if (!seconds) return TASK_LABELS[taskKey];
        const duration = seconds >= 60 ? `${Math.round(seconds / 60)} min` : `${seconds} sec`;
        return `${TASK_LABELS[taskKey]} (~${duration})`;
    },

    getIconUrl(quest) {
        const assets = quest?.config?.assets ?? {};
        const file = assets.gameTileLight || assets.gameTileDark || assets.logotypeLight;
        return file ? `https://cdn.discordapp.com/${file}` : null;
    },

    formatTimeRemaining(dateStr) {
        const ms = new Date(dateStr).getTime() - Date.now();
        if (!Number.isFinite(ms) || ms <= 0) return null;
        const minutes = Math.floor(ms / 60000);
        const days = Math.floor(minutes / 1440);
        const hours = Math.floor((minutes % 1440) / 60);
        if (days > 0) return `${days}d ${hours}h`;
        if (hours > 0) return `${hours}h ${minutes % 60}m`;
        return `${minutes}m`;
    }
};

function createCancelToken() {
    let cancelled = false;
    const listeners = new Set();
    return {
        get isCancelled() { return cancelled; },
        cancel() {
            if (cancelled) return;
            cancelled = true;
            for (const fn of listeners) {
                try { fn(); } catch (_) { /* ignore */ }
            }
            listeners.clear();
        },
        onCancel(fn) {
            if (cancelled) {
                fn();
                return () => {};
            }
            listeners.add(fn);
            return () => listeners.delete(fn);
        },
        sleep(ms) {
            if (cancelled) return Promise.resolve(false);
            return new Promise(resolve => {
                const timer = setTimeout(() => {
                    off();
                    resolve(true);
                }, ms);
                const off = this.onCancel(() => {
                    clearTimeout(timer);
                    resolve(false);
                });
            });
        }
    };
}

/* -------------------------------------------------------------------------- */
/*                                SpoofManager                                */
/* -------------------------------------------------------------------------- */

class SpoofManager {
    constructor() {
        this._fakeGames = new Map(); // questId -> fakeGame
        this._activeStreamMeta = null;
        this._patchedGames = false;
        this._patchedStream = false;
    }

    generatePid() {
        const used = new Set([...this._fakeGames.values()].map(g => g.pid));
        let pid;
        do {
            pid = Math.floor(Math.random() * 30000) + 1000;
        } while (used.has(pid));
        return pid;
    }

    _ensureGamePatches() {
        if (this._patchedGames) return;
        const store = DiscordModules.RunningGameStore;
        if (!store) return;

        Patcher.after(PLUGIN.name, store, "getRunningGames", (_this, _args, res) => {
            if (this._fakeGames.size === 0) return res;
            const real = Array.isArray(res) ? res : [];
            const fakeList = [...this._fakeGames.values()];
            const fakeIds = new Set(fakeList.map(g => g.id));
            return [...real.filter(g => !fakeIds.has(g.id)), ...fakeList];
        });

        Patcher.instead(PLUGIN.name, store, "getGameForPID", (_this, args, original) => {
            const targetPid = args[0];
            for (const game of this._fakeGames.values()) {
                if (game.pid === targetPid) return game;
            }
            return original(...args);
        });

        this._patchedGames = true;
    }

    addFakeGame(questId, fakeGame) {
        this._ensureGamePatches();
        this._fakeGames.set(questId, fakeGame);

        const store = DiscordModules.RunningGameStore;
        const dispatcher = DiscordModules.FluxDispatcher;
        dispatcher?.dispatch({
            type: "RUNNING_GAMES_CHANGE",
            removed: [],
            added: [fakeGame],
            games: store?.getRunningGames?.() ?? [...this._fakeGames.values()]
        });
    }

    removeFakeGame(questId) {
        const fakeGame = this._fakeGames.get(questId);
        if (!fakeGame) return;

        this._fakeGames.delete(questId);
        const store = DiscordModules.RunningGameStore;
        const dispatcher = DiscordModules.FluxDispatcher;
        dispatcher?.dispatch({
            type: "RUNNING_GAMES_CHANGE",
            removed: [fakeGame],
            added: [],
            games: store?.getRunningGames?.() ?? []
        });
    }

    setStreamMeta(meta) {
        if (!this._patchedStream) {
            const store = DiscordModules.ApplicationStreamingStore;
            if (store) {
                Patcher.instead(PLUGIN.name, store, "getStreamerActiveStreamMetadata", (_this, args, original) => {
                    return this._activeStreamMeta ?? original(...args);
                });
                this._patchedStream = true;
            }
        }
        this._activeStreamMeta = meta;
    }

    clearStreamMeta() {
        this._activeStreamMeta = null;
    }

    resetAll() {
        const removed = [...this._fakeGames.values()];
        this._fakeGames.clear();
        this._activeStreamMeta = null;

        Patcher.unpatchAll(PLUGIN.name);
        this._patchedGames = false;
        this._patchedStream = false;

        if (removed.length) {
            const store = DiscordModules.RunningGameStore;
            const dispatcher = DiscordModules.FluxDispatcher;
            dispatcher?.dispatch({
                type: "RUNNING_GAMES_CHANGE",
                removed,
                added: [],
                games: store?.getRunningGames?.() ?? []
            });
        }
    }
}

/* -------------------------------------------------------------------------- */
/*                            NotificationService                             */
/* -------------------------------------------------------------------------- */

class NotificationService {
    constructor(getSettings) {
        this._getSettings = getSettings;
        this._notifiedIds = new Set();
        this._reminders = new Map(); // questId -> timeoutId
    }

    clearAll() {
        for (const timeout of this._reminders.values()) clearTimeout(timeout);
        this._reminders.clear();
        this._notifiedIds.clear();
    }

    clearForQuest(questId) {
        const timeout = this._reminders.get(questId);
        if (timeout) {
            clearTimeout(timeout);
            this._reminders.delete(questId);
        }
        this._notifiedIds.delete(questId);
    }

    shouldNotifyRewards(quest) {
        const settings = this._getSettings();
        const rewards = QuestUtils.getRewards(quest);
        if (!rewards.length) return true;
        return rewards.some(r => settings[`reward_${r?.type}`] !== false);
    }

    scanForNewQuests(questsIterable) {
        const settings = this._getSettings();
        if (!settings.enableNotify) return;

        for (const quest of questsIterable) {
            if (QuestUtils.isEnrolled(quest) || QuestUtils.isCompleted(quest) || QuestUtils.isExpired(quest)) continue;
            if (this._notifiedIds.has(quest.id)) continue;
            if (!this.shouldNotifyRewards(quest)) continue;

            if (!settings.notifyUnsupported && !QuestUtils.isSupported(quest)) {
                this._notifiedIds.add(quest.id);
                Logger.info(PLUGIN.name, `Skipping notification for unsupported quest "${QuestUtils.getName(quest)}".`);
                continue;
            }

            this._notifiedIds.add(quest.id);
            this.showQuestNotification(quest);
        }
    }

    _buildIcon(quest) {
        const url = QuestUtils.getIconUrl(quest);
        if (!url || !React) return undefined;
        return () => React.createElement("img", {
            src: url,
            width: 36,
            height: 36,
            style: { borderRadius: "8px", objectFit: "cover" },
            onError: e => { e.currentTarget.style.display = "none"; }
        });
    }

    _buildContent(quest) {
        const name = QuestUtils.getName(quest);
        const intro = QuestUtils.isSupported(quest)
            ? `Accept "${name}" to auto-complete it.`
            : `"${name}" requires manual completion (unsupported task type).`;

        const reward = QuestUtils.getRewardText(quest);
        const task = QuestUtils.getTaskSummary(quest);
        const publisher = quest?.config?.messages?.gamePublisher;
        const expiresIn = QuestUtils.formatTimeRemaining(quest?.config?.expiresAt);

        if (!React) {
            return [
                intro,
                reward && `Reward: ${reward}`,
                task && `Task: ${task}`,
                publisher && `Publisher: ${publisher}`,
                expiresIn && `Expires in ${expiresIn}`
            ].filter(Boolean).join(" • ");
        }

        const e = React.createElement;
        const row = (label, value) => value
            ? e("div", { style: { opacity: 0.95 } }, e("strong", null, `${label}: `), value)
            : null;

        return e("div", { style: { display: "flex", flexDirection: "column", gap: "3px" } },
            e("div", { style: { marginBottom: "2px" } }, intro),
            row("Reward", reward),
            row("Task", task),
            row("Publisher", publisher),
            row("Expires in", expiresIn)
        );
    }

    async openQuestsPage() {
        try {
            const link = document.querySelector('a[href="/quest-home"]');
            if (link) {
                link.click();
                await new Promise(r => setTimeout(r, 300));
                if (location.pathname.startsWith("/quest")) return;
            }
            const router = DiscordModules.Router;
            if (router?.transitionTo) {
                router.transitionTo("/quest-home");
                return;
            }
            window.history.pushState({}, "", "/quest-home");
            window.dispatchEvent(new PopStateEvent("popstate"));
        } catch (err) {
            Logger.error(PLUGIN.name, "Failed to open Quests page:", err);
        }
    }

    focusQuestTile(questId) {
        const tileId = `quest-tile-${questId}`;
        let attempts = 0;

        const tryFocus = () => {
            const el = document.getElementById(tileId);
            if (!el) {
                if (attempts++ < 40) setTimeout(tryFocus, 250);
                return;
            }

            el.scrollIntoView({ behavior: "smooth", block: "center", inline: "nearest" });
            el.setAttribute("tabindex", "-1");
            el.focus({ preventScroll: true });

            const prev = {
                outline: el.style.outline,
                outlineOffset: el.style.outlineOffset,
                boxShadow: el.style.boxShadow,
                transition: el.style.transition
            };

            el.style.transition = "box-shadow 180ms ease, outline 180ms ease";
            el.style.outline = "3px solid rgba(88, 101, 242, 0.95)";
            el.style.outlineOffset = "6px";
            el.style.boxShadow = "0 0 0 8px rgba(88, 101, 242, 0.2)";

            setTimeout(() => {
                if (!el.isConnected) return;
                Object.assign(el.style, prev);
            }, 5000);
        };

        setTimeout(tryFocus, 250);
    }

    showQuestNotification(quest, isReminder = false) {
        if (!quest) return;
        UI.showNotification({
            title: isReminder ? "Reminder: Quest Available" : "New Quest Available",
            content: this._buildContent(quest),
            icon: this._buildIcon(quest),
            type: "info",
            duration: 5 * 60 * 1000,
            actions: [
                {
                    label: "Go to Quests",
                    onClick: async () => {
                        await this.openQuestsPage();
                        this.focusQuestTile(quest.id);
                    }
                },
                {
                    label: "Remind Me Later",
                    onClick: () => {
                        const existing = this._reminders.get(quest.id);
                        if (existing) clearTimeout(existing);
                        const timer = setTimeout(() => {
                            this._reminders.delete(quest.id);
                            this.showQuestNotification(quest, true);
                        }, 60 * 60 * 1000);
                        this._reminders.set(quest.id, timer);
                    }
                }
            ]
        });
    }
}

/* -------------------------------------------------------------------------- */
/*                                QuestRunner                                 */
/* -------------------------------------------------------------------------- */

class QuestRunner {
    constructor({ spoofManager, notifier, getSettings, isUnsupported, markUnsupported }) {
        this._spoof = spoofManager;
        this._notifier = notifier;
        this._getSettings = getSettings;
        this._isUnsupported = isUnsupported;
        this._markUnsupported = markUnsupported;

        this._active = new Map(); // questId -> { token, taskName, questName }
        this._activeStreamId = null;
        this._streamQueue = []; // questId[]
    }

    get activeCount() {
        return this._active.size;
    }

    isTracking(questId) {
        return this._active.has(questId) || this._streamQueue.includes(questId);
    }

    stopAll() {
        for (const entry of [...this._active.values()]) {
            entry.token.cancel();
        }
        this._active.clear();
        this._activeStreamId = null;
        this._streamQueue = [];
        this._spoof.resetAll();
    }

    syncWithStore(questsMap) {
        if (!questsMap) return;

        // Cancel any running quest that has completed externally or expired
        for (const [questId, entry] of [...this._active.entries()]) {
            const latest = questsMap.get(questId);
            if (!latest || QuestUtils.isCompleted(latest) || QuestUtils.isExpired(latest)) {
                Logger.info(PLUGIN.name, `Stopping "${entry.questName}" (completed or expired).`);
                entry.token.cancel();
            }
        }

        // Launch all eligible enrolled quests concurrently
        for (const quest of questsMap.values()) {
            if (this.isTracking(quest.id)) continue;
            if (this._isUnsupported(quest.id)) continue;
            if (!QuestUtils.isEnrolled(quest) || QuestUtils.isCompleted(quest) || QuestUtils.isExpired(quest)) continue;
            this.startQuest(quest);
        }
    }

    startQuest(quest) {
        if (!quest || this._active.has(quest.id)) return;

        const questId = quest.id;
        const questName = QuestUtils.getName(quest);
        const taskName = QuestUtils.getTaskName(quest);

        this._notifier.clearForQuest(questId);

        if (!taskName) {
            if (!this._isUnsupported(questId)) {
                this._markUnsupported(quest);
                Logger.info(PLUGIN.name, `Skipping unsupported quest "${questName}".`);
                UI.showToast(`Skipping unsupported quest: ${questName}`, { type: "warning" });
            }
            return;
        }

        if (taskName === "ACHIEVEMENT_IN_ACTIVITY") {
            this._handleAchievementQuest(quest, questName, taskName);
            return;
        }

        const tasks = QuestUtils.getTasks(quest);
        const secondsNeeded = tasks[taskName]?.target ?? 0;
        const secondsDone = quest.userStatus?.progress?.[taskName]?.value ?? 0;

        UI.showToast(`Starting quest: ${questName}`, { type: "info" });

        try {
            switch (taskName) {
                case "WATCH_VIDEO":
                case "WATCH_VIDEO_ON_MOBILE":
                    this._runVideoTask(quest, questName, taskName, secondsNeeded, secondsDone);
                    break;
                case "PLAY_ON_DESKTOP":
                    this._runDesktopGameTask(quest, questName, secondsNeeded, secondsDone);
                    break;
                case "STREAM_ON_DESKTOP":
                    this._runStreamTask(quest, questName, secondsNeeded, secondsDone);
                    break;
                case "PLAY_ACTIVITY":
                    this._runActivityTask(quest, questName, secondsNeeded);
                    break;
            }
        } catch (err) {
            this._active.delete(questId);
            this._reportError(questName, err);
        }
    }

    _toastProgress(questName, progress, target) {
        Logger.info(PLUGIN.name, `[${questName}] Progress: ${progress}/${target}s`);
        if (this._getSettings().showProgressToasts) {
            UI.showToast(`${questName}: ${progress}/${target}s`, { type: "info" });
        }
    }

    _runVideoTask(quest, questName, taskName, secondsNeeded, initialDone) {
        const api = DiscordModules.Api;
        if (!api) throw new Error("Discord API module could not be resolved.");

        const token = createCancelToken();
        const speed = 7;
        let secondsDone = initialDone;

        this._active.set(quest.id, { token, taskName, questName });
        token.onCancel(() => this._active.delete(quest.id));

        const estSeconds = Math.ceil(Math.max(0, secondsNeeded - secondsDone));
        Logger.info(PLUGIN.name, `Spoofing video for "${questName}" (~${estSeconds}s remaining).`);

        (async () => {
            let isFinished = false;
            try {
                while (!token.isCancelled && secondsDone < secondsNeeded) {
                    const step = Math.min(speed, secondsNeeded - secondsDone);
                    const ok = await token.sleep(step * 1000);
                    if (!ok || token.isCancelled) return;

                    const nextTimestamp = secondsDone + step;
                    const response = await api.post({
                        url: `/quests/${quest.id}/video-progress`,
                        body: { timestamp: Math.min(secondsNeeded, nextTimestamp + Math.random()) }
                    });

                    isFinished = response?.body?.completed_at != null;
                    secondsDone = Math.min(secondsNeeded, nextTimestamp);
                    this._toastProgress(questName, Math.floor(secondsDone), secondsNeeded);

                    if (isFinished || secondsDone >= secondsNeeded) break;
                }

                if (!token.isCancelled && !isFinished) {
                    await api.post({
                        url: `/quests/${quest.id}/video-progress`,
                        body: { timestamp: secondsNeeded }
                    });
                }

                if (!token.isCancelled) {
                    Logger.info(PLUGIN.name, `Quest completed: ${questName}`);
                    UI.showToast(`Quest completed: ${questName}`, { type: "success" });
                }
            } catch (err) {
                if (!token.isCancelled) this._reportError(questName, err);
            } finally {
                token.cancel();
            }
        })();
    }

    _runDesktopGameTask(quest, questName, secondsNeeded, secondsDone) {
        const api = DiscordModules.Api;
        const dispatcher = DiscordModules.FluxDispatcher;
        const appId = QuestUtils.getAppId(quest);

        if (!api || !dispatcher) throw new Error("Required Discord modules could not be resolved.");
        if (!appId) {
            Logger.error(PLUGIN.name, `Missing application ID for "${questName}".`);
            UI.showToast(`Missing application ID for "${questName}".`, { type: "error" });
            return;
        }

        const token = createCancelToken();
        const pid = this._spoof.generatePid();
        let heartbeatHandler = null;

        this._active.set(quest.id, { token, taskName: "PLAY_ON_DESKTOP", questName });
        token.onCancel(() => {
            if (heartbeatHandler) {
                dispatcher.unsubscribe("QUESTS_SEND_HEARTBEAT_SUCCESS", heartbeatHandler);
                heartbeatHandler = null;
            }
            this._spoof.removeFakeGame(quest.id);
            this._active.delete(quest.id);
        });

        api.get({ url: `/applications/public?application_ids=${appId}` }).then(res => {
            if (token.isCancelled) return;

            const appData = res?.body?.[0];
            if (!appData) throw new Error(`Application data not found for ID ${appId}.`);

            const exeName = appData.executables?.find(x => x.os === "win32")?.name?.replace(">", "")
                ?? appData.name.replace(/[\/\\:*?"<>|]/g, "");

            const fakeGame = {
                cmdLine: `C:\\Program Files\\${appData.name}\\${exeName}`,
                exeName,
                exePath: `c:/program files/${appData.name.toLowerCase()}/${exeName}`,
                hidden: false,
                isLauncher: false,
                id: appId,
                name: appData.name,
                pid,
                pidPath: [pid],
                processName: appData.name,
                start: Date.now()
            };

            this._spoof.addFakeGame(quest.id, fakeGame);

            heartbeatHandler = data => {
                if (token.isCancelled) return;
                const eventQuestId = data?.questId ?? data?.userStatus?.questId ?? data?.userStatus?.quest_id;
                if (eventQuestId && eventQuestId !== quest.id) return;

                const raw = quest.config.configVersion === 1
                    ? data?.userStatus?.streamProgressSeconds
                    : data?.userStatus?.progress?.PLAY_ON_DESKTOP?.value;
                if (typeof raw !== "number") return;

                const progress = Math.floor(raw);
                this._toastProgress(questName, progress, secondsNeeded);

                if (progress >= secondsNeeded || data?.userStatus?.completedAt) {
                    Logger.info(PLUGIN.name, `Quest completed: ${questName}`);
                    UI.showToast(`Quest completed: ${questName}`, { type: "success" });
                    token.cancel();
                }
            };

            dispatcher.subscribe("QUESTS_SEND_HEARTBEAT_SUCCESS", heartbeatHandler);

            const minsLeft = Math.ceil(Math.max(0, secondsNeeded - secondsDone) / 60);
            Logger.info(PLUGIN.name, `Spoofing desktop game "${appData.name}" for "${questName}" (~${minsLeft} min).`);
            UI.showToast(`Spoofing ${questName} (~${minsLeft} min remaining)`, { type: "info" });
        }).catch(err => {
            const wasCancelled = token.isCancelled;
            token.cancel();
            if (!wasCancelled) this._reportError(questName, err);
        });
    }

    _runStreamTask(quest, questName, secondsNeeded, secondsDone) {
        const dispatcher = DiscordModules.FluxDispatcher;
        const appId = QuestUtils.getAppId(quest);

        if (!dispatcher) throw new Error("FluxDispatcher could not be resolved.");
        if (!appId) {
            Logger.error(PLUGIN.name, `Missing application ID for "${questName}".`);
            UI.showToast(`Missing application ID for "${questName}".`, { type: "error" });
            return;
        }

        // Only one stream metadata can be spoofed at once; queue additional stream quests
        if (this._activeStreamId && this._activeStreamId !== quest.id) {
            if (!this._streamQueue.includes(quest.id)) {
                this._streamQueue.push(quest.id);
                Logger.info(PLUGIN.name, `Queued stream quest "${questName}" behind active stream.`);
                UI.showToast(`Queued stream quest: ${questName}`, { type: "info" });
            }
            return;
        }

        const token = createCancelToken();
        const pid = this._spoof.generatePid();
        let shouldAdvanceQueue = false;

        this._activeStreamId = quest.id;
        this._spoof.setStreamMeta({ id: appId, pid, sourceName: null });

        const heartbeatHandler = data => {
            if (token.isCancelled) return;
            const eventQuestId = data?.questId ?? data?.userStatus?.questId ?? data?.userStatus?.quest_id;
            if (eventQuestId && eventQuestId !== quest.id) return;

            const raw = quest.config.configVersion === 1
                ? data?.userStatus?.streamProgressSeconds
                : data?.userStatus?.progress?.STREAM_ON_DESKTOP?.value;
            if (typeof raw !== "number") return;

            const progress = Math.floor(raw);
            this._toastProgress(questName, progress, secondsNeeded);

            if (progress >= secondsNeeded || data?.userStatus?.completedAt) {
                Logger.info(PLUGIN.name, `Quest completed: ${questName}`);
                UI.showToast(`Quest completed: ${questName}`, { type: "success" });
                shouldAdvanceQueue = true;
                token.cancel();
            }
        };

        this._active.set(quest.id, { token, taskName: "STREAM_ON_DESKTOP", questName });
        token.onCancel(() => {
            dispatcher.unsubscribe("QUESTS_SEND_HEARTBEAT_SUCCESS", heartbeatHandler);
            if (this._activeStreamId === quest.id) {
                this._spoof.clearStreamMeta();
                this._activeStreamId = null;
            }
            this._active.delete(quest.id);
            if (shouldAdvanceQueue) this._dequeueNextStream();
        });

        dispatcher.subscribe("QUESTS_SEND_HEARTBEAT_SUCCESS", heartbeatHandler);

        const minsLeft = Math.ceil(Math.max(0, secondsNeeded - secondsDone) / 60);
        Logger.info(PLUGIN.name, `Spoofing stream for "${questName}" (~${minsLeft} min; requires 1+ viewer in VC).`);
        UI.showToast(`Spoofing stream for ${questName} (~${minsLeft} min; need 1+ VC peer)`, { type: "info" });
    }

    _dequeueNextStream() {
        if (this._activeStreamId) return;
        const questsMap = DiscordModules.QuestStore?.quests;
        if (!questsMap) return;

        while (this._streamQueue.length > 0) {
            const nextId = this._streamQueue.shift();
            const quest = questsMap.get(nextId);
            if (
                quest &&
                !this._active.has(nextId) &&
                !this._isUnsupported(nextId) &&
                QuestUtils.isEnrolled(quest) &&
                !QuestUtils.isCompleted(quest) &&
                !QuestUtils.isExpired(quest)
            ) {
                this.startQuest(quest);
                return;
            }
        }
    }

    _runActivityTask(quest, questName, secondsNeeded) {
        const api = DiscordModules.Api;
        if (!api) throw new Error("Discord API module could not be resolved.");

        const channelId =
            DiscordModules.ChannelStore?.getSortedPrivateChannels?.()?.[0]?.id ||
            Object.values(DiscordModules.GuildChannelStore?.getAllGuilds?.() ?? {})
                .find(g => g?.VOCAL?.length > 0)?.VOCAL?.[0]?.channel?.id;

        if (!channelId) {
            Logger.error(PLUGIN.name, `Could not find a DM or voice channel for activity quest "${questName}".`);
            UI.showToast(`No DM/VC channel found for "${questName}".`, { type: "error" });
            return;
        }

        const streamKey = `call:${channelId}:1`;
        const token = createCancelToken();

        this._active.set(quest.id, { token, taskName: "PLAY_ACTIVITY", questName });
        token.onCancel(() => this._active.delete(quest.id));

        (async () => {
            try {
                Logger.info(PLUGIN.name, `Running activity heartbeats for "${questName}".`);

                while (!token.isCancelled) {
                    const res = await api.post({
                        url: `/quests/${quest.id}/heartbeat`,
                        body: { stream_key: streamKey, terminal: false }
                    });

                    const progress = Math.floor(res?.body?.progress?.PLAY_ACTIVITY?.value ?? 0);
                    this._toastProgress(questName, progress, secondsNeeded);

                    if (progress >= secondsNeeded || res?.body?.completed_at != null) {
                        await api.post({
                            url: `/quests/${quest.id}/heartbeat`,
                            body: { stream_key: streamKey, terminal: true }
                        });
                        break;
                    }

                    const ok = await token.sleep(20000);
                    if (!ok) return;
                }

                if (!token.isCancelled) {
                    Logger.info(PLUGIN.name, `Quest completed: ${questName}`);
                    UI.showToast(`Quest completed: ${questName}`, { type: "success" });
                }
            } catch (err) {
                if (!token.isCancelled) this._reportError(questName, err);
            } finally {
                token.cancel();
            }
        })();
    }

    _handleAchievementQuest(quest, questName, taskName) {
        if (this._isUnsupported(quest.id)) return;
        this._markUnsupported(quest);

        UI.showConfirmationModal(
            "Unsupported Quest Task",
            [
                `The quest "${questName}" uses "${taskName}", which is verified server-side.`,
                "AutoQuestComplete cannot automate this quest type. **Please complete it manually.**"
            ],
            {
                confirmText: "Go to Quest",
                onConfirm: async () => {
                    await new Promise(resolve => {
                        const started = Date.now();
                        const waitClose = () => {
                            if (!document.querySelector('[role="dialog"]') || Date.now() - started > 3000) return resolve();
                            setTimeout(waitClose, 100);
                        };
                        waitClose();
                    });
                    await this._notifier.openQuestsPage();
                    this._notifier.focusQuestTile(quest.id);
                }
            }
        );
    }

    _reportError(questName, err) {
        Logger.error(PLUGIN.name, `Error on quest "${questName}":`, err);
        UI.showConfirmationModal(
            "AutoQuestComplete Error",
            [
                `An error occurred while running "${questName}":`,
                `${err?.message ?? String(err)}`,
                "You can open an issue on GitHub with the stack trace attached."
            ],
            {
                confirmText: "Report Issue",
                onConfirm: () => {
                    const title = encodeURIComponent(`Error completing quest: ${questName}`);
                    const body = encodeURIComponent(
                        `**Plugin Version:** ${PLUGIN.version}\n**Quest Name:** ${questName}\n**Error:** ${err?.message ?? err}\n**Stack Trace:**\n\`\`\`\n${err?.stack ?? "N/A"}\n\`\`\``
                    );
                    open(`${PLUGIN.repo}/issues/new?title=${title}&body=${body}`);
                }
            }
        );
    }
}

/* -------------------------------------------------------------------------- */
/*                               PluginUpdater                                */
/* -------------------------------------------------------------------------- */

const PluginUpdater = {
    parseMeta(source) {
        const meta = {};
        const regex = /@([a-zA-Z]+)\s+(.+)/g;
        let match;
        while ((match = regex.exec(source)) !== null) {
            meta[match[1]] = match[2].trim();
        }
        return meta;
    },

    async check() {
        try {
            const res = await fetch(PLUGIN.rawUrl, { headers: { "User-Agent": "BetterDiscord" } });
            if (!res.ok) return;

            const remoteSource = await res.text();
            const remoteMeta = this.parseMeta(remoteSource);
            if (!remoteMeta.version) return;

            if (typeof Utils?.semverCompare === "function" && Utils.semverCompare(PLUGIN.version, remoteMeta.version) > 0) {
                Logger.info(PLUGIN.name, `Update available: v${remoteMeta.version}`);
                UI.showNotification({
                    title: `${PLUGIN.name} Update Available`,
                    content: `Version ${remoteMeta.version} is available on GitHub.`,
                    type: "info",
                    duration: Infinity,
                    actions: [
                        {
                            label: "Update Now",
                            onClick: async () => {
                                try {
                                    const fs = require("fs");
                                    const path = require("path");
                                    const target = path.join(BdApi.Plugins.folder, `${PLUGIN.name}.plugin.js`);
                                    await fs.promises.writeFile(target, remoteSource, "utf8");

                                    const versionInfo = Data.load(PLUGIN.name, "versionInfo") || {};
                                    versionInfo.hasShownChangelog = false;
                                    Data.save(PLUGIN.name, "versionInfo", versionInfo);
                                    UI.showToast(`Updated ${PLUGIN.name} to v${remoteMeta.version}`, { type: "success" });
                                } catch (err) {
                                    Logger.error(PLUGIN.name, "Failed to write update:", err);
                                    UI.showToast("Failed to install update.", { type: "error" });
                                }
                            }
                        },
                        { label: "Later", onClick: () => {} }
                    ]
                });
            }
        } catch (err) {
            Logger.warn(PLUGIN.name, "Update check skipped:", err?.message ?? err);
        }
    }
};

/* -------------------------------------------------------------------------- */
/*                             Main Plugin Class                              */
/* -------------------------------------------------------------------------- */

class AutoQuestComplete {
    constructor() {
        this._settings = this._loadSettings();
        this._unsupportedMap = {};
        this._unsupportedSet = new Set();

        this._spoofManager = new SpoofManager();
        this._notifier = new NotificationService(() => this._settings);
        this._runner = new QuestRunner({
            spoofManager: this._spoofManager,
            notifier: this._notifier,
            getSettings: () => this._settings,
            isUnsupported: id => this._unsupportedSet.has(id),
            markUnsupported: quest => this._markUnsupported(quest)
        });

        this._boundOnStoreChange = this._onQuestStoreChange.bind(this);
        this._handleChangelogAndUpdates();
    }

    start() {
        this._settings = this._loadSettings();
        this._loadUnsupportedQuests();

        try {
            const store = DiscordModules.QuestStore;
            if (!store) {
                throw new Error("QuestStore is unavailable.");
            }

            store.addChangeListener?.(this._boundOnStoreChange);
            this._onQuestStoreChange();
            Logger.info(PLUGIN.name, `Started v${PLUGIN.version} (multi-quest mode enabled).`);
        } catch (err) {
            Logger.error(PLUGIN.name, "Failed to start:", err);
            UI.showToast(`Failed to start ${PLUGIN.name}`, { type: "error" });
        }
    }

    stop() {
        const store = DiscordModules.QuestStore;
        store?.removeChangeListener?.(this._boundOnStoreChange);

        this._runner.stopAll();
        this._notifier.clearAll();
        this._unsupportedSet.clear();
        Logger.info(PLUGIN.name, "Stopped and cleaned up all active quests.");
    }

    getSettingsPanel() {
        const syncSchema = items => items.map(item => {
            if (item.type === "category" && Array.isArray(item.settings)) {
                return { ...item, settings: syncSchema(item.settings) };
            }
            return { ...item, value: this._settings[item.id] };
        });

        return UI.buildSettingsPanel({
            settings: syncSchema(SETTINGS_SCHEMA),
            onChange: (_category, id, value) => {
                this._settings[id] = value;
                Data.save(PLUGIN.name, "settings", this._settings);
            }
        });
    }

    _onQuestStoreChange() {
        const questsMap = DiscordModules.QuestStore?.quests;
        if (!questsMap) return;

        this._notifier.scanForNewQuests(questsMap.values());
        this._runner.syncWithStore(questsMap);
    }

    _flattenDefaults(items = SETTINGS_SCHEMA) {
        const defaults = {};
        for (const item of items) {
            if (item.type === "category" && Array.isArray(item.settings)) {
                Object.assign(defaults, this._flattenDefaults(item.settings));
            } else {
                defaults[item.id] = item.value;
            }
        }
        return defaults;
    }

    _loadSettings() {
        const saved = Data.load(PLUGIN.name, "settings") || {};
        return Object.assign(this._flattenDefaults(), saved);
    }

    _loadUnsupportedQuests() {
        const stored = Data.load(PLUGIN.name, "unsupportedQuests") || {};
        const now = Date.now();
        this._unsupportedMap = {};
        this._unsupportedSet.clear();

        for (const [questId, expiresAt] of Object.entries(stored)) {
            if (typeof expiresAt !== "number" || expiresAt <= now) continue;
            this._unsupportedMap[questId] = expiresAt;
            this._unsupportedSet.add(questId);
        }

        Data.save(PLUGIN.name, "unsupportedQuests", this._unsupportedMap);
    }

    _markUnsupported(quest) {
        const expiresAt = new Date(quest?.config?.expiresAt).getTime();
        const fallbackExpiry = Date.now() + 7 * 24 * 60 * 60 * 1000;
        this._unsupportedSet.add(quest.id);
        this._unsupportedMap[quest.id] = Number.isFinite(expiresAt) ? expiresAt : fallbackExpiry;
        Data.save(PLUGIN.name, "unsupportedQuests", this._unsupportedMap);
    }

    _handleChangelogAndUpdates() {
        try {
            const saved = Data.load(PLUGIN.name, "versionInfo") || {};
            const info = {
                version: saved.version ?? null,
                hasShownChangelog: Boolean(saved.hasShownChangelog)
            };

            if (info.version !== PLUGIN.version) {
                info.version = PLUGIN.version;
                info.hasShownChangelog = false;
            }

            if (!info.hasShownChangelog) {
                UI.showChangelogModal({
                    title: `${PLUGIN.name} Changelog`,
                    subtitle: `v${PLUGIN.version} by ${PLUGIN.author}`,
                    changes: PLUGIN.changelog
                });
                info.hasShownChangelog = true;
            }

            Data.save(PLUGIN.name, "versionInfo", info);

            if (this._settings.checkUpdates) {
                PluginUpdater.check();
            }
        } catch (err) {
            Logger.error(PLUGIN.name, "Startup init error:", err);
        }
    }
}

module.exports = AutoQuestComplete;
