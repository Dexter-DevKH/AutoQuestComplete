// @name AutoQuestComplete
// @description Automatically completes multiple Discord quests simultaneously once accepted (Sunbird port).
// @version 1.3.1
// @author @aamiaa & Dexter-DevKH
// @enabled true
// @permissions discord http gateway

const PLUGIN = {
  name: "AutoQuestComplete",
  version: "1.3.1",
  rawUrl: "https://raw.githubusercontent.com/Dexter-DevKH/AutoQuestComplete/main/AutoQuestComplete-Sunbird.js",
};

const STORAGE_UNSUPPORTED = "aqc_unsupported_quests";
const STORAGE_LAST_CHANNEL = "aqc_last_channel_id";
const STORAGE_LAST_VOICE = "aqc_last_voice_state";

const SUPPORTED_TASKS = [
  "WATCH_VIDEO",
  "WATCH_VIDEO_ON_MOBILE",
  "PLAY_ON_DESKTOP",
  "STREAM_ON_DESKTOP",
  "PLAY_ACTIVITY",
];

const TASK_LABELS = {
  WATCH_VIDEO: "Watch a video",
  WATCH_VIDEO_ON_MOBILE: "Watch a video (mobile)",
  PLAY_ON_DESKTOP: "Play the game",
  STREAM_ON_DESKTOP: "Stream the game",
  PLAY_ACTIVITY: "Play an activity",
  ACHIEVEMENT_IN_ACTIVITY: "Earn an achievement (server-side)",
  PLAY_ON_PLAYSTATION: "Play on PlayStation (console-only)",
  PLAY_ON_XBOX: "Play on Xbox (console-only)",
};

let unloaded = false;

/* -------------------------------------------------------------------------- */
/*                              Logging & Toasts                              */
/* -------------------------------------------------------------------------- */

const log = {
  info: (msg) => phoenix.log.info(msg),
  warn: (msg) => (phoenix.log.warn ?? phoenix.log.info)(`WARN: ${msg}`),
  error: (msg, err) =>
    (phoenix.log.error ?? phoenix.log.info)(
      `ERROR: ${msg}${err ? ` (${err?.message ?? err})` : ""}`
    ),
};

function toast(msg) {
  try {
    if (typeof phoenix.ui?.toast === "function") {
      phoenix.ui.toast(msg);
      return;
    }
    if (typeof phoenix.ui?.showToast === "function") {
      phoenix.ui.showToast(msg);
      return;
    }
  } catch (_) {}
  log.info(msg);
}

/* -------------------------------------------------------------------------- */
/*                                  Settings                                  */
/* -------------------------------------------------------------------------- */

const settings = phoenix.settings.define({
  pollIntervalSec: {
    type: "number",
    title: "Sync Interval (seconds)",
    description: "Minimum seconds between automatic quest syncs (minimum 30s).",
    default: 60,
  },
  showProgressToasts: {
    type: "switch",
    title: "Show Progress Toasts",
    description: "Display toast updates on each progress tick (disable to reduce clutter during multi-quest runs).",
    default: true,
  },
  enableNotify: {
    type: "switch",
    title: "New Quest Notifications",
    description: "Show a toast whenever a new unenrolled quest becomes available.",
    default: true,
  },
  notifyUnsupported: {
    type: "switch",
    title: "Notify For Unsupported Quests",
    description: "Also notify for console (PlayStation/Xbox) or achievement quests that require manual completion.",
    default: false,
  },
  checkUpdates: {
    type: "switch",
    title: "Check For Updates",
    description: "Automatically check GitHub for newer versions of this plugin on startup.",
    default: true,
  },
  reward_4: {
    type: "switch",
    title: "Filter: Orbs",
    description: "Notify for quests rewarding Discord Orbs.",
    default: true,
  },
  reward_1: {
    type: "switch",
    title: "Filter: Redeemable Code",
    description: "Notify for quests rewarding an in-game code.",
    default: true,
  },
  reward_2: {
    type: "switch",
    title: "Filter: In-Game Reward",
    description: "Notify for quests rewarding a direct in-game item.",
    default: true,
  },
  reward_3: {
    type: "switch",
    title: "Filter: Collectible",
    description: "Notify for quests rewarding a Discord collectible.",
    default: true,
  },
  reward_5: {
    type: "switch",
    title: "Filter: Nitro Trial",
    description: "Notify for quests rewarding a free Nitro trial.",
    default: true,
  },
});

/* -------------------------------------------------------------------------- */
/*                             Discord API Bridge                             */
/* -------------------------------------------------------------------------- */

function isSessionNotReadyError(err) {
  const msg = String(err?.message ?? err ?? "").toLowerCase();
  return msg.includes("no session") || msg.includes("not made an api request yet");
}

function parseBody(raw) {
  if (typeof raw === "string") {
    try {
      return JSON.parse(raw);
    } catch (_) {
      return raw;
    }
  }
  return raw;
}

async function discordRequest(method, path, body) {
  const api = phoenix.discord;
  if (!api) {
    throw new Error("phoenix.discord is unavailable in this Sunbird build.");
  }

  const lower = method.toLowerCase();
  let res;

  if (typeof api[lower] === "function") {
    res = body !== undefined ? await api[lower](path, body) : await api[lower](path);
  } else if (typeof api.request === "function") {
    res = await api.request({ method: method.toUpperCase(), path, url: path, body });
  } else {
    throw new Error(`Unsupported phoenix.discord shape (${Object.keys(api).join(", ")})`);
  }

  const status = res?.status ?? res?.statusCode ?? 200;
  let data = res;
  if (res && typeof res.json === "function") {
    data = await res.json();
  } else if (res && res.body !== undefined) {
    data = parseBody(res.body);
  } else if (res && res.data !== undefined) {
    data = parseBody(res.data);
  } else {
    data = parseBody(res);
  }

  if (status === 429) {
    const retrySec = Number(data?.retry_after ?? 5);
    const err = new Error(`Rate limited (retry after ${retrySec}s)`);
    err.retryAfterMs = Math.ceil(retrySec * 1000) + 500;
    throw err;
  }

  if (status >= 400) {
    const err = new Error(`HTTP ${status}: ${data?.message ?? "Request failed"}`);
    err.status = status;
    throw err;
  }

  return data;
}

/* -------------------------------------------------------------------------- */
/*                          Channel & Stream Helpers                          */
/* -------------------------------------------------------------------------- */

function getFallbackChannelId() {
  const saved = phoenix.storage.get(STORAGE_LAST_CHANNEL);
  if (saved) return saved;

  try {
    const stores = phoenix.stores;
    if (!stores) return null;

    const dmList =
      stores.channels?.getSortedPrivateChannels?.() ??
      stores.ChannelStore?.getSortedPrivateChannels?.();
    if (Array.isArray(dmList) && dmList[0]?.id) {
      phoenix.storage.set(STORAGE_LAST_CHANNEL, dmList[0].id);
      return dmList[0].id;
    }
  } catch (_) {}

  return null;
}

function getStreamKey() {
  const voice = phoenix.storage.get(STORAGE_LAST_VOICE);
  if (voice?.guildId && voice?.channelId && voice?.userId) {
    return `guild:${voice.guildId}:${voice.channelId}:${voice.userId}`;
  }
  const channelId = voice?.channelId ?? getFallbackChannelId();
  return channelId ? `call:${channelId}:1` : null;
}

/* -------------------------------------------------------------------------- */
/*                                 QuestUtils                                 */
/* -------------------------------------------------------------------------- */

const QuestUtils = {
  getTasks(quest) {
    return (
      quest?.config?.task_config_v2 ??
      quest?.config?.taskConfigV2 ??
      quest?.config?.task_config ??
      quest?.config?.taskConfig
    )?.tasks ?? {};
  },

  getTaskName(quest) {
    const tasks = this.getTasks(quest);
    return (
      SUPPORTED_TASKS.find((name) => tasks[name] != null) ??
      Object.keys(tasks)[0] ??
      null
    );
  },

  isSupported(quest) {
    const tasks = this.getTasks(quest);
    return SUPPORTED_TASKS.some((name) => tasks[name] != null);
  },

  getAppId(quest) {
    if (quest?.config?.application?.id) return quest.config.application.id;
    for (const task of Object.values(this.getTasks(quest))) {
      if (task?.applications?.[0]?.id) return task.applications[0].id;
    }
    return null;
  },

  isExpired(quest) {
    const expiresAt = new Date(quest?.config?.expires_at ?? quest?.config?.expiresAt).getTime();
    return !Number.isFinite(expiresAt) || expiresAt <= Date.now();
  },

  isEnrolled(quest) {
    return Boolean(quest?.user_status?.enrolled_at ?? quest?.userStatus?.enrolledAt);
  },

  isCompleted(quest) {
    return Boolean(quest?.user_status?.completed_at ?? quest?.userStatus?.completedAt);
  },

  getName(quest) {
    return (
      quest?.config?.messages?.quest_name ??
      quest?.config?.messages?.questName ??
      quest?.config?.messages?.game_title ??
      quest?.config?.messages?.gameTitle ??
      "Unknown Quest"
    );
  },

  getPublisher(quest) {
    return quest?.config?.messages?.game_publisher ?? quest?.config?.messages?.gamePublisher ?? null;
  },

  getProgressValue(quest, taskName) {
    const status = quest?.user_status ?? quest?.userStatus;
    return status?.progress?.[taskName]?.value ?? 0;
  },

  getRewards(quest) {
    return quest?.config?.rewards_config?.rewards ?? quest?.config?.rewardsConfig?.rewards ?? [];
  },

  getRewardText(quest) {
    const parts = this.getRewards(quest)
      .map((reward) => {
        const orbs = reward?.orb_quantity ?? reward?.orbQuantity;
        const nitroOrbs = reward?.premium_orb_quantity ?? reward?.premiumOrbQuantity;
        if (typeof orbs === "number" && orbs > 0) {
          return nitroOrbs && nitroOrbs !== orbs
            ? `${orbs} Orbs (${nitroOrbs} with Nitro)`
            : `${orbs} Orbs`;
        }
        return reward?.messages?.name;
      })
      .filter(Boolean);
    return parts.length ? parts.join(", ") : null;
  },

  getTaskSummary(quest) {
    const tasks = this.getTasks(quest);
    const taskKey = Object.keys(TASK_LABELS).find((k) => tasks[k] != null);
    if (!taskKey) return null;
    const seconds = tasks[taskKey]?.target ?? 0;
    if (!seconds) return TASK_LABELS[taskKey];
    const duration = seconds >= 60 ? `${Math.round(seconds / 60)} min` : `${seconds} sec`;
    return `${TASK_LABELS[taskKey]} (~${duration})`;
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
  },
};

/* -------------------------------------------------------------------------- */
/*                            Unsupported Cache                               */
/* -------------------------------------------------------------------------- */

function loadUnsupportedMap() {
  const stored = phoenix.storage.get(STORAGE_UNSUPPORTED) ?? {};
  const now = Date.now();
  const cleaned = {};
  for (const [id, exp] of Object.entries(stored)) {
    if (typeof exp === "number" && exp > now) cleaned[id] = exp;
  }
  phoenix.storage.set(STORAGE_UNSUPPORTED, cleaned);
  return cleaned;
}

function isUnsupportedCached(questId) {
  return Boolean(loadUnsupportedMap()[questId]);
}

function markUnsupported(quest) {
  const map = loadUnsupportedMap();
  const expiresAt = new Date(quest?.config?.expires_at ?? quest?.config?.expiresAt).getTime();
  map[quest.id] = Number.isFinite(expiresAt) ? expiresAt : Date.now() + 7 * 24 * 60 * 60 * 1000;
  phoenix.storage.set(STORAGE_UNSUPPORTED, map);
}

/* -------------------------------------------------------------------------- */
/*                            NotificationService                             */
/* -------------------------------------------------------------------------- */

class NotificationService {
  constructor() {
    this._notifiedIds = new Set();
  }

  clearAll() {
    this._notifiedIds.clear();
  }

  clearForQuest(questId) {
    this._notifiedIds.delete(questId);
  }

  shouldNotifyRewards(quest) {
    const rewards = QuestUtils.getRewards(quest);
    if (!rewards.length) return true;
    return rewards.some((r) => settings[`reward_${r?.type}`] !== false);
  }

  scanForNewQuests(quests) {
    if (!settings.enableNotify) return;

    for (const quest of quests) {
      if (QuestUtils.isEnrolled(quest) || QuestUtils.isCompleted(quest) || QuestUtils.isExpired(quest)) continue;
      if (this._notifiedIds.has(quest.id)) continue;
      if (!this.shouldNotifyRewards(quest)) continue;

      if (!settings.notifyUnsupported && !QuestUtils.isSupported(quest)) {
        this._notifiedIds.add(quest.id);
        continue;
      }

      this._notifiedIds.add(quest.id);
      const name = QuestUtils.getName(quest);
      const reward = QuestUtils.getRewardText(quest);
      const task = QuestUtils.getTaskSummary(quest);
      const publisher = QuestUtils.getPublisher(quest);
      const expiresIn = QuestUtils.formatTimeRemaining(quest?.config?.expires_at ?? quest?.config?.expiresAt);

      const details = [
        reward && `Reward: ${reward}`,
        task && `Task: ${task}`,
        publisher && `Publisher: ${publisher}`,
        expiresIn && `Expires in ${expiresIn}`,
      ].filter(Boolean).join(" • ");

      const status = QuestUtils.isSupported(quest) ? "New Quest" : "New Manual Quest";
      toast(`${status}: "${name}"${details ? ` — ${details}` : ""}`);
    }
  }
}

/* -------------------------------------------------------------------------- */
/*                         Timerless QuestRunner                              */
/* -------------------------------------------------------------------------- */

class QuestRunner {
  constructor(notifier) {
    this._notifier = notifier;
    this._active = new Map();
    this._activeStreamId = null;
    this._streamQueue = [];
    this._lastQuestsById = new Map();
    this._ticking = false;
  }

  get activeCount() {
    return this._active.size;
  }

  isTracking(questId) {
    return this._active.has(questId) || this._streamQueue.includes(questId);
  }

  stopAll() {
    this._active.clear();
    this._activeStreamId = null;
    this._streamQueue = [];
  }

  syncWithList(quests) {
    const byId = new Map(quests.map((q) => [q.id, q]));
    this._lastQuestsById = byId;

    for (const [questId, entry] of [...this._active.entries()]) {
      const latest = byId.get(questId);
      if (
        !latest ||
        !QuestUtils.isEnrolled(latest) ||
        QuestUtils.isCompleted(latest) ||
        QuestUtils.isExpired(latest)
      ) {
        log.info(`Stopping "${entry.questName}" (unenrolled, completed, or expired).`);
        this._finishEntry(questId);
      }
    }

    let enrolledCount = 0;
    let startedCount = 0;
    let skippedCount = 0;

    for (const quest of quests) {
      if (!QuestUtils.isEnrolled(quest) || QuestUtils.isCompleted(quest) || QuestUtils.isExpired(quest)) continue;
      enrolledCount++;
      if (this.isTracking(quest.id)) continue;

      const taskName = QuestUtils.getTaskName(quest);
      const isSupported = Boolean(taskName && SUPPORTED_TASKS.includes(taskName));
      if (!isSupported && isUnsupportedCached(quest.id)) {
        skippedCount++;
        continue;
      }

      if (this.startQuest(quest)) startedCount++;
      else skippedCount++;
    }

    return { total: quests.length, enrolled: enrolledCount, started: startedCount, skipped: skippedCount };
  }

  _finishEntry(questId) {
    const wasActiveStream = this._activeStreamId === questId;
    this._active.delete(questId);
    if (wasActiveStream) {
      this._activeStreamId = null;
      this._dequeueNextStream();
    }
  }

  _dequeueNextStream() {
    if (this._activeStreamId) return;
    while (this._streamQueue.length > 0) {
      const nextId = this._streamQueue.shift();
      const quest = this._lastQuestsById.get(nextId);
      if (
        quest &&
        !this._active.has(nextId) &&
        QuestUtils.isEnrolled(quest) &&
        !QuestUtils.isCompleted(quest) &&
        !QuestUtils.isExpired(quest)
      ) {
        this.startQuest(quest);
        return;
      }
    }
  }

  _toastProgress(questName, progress, target) {
    if (settings.showProgressToasts) {
      toast(`${questName}: ${Math.floor(progress)}/${target}s`);
    }
  }

  startQuest(quest) {
    const questId = quest.id;
    const questName = QuestUtils.getName(quest);
    const taskName = QuestUtils.getTaskName(quest);

    this._notifier.clearForQuest(questId);

    if (!taskName || !SUPPORTED_TASKS.includes(taskName)) {
      markUnsupported(quest);
      if (settings.notifyUnsupported) {
        const label = TASK_LABELS[taskName] ?? taskName ?? "Unknown task";
        toast(`Skipping unsupported quest: ${questName} (${label})`);
      }
      return false;
    }

    const tasks = QuestUtils.getTasks(quest);
    const target = tasks[taskName]?.target ?? 0;
    const initialDone = QuestUtils.getProgressValue(quest, taskName);

    if (taskName === "WATCH_VIDEO" || taskName === "WATCH_VIDEO_ON_MOBILE") {
      this._active.set(questId, {
        questId,
        questName,
        taskName,
        progress: initialDone,
        target,
        nextTickAt: Date.now(),
        busy: false,
      });
      toast(`Started video quest: ${questName} (${Math.ceil(Math.max(0, target - initialDone))}s left)`);
      return true;
    }

    if (taskName === "PLAY_ON_DESKTOP") {
      const appId = QuestUtils.getAppId(quest);
      if (!appId) {
        log.warn(`Skipping "${questName}" (missing application ID).`);
        return false;
      }
      this._active.set(questId, {
        questId,
        questName,
        taskName,
        appId,
        progress: initialDone,
        target,
        nextTickAt: Date.now(),
        busy: false,
      });
      const minsLeft = Math.ceil(Math.max(0, target - initialDone) / 60);
      toast(`Started desktop quest: ${questName} (~${minsLeft} min left)`);
      return true;
    }

    if (taskName === "STREAM_ON_DESKTOP") {
      const appId = QuestUtils.getAppId(quest);
      if (!appId) {
        log.warn(`Skipping "${questName}" (missing application ID).`);
        return false;
      }
      if (this._activeStreamId && this._activeStreamId !== questId) {
        if (!this._streamQueue.includes(questId)) {
          this._streamQueue.push(questId);
          toast(`Queued stream quest: ${questName}`);
        }
        return true;
      }
      this._activeStreamId = questId;
      this._active.set(questId, {
        questId,
        questName,
        taskName,
        appId,
        progress: initialDone,
        target,
        nextTickAt: Date.now(),
        busy: false,
      });
      const minsLeft = Math.ceil(Math.max(0, target - initialDone) / 60);
      toast(`Started stream quest: ${questName} (~${minsLeft} min; need 1+ VC peer)`);
      return true;
    }

    if (taskName === "PLAY_ACTIVITY") {
      const channelId = getFallbackChannelId();
      if (!channelId) {
        log.warn(`"${questName}" is waiting for a channel ID (will start automatically once activity occurs).`);
        return false;
      }
      this._active.set(questId, {
        questId,
        questName,
        taskName,
        progress: initialDone,
        target,
        streamKey: `call:${channelId}:1`,
        nextTickAt: Date.now(),
        busy: false,
      });
      toast(`Started activity quest: ${questName}`);
      return true;
    }

    return false;
  }

  async tickAll(force = false) {
    if (unloaded || this._ticking || this._active.size === 0) return;
    this._ticking = true;

    try {
      const now = Date.now();
      for (const entry of [...this._active.values()]) {
        if (unloaded) break;
        if (entry.busy) continue;
        if (!force && now < entry.nextTickAt) continue;

        entry.busy = true;
        try {
          if (entry.taskName === "WATCH_VIDEO" || entry.taskName === "WATCH_VIDEO_ON_MOBILE") {
            await this._tickVideo(entry);
          } else if (entry.taskName === "PLAY_ON_DESKTOP") {
            await this._tickDesktopGame(entry);
          } else if (entry.taskName === "STREAM_ON_DESKTOP") {
            await this._tickStream(entry);
          } else if (entry.taskName === "PLAY_ACTIVITY") {
            await this._tickActivity(entry);
          }
          entry.errorCount = 0;
        } catch (err) {
          if (err?.status === 403 || err?.status === 404) {
            log.warn(`Stopping "${entry.questName}" (${err.message}).`);
            this._finishEntry(entry.questId);
            continue;
          }
          entry.errorCount = (entry.errorCount ?? 0) + 1;
          const backoff =
            err?.retryAfterMs ?? Math.min(120000, 15000 * Math.pow(2, Math.min(3, entry.errorCount - 1)));
          log.error(`Tick failed for "${entry.questName}" (retrying in ${Math.round(backoff / 1000)}s)`, err);
          entry.nextTickAt = Date.now() + backoff;
        } finally {
          entry.busy = false;
        }
      }
    } finally {
      this._ticking = false;
    }
  }

  async _tickVideo(entry) {
    const step = Math.min(7, Math.max(1, entry.target - entry.progress));
    const nextTimestamp = Math.min(entry.target, entry.progress + step);

    const body = await discordRequest("POST", `/quests/${entry.questId}/video-progress`, {
      timestamp: Math.min(entry.target, nextTimestamp + Math.random()),
    });

    entry.progress = nextTimestamp;
    this._toastProgress(entry.questName, entry.progress, entry.target);

    const finished = body?.completed_at != null || entry.progress >= entry.target;
    if (finished) {
      if (body?.completed_at == null) {
        await discordRequest("POST", `/quests/${entry.questId}/video-progress`, {
          timestamp: entry.target,
        });
      }
      toast(`Quest completed: ${entry.questName}`);
      this._finishEntry(entry.questId);
      return;
    }

    entry.nextTickAt = Date.now() + step * 1000;
  }

  async _tickDesktopGame(entry) {
    const body = await discordRequest("POST", `/quests/${entry.questId}/heartbeat`, {
      application_id: entry.appId,
      terminal: false,
    });

    const progress = Math.floor(
      body?.progress?.PLAY_ON_DESKTOP?.value ??
      body?.stream_progress_seconds ??
      entry.progress
    );
    entry.progress = progress;
    this._toastProgress(entry.questName, progress, entry.target);

    if (progress >= entry.target || body?.completed_at != null) {
      await discordRequest("POST", `/quests/${entry.questId}/heartbeat`, {
        application_id: entry.appId,
        terminal: true,
      });
      toast(`Quest completed: ${entry.questName}`);
      this._finishEntry(entry.questId);
      return;
    }

    entry.nextTickAt = Date.now() + 30000;
  }

  async _tickStream(entry) {
    const streamKey = getStreamKey();
    const payload = { application_id: entry.appId, terminal: false };
    if (streamKey) payload.stream_key = streamKey;

    const body = await discordRequest("POST", `/quests/${entry.questId}/heartbeat`, payload);

    const progress = Math.floor(
      body?.progress?.STREAM_ON_DESKTOP?.value ??
      body?.stream_progress_seconds ??
      entry.progress
    );
    entry.progress = progress;
    this._toastProgress(entry.questName, progress, entry.target);

    if (progress >= entry.target || body?.completed_at != null) {
      const endPayload = { application_id: entry.appId, terminal: true };
      if (streamKey) endPayload.stream_key = streamKey;
      await discordRequest("POST", `/quests/${entry.questId}/heartbeat`, endPayload);
      toast(`Quest completed: ${entry.questName}`);
      this._finishEntry(entry.questId);
      return;
    }

    entry.nextTickAt = Date.now() + 30000;
  }

  async _tickActivity(entry) {
    const body = await discordRequest("POST", `/quests/${entry.questId}/heartbeat`, {
      stream_key: entry.streamKey,
      terminal: false,
    });

    const progress = Math.floor(body?.progress?.PLAY_ACTIVITY?.value ?? entry.progress);
    entry.progress = progress;
    this._toastProgress(entry.questName, progress, entry.target);

    if (progress >= entry.target || body?.completed_at != null) {
      await discordRequest("POST", `/quests/${entry.questId}/heartbeat`, {
        stream_key: entry.streamKey,
        terminal: true,
      });
      toast(`Quest completed: ${entry.questName}`);
      this._finishEntry(entry.questId);
      return;
    }

    entry.nextTickAt = Date.now() + 20000;
  }
}

/* -------------------------------------------------------------------------- */
/*                               PluginUpdater                                */
/* -------------------------------------------------------------------------- */

const PluginUpdater = {
  compareSemver(current, remote) {
    const a = String(current).split(".").map(Number);
    const b = String(remote).split(".").map(Number);
    for (let i = 0; i < Math.max(a.length, b.length); i++) {
      const diff = (b[i] || 0) - (a[i] || 0);
      if (diff !== 0) return diff;
    }
    return 0;
  },

  async check() {
    if (!settings.checkUpdates || typeof phoenix.fetch !== "function") return;
    try {
      const res = await phoenix.fetch(PLUGIN.rawUrl);
      const text = typeof res === "string"
        ? res
        : typeof res?.text === "function"
          ? await res.text()
          : res?.body ?? "";

      const match = /@version\s+([0-9]+\.[0-9]+\.[0-9]+)/.exec(text);
      if (!match) return;

      const remoteVersion = match[1];
      if (this.compareSemver(PLUGIN.version, remoteVersion) > 0) {
        toast(`Update available: v${remoteVersion} (current v${PLUGIN.version})`);
      }
    } catch (err) {
      log.warn(`Update check skipped (${err?.message ?? err})`);
    }
  },
};

/* -------------------------------------------------------------------------- */
/*                               Sync & Driver                                */
/* -------------------------------------------------------------------------- */

const notifier = new NotificationService();
const runner = new QuestRunner(notifier);

let lastSyncAt = 0;
let nextRetryAt = 0;
let lastDriverCheckAt = 0;
let syncInFlight = false;
let loggedSessionWait = false;
let hasLoggedFirstSync = false;

async function syncQuests() {
  if (unloaded || syncInFlight) return;
  syncInFlight = true;

  try {
    const body = await discordRequest("GET", "/quests/@me");
    if (unloaded) return;

    loggedSessionWait = false;
    lastSyncAt = Date.now();
    nextRetryAt = 0;

    const quests = Array.isArray(body?.quests) ? body.quests : Array.isArray(body) ? body : [];
    notifier.scanForNewQuests(quests);
    const stats = runner.syncWithList(quests);

    if (!hasLoggedFirstSync || stats.started > 0) {
      hasLoggedFirstSync = true;
      log.info(
        `Synced ${stats.total} quest(s): ${stats.enrolled} enrolled, ${runner.activeCount} active, ${stats.skipped} unsupported.`
      );
    }

    await runner.tickAll(true);
  } catch (err) {
    if (isSessionNotReadyError(err)) {
      nextRetryAt = Date.now() + 3000;
      if (!loggedSessionWait) {
        loggedSessionWait = true;
        log.info("Waiting for Discord API session (will sync automatically once ready).");
      }
      return;
    }

    nextRetryAt = Date.now() + (err?.retryAfterMs ?? 15000);
    log.error("Auto-sync failed", err);
  } finally {
    syncInFlight = false;
  }
}

function onActivity(payload) {
  if (unloaded) return;

  if (payload?.channel_id) {
    phoenix.storage.set(STORAGE_LAST_CHANNEL, payload.channel_id);
  }

  if (payload?.channel_id && payload?.user_id) {
    phoenix.storage.set(STORAGE_LAST_VOICE, {
      guildId: payload.guild_id ?? null,
      channelId: payload.channel_id,
      userId: payload.user_id,
    });
  }

  const now = Date.now();
  if (now - lastDriverCheckAt < 1000) return;
  lastDriverCheckAt = now;

  const minIntervalMs = Math.max(30, Math.round(settings.pollIntervalSec || 60)) * 1000;
  const dueForSync =
    (lastSyncAt === 0 && now >= nextRetryAt) ||
    (lastSyncAt > 0 && now - lastSyncAt >= minIntervalMs && now >= nextRetryAt);

  if (!syncInFlight && dueForSync) {
    syncQuests();
  }

  if (runner.activeCount > 0) {
    runner.tickAll(false).catch((err) => log.error("Tick driver error", err));
  }
}

const DRIVER_EVENTS = [
  "messageCreate",
  "messageUpdate",
  "messageDelete",
  "typingStart",
  "presenceUpdate",
  "voiceStateUpdate",
  "channelUpdate",
  "guildMemberUpdate",
  "userUpdate",
  "sessionsReplace",
  "ready",
];

if (phoenix.gateway && typeof phoenix.on === "function") {
  for (const key of DRIVER_EVENTS) {
    const evt = phoenix.gateway[key];
    if (evt) {
      phoenix.on(evt, (payload) => onActivity(payload));
    }
  }
}

/* -------------------------------------------------------------------------- */
/*                             Lifecycle & Startup                            */
/* -------------------------------------------------------------------------- */

if (typeof phoenix.onUnload === "function") {
  phoenix.onUnload(() => {
    unloaded = true;
    runner.stopAll();
    notifier.clearAll();
    log.info("Unloaded and stopped all active quests.");
  });
}

log.info(`Loaded v${PLUGIN.version} (Sunbird). Running automatically.`);
PluginUpdater.check();
syncQuests();
