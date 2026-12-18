importScripts("core.js", "i18n.js", "episode-discovery.js");

const Core = self.VideoTrackerCore;
const EpisodeDiscovery = self.VideoTrackerEpisodeDiscovery;
const I18n = self.VideoTrackerI18n;
const ACTIVE_SESSIONS_KEY = "vt.activeSessions.v1";
const APP_SETTINGS_KEY = "vt.settings.v1";
const DEVICE_PROFILE_KEY = "vt.deviceProfile.v1";
const DEVICE_SYNC_PREFIX = "vt.device.";
const EPISODE_LOCAL_PREFIX = "vt.local.episode.";
const EPISODE_SYNC_PREFIX = "vt.episode.";
const LATEST_EPISODE_LOCAL_PREFIX = "vt.local.latest.";
const LATEST_EPISODE_SYNC_PREFIX = "vt.latest.";
const LOCAL_SCHEMA_KEY = "vt.schemaVersion";
const LOCAL_SHOW_PREFIX = "vt.local.show.";
const SYNC_ISSUE_KEY = "vt.syncIssue";
const SYNC_SHOW_PREFIX = "vt.show.";
const TRACKING_SUPPRESSION_KEY = "vt.trackingSuppressions.v1";
const TRACKING_ALARM = "vt.trackingHeartbeat";
const LATEST_EPISODE_ALARM = "vt.latestEpisodeCheck";
const SCHEMA_VERSION = 7;
const DEFAULT_SKIP_INTRO_SECONDS = 120;
const DEFAULT_SKIP_ENDING_SECONDS = 120;
const MAX_SKIP_SECONDS = 600;
const SHOW_STATUSES = Object.freeze([
  "normal",
  "favorite",
  "cold",
  "completed"
]);
const SYNC_INTERVAL_MS = 15000;
const SNAPSHOT_CACHE_MS = 700;
const ALARM_PERIOD_MINUTES = 0.5;
const LATEST_EPISODE_ALARM_PERIOD_MINUTES = 60;
const LATEST_EPISODE_CHECK_INTERVAL_MS = 60 * 60 * 1000;
const LATEST_EPISODE_FETCH_TIMEOUT_MS = 12000;
const MIN_LATEST_EPISODE_CONFIDENCE = 80;
const REGRESSION_CONFIRM_MS = 60000;
const REGRESSION_CONFIRM_PROGRESS_SECONDS = 20;
const MAX_WATCH_SAMPLE_MS = 45000;
const POSITION_REGRESSION_TOLERANCE_SEC = 15;
const DEVICE_HEARTBEAT_INTERVAL_MS = 60000;
const AD_DURATION_MAX_SEC = 180;
const CONTENT_DURATION_MIN_SEC = 300;
const AD_DURATION_DROP_RATIO = 0.35;
const AD_STABILITY_MS = 6000;
const COMPLETION_PROGRESS_RATIO = 0.8;
const COMPLETION_MIN_WATCH_SECONDS = 300;
const RESUME_REWIND_SECONDS = 3;
const RESUME_NEAR_END_MIN_SECONDS = 15;
const RESUME_NEAR_END_MAX_SECONDS = 30;
const RESUME_SEEK_RETRY_MS = 500;
const RESUME_SEEK_MAX_ATTEMPTS = 40;
const RESUME_SEEK_STABLE_SAMPLES = 3;
const RESUME_TAB_LOAD_TIMEOUT_MS = 12000;
const SKIP_CONFIRM_SECONDS = 5;

let sessionsCache = null;
let sessionsLoading = null;
let latestEpisodeCheckPromise = null;
let latestUpdateBadgeText = "";
const resumeChecks = new Map();
const snapshotCache = new Map();
const resumeAttempts = new Map();
const resumeGuards = new Map();
const latestPageCorrectionChecks = new Map();

function storageGet(area, keys) {
  return new Promise((resolve, reject) => {
    area.get(keys, (result) => {
      const error = chrome.runtime.lastError;
      if (error) {
        reject(new Error(error.message));
        return;
      }
      resolve(result || {});
    });
  });
}

function storageSet(area, values) {
  return new Promise((resolve, reject) => {
    area.set(values, () => {
      const error = chrome.runtime.lastError;
      if (error) {
        reject(new Error(error.message));
        return;
      }
      resolve();
    });
  });
}

function storageRemove(area, keys) {
  return new Promise((resolve, reject) => {
    area.remove(keys, () => {
      const error = chrome.runtime.lastError;
      if (error) {
        reject(new Error(error.message));
        return;
      }
      resolve();
    });
  });
}

function getTab(tabId) {
  return new Promise((resolve, reject) => {
    chrome.tabs.get(tabId, (tab) => {
      const error = chrome.runtime.lastError;
      if (error) {
        reject(new Error(error.message));
        return;
      }
      resolve(tab);
    });
  });
}

function createTab(properties) {
  return new Promise((resolve, reject) => {
    chrome.tabs.create(properties, (tab) => {
      const error = chrome.runtime.lastError;
      if (error) {
        reject(new Error(error.message));
        return;
      }
      resolve(tab || null);
    });
  });
}

function updateTab(tabId, properties) {
  return new Promise((resolve, reject) => {
    chrome.tabs.update(tabId, properties, (tab) => {
      const error = chrome.runtime.lastError;
      if (error) {
        reject(new Error(error.message));
        return;
      }
      resolve(tab || null);
    });
  });
}

function focusWindow(windowId) {
  return new Promise((resolve) => {
    if (
      !windowId ||
      !chrome.windows ||
      typeof chrome.windows.update !== "function"
    ) {
      resolve(null);
      return;
    }
    chrome.windows.update(windowId, { focused: true }, (window) => {
      resolve(chrome.runtime.lastError ? null : window || null);
    });
  });
}

function delay(milliseconds) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

function queryTabs(queryInfo) {
  return new Promise((resolve, reject) => {
    chrome.tabs.query(queryInfo, (tabs) => {
      const error = chrome.runtime.lastError;
      if (error) {
        reject(new Error(error.message));
        return;
      }
      resolve(tabs || []);
    });
  });
}

function executeScript(details) {
  return new Promise((resolve, reject) => {
    chrome.scripting.executeScript(details, (results) => {
      const error = chrome.runtime.lastError;
      if (error) {
        reject(new Error(error.message));
        return;
      }
      resolve(results || []);
    });
  });
}

function setBadge(tabId, active) {
  if (!tabId) {
    return;
  }

  try {
    const hasUpdates = latestUpdateBadgeText === "NEW";
    chrome.action.setBadgeBackgroundColor({
      color: hasUpdates ? "#ff6b57" : "#f4b860",
      tabId
    });
    chrome.action.setBadgeText({
      tabId,
      text: hasUpdates ? "NEW" : active ? "ON" : ""
    });
  } catch (_error) {
    // The tab may disappear between a message and this visual update.
  }
}

async function loadSessions() {
  if (sessionsCache) {
    return sessionsCache;
  }

  if (!sessionsLoading) {
    sessionsLoading = storageGet(chrome.storage.local, ACTIVE_SESSIONS_KEY)
      .then((result) => {
        const stored = result[ACTIVE_SESSIONS_KEY];
        sessionsCache = stored && typeof stored === "object" ? stored : {};
        return sessionsCache;
      })
      .finally(() => {
        sessionsLoading = null;
      });
  }

  return sessionsLoading;
}

async function saveSessions() {
  await storageSet(chrome.storage.local, {
    [ACTIVE_SESSIONS_KEY]: sessionsCache || {}
  });
}

async function getTrackingSuppressions() {
  const result = await storageGet(
    chrome.storage.local,
    TRACKING_SUPPRESSION_KEY
  ).catch(() => ({}));
  return result[TRACKING_SUPPRESSION_KEY] || {};
}

async function setTrackingSuppressed(tabId, seriesKey) {
  if (!tabId || !seriesKey) {
    return;
  }
  const suppressions = await getTrackingSuppressions();
  suppressions[tabId] = {
    seriesKey,
    updatedAt: Date.now()
  };
  await storageSet(chrome.storage.local, {
    [TRACKING_SUPPRESSION_KEY]: suppressions
  });
}

async function clearTrackingSuppression(tabId) {
  if (!tabId) {
    return;
  }
  const suppressions = await getTrackingSuppressions();
  if (!(tabId in suppressions)) {
    return;
  }
  delete suppressions[tabId];
  await storageSet(chrome.storage.local, {
    [TRACKING_SUPPRESSION_KEY]: suppressions
  });
}

async function maybeResumeTrackedTab(tabId) {
  const numericTabId = Number(tabId);
  if (!numericTabId) {
    return null;
  }
  if (resumeChecks.has(numericTabId)) {
    return resumeChecks.get(numericTabId);
  }

  const check = (async () => {
    const sessions = await loadSessions();
    if (sessions[numericTabId]) {
      return sessions[numericTabId];
    }

    const tab = await getTab(numericTabId).catch(() => null);
    if (!tab || (!tab.active && !tab.audible)) {
      return null;
    }

    const snapshot = await getTabSnapshot(numericTabId, { fresh: true });
    if (
      !snapshot ||
      !snapshot.hasVideo ||
      !snapshot.duration ||
      !snapshot.seriesKey
    ) {
      return null;
    }

    const suppressions = await getTrackingSuppressions();
    const suppression = suppressions[numericTabId];
    if (suppression && suppression.seriesKey === snapshot.seriesKey) {
      return null;
    }
    if (suppression) {
      await clearTrackingSuppression(numericTabId);
    }

    const showId = Core.createShowId(snapshot.seriesKey);
    const record = await getRecord(showId);
    if (!record) {
      return null;
    }

    const now = Date.now();
    const session = {
      adObservationKey: "",
      adObservationSince: 0,
      autoResumed: true,
      contentDuration: Number(record.duration) || 0,
      contentSourceKey: "",
      episodeKey: snapshotEpisodeKey(snapshot),
      lastObservedAt: now,
      lastObservedPosition: Number(snapshot.currentTime) || 0,
      lastSyncAt: now,
      seriesKey: snapshot.seriesKey,
      showId,
      startedAt: now,
      watchedSeconds: 0
    };
    sessions[numericTabId] = session;
    await saveSessions();
    setBadge(numericTabId, true);
    createTrackingAlarm();
    await refreshLatestEpisodeFromVisitedTab(
      numericTabId,
      record,
      snapshot.url
    ).catch(() => {});
    return session;
  })();

  resumeChecks.set(numericTabId, check);
  try {
    return await check;
  } finally {
    resumeChecks.delete(numericTabId);
  }
}

async function resumeActiveTrackedTabs() {
  const tabs = await queryTabs({ active: true }).catch(() => []);
  for (const tab of tabs) {
    if (tab && tab.id) {
      await maybeResumeTrackedTab(tab.id).catch(() => {});
    }
  }
}

function beginResumeAttempt(tabId) {
  const numericTabId = Number(tabId);
  const attempt = { cancelled: false, tabId: numericTabId };
  if (!resumeAttempts.has(numericTabId)) {
    resumeAttempts.set(numericTabId, new Set());
  }
  resumeAttempts.get(numericTabId).add(attempt);
  return attempt;
}

function endResumeAttempt(attempt) {
  if (!attempt) {
    return;
  }
  const attempts = resumeAttempts.get(attempt.tabId);
  if (!attempts) {
    return;
  }
  attempts.delete(attempt);
  if (!attempts.size) {
    resumeAttempts.delete(attempt.tabId);
  }
}

function cancelResumeAttempts(tabId) {
  const attempts = resumeAttempts.get(Number(tabId));
  if (!attempts) {
    return;
  }
  for (const attempt of attempts) {
    attempt.cancelled = true;
  }
}

function normalizeResumePageUrl(value) {
  try {
    const parsed = new URL(value);
    const kept = [];
    for (const [key, entryValue] of parsed.searchParams.entries()) {
      const normalizedKey = key.toLocaleLowerCase();
      if (
        normalizedKey.startsWith("utm_") ||
        [
          "from",
          "ref",
          "referer",
          "share_medium",
          "share_source",
          "spm",
          "track",
          "tracking",
          "vd_source"
        ].includes(normalizedKey)
      ) {
        continue;
      }
      kept.push([key, entryValue]);
    }
    kept.sort((left, right) => left[0].localeCompare(right[0]));
    const search = kept.length
      ? `?${new URLSearchParams(kept).toString()}`
      : "";
    const hash = /^#[/!]/.test(parsed.hash) ? parsed.hash : "";
    return `${parsed.origin}${parsed.pathname}${search}${hash}`;
  } catch (_error) {
    return String(value || "");
  }
}

function resumePageUrlChanged(previousNormalized, nextUrl) {
  const next = normalizeResumePageUrl(nextUrl);
  if (!previousNormalized || !next || previousNormalized === next) {
    return false;
  }
  try {
    const previous = new URL(previousNormalized);
    const current = new URL(next);
    if (
      previous.origin !== current.origin ||
      previous.pathname !== current.pathname ||
      previous.hash !== current.hash
    ) {
      return true;
    }
    const keys = new Set([
      ...previous.searchParams.keys(),
      ...current.searchParams.keys()
    ]);
    for (const key of keys) {
      if (
        !/^(?:v|vid|video|id|pid|sid|ep|episode|e|ep_id|episode_id|index|page|p|n)$/i.test(
          key
        )
      ) {
        continue;
      }
      if (previous.searchParams.get(key) !== current.searchParams.get(key)) {
        return true;
      }
    }
    return false;
  } catch (_error) {
    return previousNormalized !== next;
  }
}

function resumeGuardContextChanged(tab, changeInfo, guard) {
  if (!guard || Date.now() > Number(guard.expiresAt || 0)) {
    return false;
  }
  const nextUrl = String(
    (changeInfo && changeInfo.url) || (tab && tab.url) || ""
  );
  if (nextUrl && guard.url && resumePageUrlChanged(guard.url, nextUrl)) {
    return true;
  }
  const nextTitle = String(
    (changeInfo && changeInfo.title) || (tab && tab.title) || ""
  );
  if (nextTitle && guard.episodeNumber) {
    const observedEpisode = Core.parseEpisodeNumber(nextTitle);
    if (observedEpisode != null && observedEpisode !== guard.episodeNumber) {
      return true;
    }
  }
  return false;
}

async function cancelPlaybackGuardsOnTab(tabId) {
  if (!tabId) {
    return;
  }
  await executeScript({
    target: { allFrames: true, tabId: Number(tabId) },
    world: "MAIN",
    func: cancelPlaybackGuardInMainWorld
  }).catch(() => {});
}

async function cancelTabResumeState(tabId) {
  const numericTabId = Number(tabId);
  if (!numericTabId) {
    return;
  }
  cancelResumeAttempts(numericTabId);
  resumeGuards.delete(numericTabId);
  await cancelPlaybackGuardsOnTab(numericTabId);
  await executeScript({
    target: { frameIds: [0], tabId: numericTabId },
    world: "MAIN",
    func: cancelSkipPromptInMainWorld
  }).catch(() => {});
}

function syncKeyFor(showId) {
  return `${SYNC_SHOW_PREFIX}${showId}`;
}

function localKeyFor(showId) {
  return `${LOCAL_SHOW_PREFIX}${showId}`;
}

function episodeIdFor(showId, identity) {
  return `${showId}.${Core.createShowId(`${showId}|${identity}`).replace(/^show_/, "")}`;
}

function syncKeyForEpisode(episodeId) {
  return `${EPISODE_SYNC_PREFIX}${episodeId}`;
}

function localKeyForEpisode(episodeId) {
  return `${EPISODE_LOCAL_PREFIX}${episodeId}`;
}

function latestSyncKeyFor(showId) {
  return `${LATEST_EPISODE_SYNC_PREFIX}${showId}`;
}

function latestLocalKeyFor(showId) {
  return `${LATEST_EPISODE_LOCAL_PREFIX}${showId}`;
}

function limitText(value, maximum) {
  return Core.normalizeText(value).slice(0, maximum);
}

function isValidShowStatus(value) {
  return SHOW_STATUSES.includes(value);
}

function normalizeSkipSeconds(value, fallback) {
  if (value == null || value === "") {
    return fallback;
  }
  const number = Number(value);
  if (!Number.isFinite(number)) {
    return fallback;
  }
  return Math.max(
    0,
    Math.min(MAX_SKIP_SECONDS, Math.round(number))
  );
}

function normalizeSkipOverride(value) {
  if (value == null || value === "") {
    return null;
  }
  const number = Number(value);
  if (!Number.isFinite(number)) {
    return null;
  }
  return Math.max(
    0,
    Math.min(MAX_SKIP_SECONDS, Math.round(number))
  );
}

function sanitizeAppSettings(record) {
  const source =
    record && typeof record === "object" ? record : {};
  return {
    defaultSkipEndingSeconds: normalizeSkipSeconds(
      source.defaultSkipEndingSeconds,
      DEFAULT_SKIP_ENDING_SECONDS
    ),
    defaultSkipIntroSeconds: normalizeSkipSeconds(
      source.defaultSkipIntroSeconds,
      DEFAULT_SKIP_INTRO_SECONDS
    ),
    updatedAt: Math.max(0, Number(source.updatedAt) || 0),
    version: SCHEMA_VERSION
  };
}

async function getAppSettings() {
  const [syncResult, localResult] = await Promise.all([
    storageGet(chrome.storage.sync, APP_SETTINGS_KEY).catch(() => ({})),
    storageGet(chrome.storage.local, APP_SETTINGS_KEY).catch(() => ({}))
  ]);
  const synced = syncResult[APP_SETTINGS_KEY];
  const local = localResult[APP_SETTINGS_KEY];
  if (!synced && !local) {
    return sanitizeAppSettings({});
  }
  const selected =
    synced &&
    (!local ||
      Number(synced.updatedAt || 0) >= Number(local.updatedAt || 0))
      ? synced
      : local;
  return sanitizeAppSettings(selected);
}

async function setAppSettings(message) {
  const current = await getAppSettings();
  const next = sanitizeAppSettings({
    defaultSkipEndingSeconds: message.defaultSkipEndingSeconds,
    defaultSkipIntroSeconds: message.defaultSkipIntroSeconds,
    updatedAt: Math.max(
      Date.now(),
      Number(current.updatedAt) + 1
    )
  });
  await storageSet(chrome.storage.local, {
    [APP_SETTINGS_KEY]: next
  });
  let synced = true;
  try {
    await storageSet(chrome.storage.sync, {
      [APP_SETTINGS_KEY]: next
    });
    await setSyncIssue(null);
  } catch (error) {
    synced = false;
    await setSyncIssue(error);
  }
  return {
    deferredSync: !synced,
    ok: true,
    settings: next
  };
}

function effectiveShowSkipSettings(show, appSettings) {
  const defaults = sanitizeAppSettings(appSettings);
  const intro = normalizeSkipOverride(show && show.skipIntroSeconds);
  const ending = normalizeSkipOverride(show && show.skipEndingSeconds);
  return {
    skipEndingSeconds:
      ending == null
        ? defaults.defaultSkipEndingSeconds
        : ending,
    skipIntroSeconds:
      intro == null
        ? defaults.defaultSkipIntroSeconds
        : intro
  };
}

function validateSkipOverride(value) {
  if (value == null || value === "") {
    return null;
  }
  const number = Number(value);
  if (
    !Number.isInteger(number) ||
    number < 0 ||
    number > MAX_SKIP_SECONDS
  ) {
    throw new Error(I18n.t("跳过时间无效"));
  }
  return number;
}

function sanitizeRecord(record) {
  const episodeLabel = limitText(record.episodeLabel, 40);
  const currentEpisodeNumber =
    Core.parseEpisodeNumber(episodeLabel) || 0;
  const storedMaxEpisodeNumber = Math.max(
    0,
    Math.floor(Number(record.maxWatchedEpisodeNumber) || 0)
  );
  const maxWatchedEpisodeNumber = Math.max(
    currentEpisodeNumber,
    storedMaxEpisodeNumber
  );
  const storedMaxEpisodeLabel = limitText(
    record.maxWatchedEpisodeLabel,
    40
  );
  const maxWatchedEpisodeLabel =
    maxWatchedEpisodeNumber > 0
      ? Core.parseEpisodeNumber(storedMaxEpisodeLabel) ===
        maxWatchedEpisodeNumber
        ? storedMaxEpisodeLabel
        : Core.episodeLabelFromNumber(maxWatchedEpisodeNumber)
      : "";
  const updatedAt = Number(record.updatedAt) || Date.now();
  const completedValue = Boolean(record.completed);
  const coldValue = !completedValue && Boolean(record.cold);
  const favoriteSource = Object.prototype.hasOwnProperty.call(
    record,
    "favorite"
  )
    ? record.favorite
    : record.pinned;
  const favoriteValue = !completedValue && !coldValue && Boolean(favoriteSource);
  const status = isValidShowStatus(record.status)
    ? record.status
    : completedValue
      ? "completed"
      : coldValue
        ? "cold"
        : favoriteValue
          ? "favorite"
          : "normal";
  const favorite = status === "favorite";
  const cold = status === "cold";
  const completed = status === "completed";
  const favoriteAt = favorite
    ? Math.max(0, Number(record.favoriteAt ?? record.pinnedAt) || 0)
    : 0;
  const coldAt = cold ? Math.max(0, Number(record.coldAt) || 0) : 0;
  const completedAt = completed
    ? Math.max(0, Number(record.completedAt) || 0)
    : 0;
  const statusUpdatedAt = Math.max(
    0,
    Number(record.statusUpdatedAt) || 0,
    favoriteAt,
    coldAt,
    completedAt
  );
  const progressUpdatedAt =
    Math.max(0, Number(record.progressUpdatedAt) || 0) || updatedAt;
  const metadataUpdatedAt = Math.max(
    0,
    Number(record.metadataUpdatedAt) || 0
  );
  const skipUpdatedAt = Math.max(
    0,
    Number(record.skipUpdatedAt) || 0
  );
  const skipIntroSeconds = normalizeSkipOverride(
    record.skipIntroSeconds
  );
  const skipEndingSeconds = normalizeSkipOverride(
    record.skipEndingSeconds
  );

  return {
    cold,
    coldAt,
    completed,
    completedAt,
    duration: Math.max(0, Number(record.duration) || 0),
    episodeCompleted: Boolean(record.episodeCompleted),
    episodeLabel,
    episodeSource: record.episodeSource === "manual" ? "manual" : "auto",
    favorite,
    favoriteAt,
    id: limitText(record.id, 80),
    maxWatchedEpisodeLabel,
    maxWatchedEpisodeNumber,
    metadataUpdatedAt,
    name: limitText(record.name, 100) || I18n.t("未命名剧集"),
    pageTitle: limitText(record.pageTitle, 300),
    position: Math.max(0, Number(record.position) || 0),
    progress: Core.calculateProgress(record.position, record.duration),
    progressUpdatedAt,
    seriesKey: limitText(record.seriesKey, 240),
    site: limitText(record.site, 40) || "generic",
    siteLabel: limitText(record.siteLabel, 40) || I18n.t("网页视频"),
    skipEndingSeconds,
    skipIntroSeconds,
    skipUpdatedAt,
    status,
    statusUpdatedAt,
    updatedAt: Math.max(
      updatedAt,
      progressUpdatedAt,
      statusUpdatedAt,
      metadataUpdatedAt,
      skipUpdatedAt
    ),
    url: String(record.url || "").slice(0, 1800),
    version: SCHEMA_VERSION
  };
}

function sanitizeLatestEpisodeState(record) {
  const episodeNumber = Math.max(
    0,
    Math.floor(Number(record.episodeNumber) || 0)
  );
  const episodeLabel = limitText(record.episodeLabel, 40);
  const url = String(record.url || "").slice(0, 1800);

  return {
    checkedAt: Math.max(0, Number(record.checkedAt) || 0),
    confidence: Math.max(
      0,
      Math.min(150, Math.floor(Number(record.confidence) || 0))
    ),
    detectedAt: Math.max(0, Number(record.detectedAt) || 0),
    episodeLabel:
      episodeNumber > 0
        ? Core.parseEpisodeNumber(episodeLabel) === episodeNumber
          ? episodeLabel
          : Core.episodeLabelFromNumber(episodeNumber)
        : "",
    episodeNumber,
    error: limitText(record.error, 200),
    id: limitText(record.id || record.showId, 80),
    showId: limitText(record.showId || record.id, 80),
    source: limitText(record.source, 40),
    status: record.status === "error" ? "error" : "ok",
    updatedAt: Number(record.updatedAt) || Date.now(),
    url: /^https?:\/\//i.test(url) ? url : "",
    version: SCHEMA_VERSION
  };
}

function sanitizeEpisodeRecord(record) {
  return {
    completed: Boolean(record.completed),
    deviceBrowser: limitText(record.deviceBrowser, 40),
    deviceId: limitText(record.deviceId, 80),
    deviceIp: limitText(record.deviceIp, 60),
    deviceName: limitText(record.deviceName, 80),
    devicePlatform: limitText(record.devicePlatform, 40),
    devicePublicIp: limitText(record.devicePublicIp, 80),
    duration: Math.max(0, Number(record.duration) || 0),
    episodeLabel: limitText(record.episodeLabel, 40),
    firstSeenAt: Number(record.firstSeenAt) || Date.now(),
    id: limitText(record.id, 180),
    pageTitle: limitText(record.pageTitle, 300),
    position: Math.max(0, Number(record.position) || 0),
    progress: Core.calculateProgress(record.position, record.duration),
    showId: limitText(record.showId, 80),
    updatedAt: Number(record.updatedAt) || Date.now(),
    url: String(record.url || "").slice(0, 1800),
    version: SCHEMA_VERSION
  };
}

function recordFromSnapshot(snapshot, options) {
  const now = Date.now();
  const episodeSource = options.episodeSource === "manual" ? "manual" : "auto";
  const episodeLabel =
    episodeSource === "manual"
      ? limitText(options.episodeLabel, 40)
      : limitText(snapshot.episodeLabel || options.episodeLabel, 40);

  return sanitizeRecord({
    duration: snapshot.duration,
    episodeCompleted: false,
    episodeLabel,
    episodeSource,
    id: options.id,
    name: limitText(options.name, 100) || snapshot.title,
    pageTitle: snapshot.pageTitle,
    position: snapshot.currentTime,
    seriesKey: snapshot.seriesKey,
    site: snapshot.site,
    siteLabel: snapshot.siteLabel,
    updatedAt: now,
    url: snapshot.url
  });
}

async function getLocalDeviceProfile() {
  const result = await storageGet(chrome.storage.local, DEVICE_PROFILE_KEY).catch(
    () => ({})
  );
  const stored = result[DEVICE_PROFILE_KEY];
  if (stored && stored.id) {
    return stored;
  }

  const profile = {
    browser: "Chromium",
    customName: false,
    id:
      typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
        ? crypto.randomUUID()
        : `device-${Date.now().toString(36)}`,
    localIp: "",
    publicIp: "",
    name: I18n.t("未命名设备"),
    nameUpdatedAt: 0,
    networkUpdatedAt: 0,
    platform: I18n.t("未知平台"),
    updatedAt: Date.now()
  };
  await storageSet(chrome.storage.local, {
    [DEVICE_PROFILE_KEY]: profile
  }).catch(() => {});
  return profile;
}

function deviceSyncKey(deviceId) {
  return `${DEVICE_SYNC_PREFIX}${deviceId}`;
}

function buildDeviceList(profile, syncResult) {
  const devicesById = new Map();
  for (const [key, value] of Object.entries(syncResult || {})) {
    if (key.startsWith(DEVICE_SYNC_PREFIX) && value && value.id) {
      devicesById.set(value.id, {
        browser: value.browser || "",
        id: value.id,
        lastSeenAt: Number(value.lastSeenAt) || 0,
        localIp: value.localIp || "",
        name: value.name || I18n.t("未命名设备"),
        nameUpdatedAt: Number(value.nameUpdatedAt) || 0,
        platform: value.platform || "",
        publicIp: value.publicIp || "",
        storageKey: key
      });
    }
  }
  devicesById.set(profile.id, {
    browser: profile.browser || "",
    id: profile.id,
    lastSeenAt: Number(
      devicesById.get(profile.id)?.lastSeenAt || profile.updatedAt || 0
    ),
    localIp: profile.localIp || "",
    name: profile.name || I18n.t("未命名设备"),
    nameUpdatedAt: Number(profile.nameUpdatedAt) || 0,
    platform: profile.platform || "",
    publicIp: profile.publicIp || "",
    storageKey: deviceSyncKey(profile.id),
    current: true
  });

  return Array.from(devicesById.values()).sort((left, right) => {
    if (left.current) {
      return -1;
    }
    if (right.current) {
      return 1;
    }
    return Number(right.lastSeenAt) - Number(left.lastSeenAt);
  });
}

async function touchDeviceHeartbeat(options) {
  const settings = options || {};
  let profile = await getLocalDeviceProfile();
  const syncResult = await storageGet(chrome.storage.sync, null).catch(() => ({}));
  const ownKey = deviceSyncKey(profile.id);
  const previousOwn = syncResult[ownKey];
  const now = Date.now();
  if (
    previousOwn &&
    Number(previousOwn.nameUpdatedAt) > Number(profile.nameUpdatedAt || 0)
  ) {
    profile = {
      ...profile,
      customName: true,
      name: previousOwn.name || profile.name,
      nameUpdatedAt: Number(previousOwn.nameUpdatedAt),
      updatedAt: now
    };
    await storageSet(chrome.storage.local, {
      [DEVICE_PROFILE_KEY]: profile
    }).catch(() => {});
  }

  if (
    settings.force ||
    !previousOwn ||
    now - Number(previousOwn.checkpoint || 0) >= DEVICE_HEARTBEAT_INTERVAL_MS
  ) {
    const record = {
      browser: limitText(profile.browser, 40),
      checkpoint: now,
      id: limitText(profile.id, 80),
      lastSeenAt: now,
      localIp: limitText(profile.localIp, 60),
      name: limitText(profile.name, 80) || I18n.t("未命名设备"),
      nameUpdatedAt: Number(profile.nameUpdatedAt) || now,
      platform: limitText(profile.platform, 40),
      publicIp: limitText(profile.publicIp, 80),
      updatedAt: now,
      version: SCHEMA_VERSION
    };

    await storageSet(chrome.storage.sync, { [ownKey]: record });
    syncResult[ownKey] = record;
  }

  return {
    device: profile,
    devices: buildDeviceList(profile, syncResult)
  };
}

async function renameDevice(message) {
  const deviceId = limitText(message.deviceId, 80);
  const name = limitText(message.name, 80);
  if (!deviceId || !name) {
    throw new Error(I18n.t("设备名称无效"));
  }

  let profile = await getLocalDeviceProfile();
  const now = Date.now();
  if (deviceId === profile.id) {
    profile = {
      ...profile,
      customName: true,
      name,
      nameUpdatedAt: now,
      updatedAt: now
    };
    await storageSet(chrome.storage.local, {
      [DEVICE_PROFILE_KEY]: profile
    });
  }

  const syncResult = await storageGet(chrome.storage.sync, null).catch(() => ({}));
  const key = deviceSyncKey(deviceId);
  const existing = syncResult[key];
  if (!existing && deviceId !== profile.id) {
    throw new Error(I18n.t("设备记录不存在"));
  }
  const record = {
    browser: limitText(existing?.browser || profile.browser, 40),
    checkpoint: Number(existing?.checkpoint) || now,
    id: deviceId,
    lastSeenAt: Number(existing?.lastSeenAt) || now,
    localIp: limitText(existing?.localIp || profile.localIp, 60),
    name,
    nameUpdatedAt: now,
    platform: limitText(existing?.platform || profile.platform, 40),
    publicIp: limitText(existing?.publicIp || profile.publicIp, 80),
    updatedAt: now,
    version: SCHEMA_VERSION
  };
  await storageSet(chrome.storage.sync, { [key]: record });
  syncResult[key] = record;

  return {
    device: profile,
    devices: buildDeviceList(profile, syncResult)
  };
}

function episodeRecordFromSnapshot(
  record,
  snapshot,
  existing,
  device,
  completed
) {
  const episodeLabel =
    record.episodeSource === "manual"
      ? record.episodeLabel
      : snapshot.episodeLabel || record.episodeLabel;
  const identity =
    Core.normalizeText(episodeLabel) ||
    Core.normalizeText(snapshot.url) ||
    Core.normalizeText(record.url) ||
    "episode";
  const episodeId = episodeIdFor(record.id, identity);

  return sanitizeEpisodeRecord({
    completed:
      Boolean(existing && existing.completed) ||
      Boolean(completed) ||
      Boolean(snapshot.ended) ||
      (snapshot.duration > 0 &&
        snapshot.duration - snapshot.currentTime <= 1),
    deviceBrowser: device.browser,
    deviceId: device.id,
    deviceIp: device.localIp,
    deviceName: device.name,
    devicePlatform: device.platform,
    devicePublicIp: device.publicIp,
    duration: snapshot.duration || record.duration,
    episodeLabel,
    firstSeenAt: existing ? existing.firstSeenAt : Date.now(),
    id: episodeId,
    pageTitle: snapshot.pageTitle || record.pageTitle,
    position: snapshot.currentTime,
    showId: record.id,
    updatedAt: Date.now(),
    url: snapshot.url || record.url
  });
}

async function getEpisodeRecord(episodeId) {
  const syncKey = syncKeyForEpisode(episodeId);
  const localKey = localKeyForEpisode(episodeId);
  const [syncResult, localResult] = await Promise.all([
    storageGet(chrome.storage.sync, syncKey).catch(() => ({})),
    storageGet(chrome.storage.local, localKey).catch(() => ({}))
  ]);
  const synced = syncResult[syncKey];
  const local = localResult[localKey];

  if (synced && local) {
    return Number(local.updatedAt) > Number(synced.updatedAt) ? local : synced;
  }
  return synced || local || null;
}

async function setSyncIssue(error) {
  const value =
    error == null
      ? null
      : {
          at: Date.now(),
          message: limitText(error.message || String(error), 200)
        };
  try {
    await storageSet(chrome.storage.local, { [SYNC_ISSUE_KEY]: value });
  } catch (_storageError) {
    // Never let a sync status update interrupt playback tracking.
  }
}

async function writeRecord(record, episodeRecord) {
  const normalized = sanitizeRecord(record);
  const episode = episodeRecord
    ? sanitizeEpisodeRecord(episodeRecord)
    : null;
  const localValues = {
    [localKeyFor(normalized.id)]: normalized
  };
  if (episode) {
    localValues[localKeyForEpisode(episode.id)] = episode;
  }
  await storageSet(chrome.storage.local, localValues);

  const syncValues = {
    [syncKeyFor(normalized.id)]: normalized
  };
  if (episode) {
    syncValues[syncKeyForEpisode(episode.id)] = episode;
  }

  try {
    await storageSet(chrome.storage.sync, syncValues);
    await setSyncIssue(null);
    return { episode, record: normalized, synced: true };
  } catch (error) {
    await setSyncIssue(error);
    return { episode, record: normalized, synced: false };
  }
}

async function writeLatestEpisodeState(state) {
  const normalized = sanitizeLatestEpisodeState(state);
  if (!normalized.showId) {
    throw new Error(I18n.t("追踪记录不存在"));
  }

  await storageSet(chrome.storage.local, {
    [latestLocalKeyFor(normalized.showId)]: normalized
  });
  try {
    await storageSet(chrome.storage.sync, {
      [latestSyncKeyFor(normalized.showId)]: normalized
    });
    return { state: normalized, synced: true };
  } catch (error) {
    await setSyncIssue(error);
    return { state: normalized, synced: false };
  }
}

const SHOW_STATUS_MERGE_FIELDS = [
  "status",
  "statusUpdatedAt",
  "favorite",
  "favoriteAt",
  "cold",
  "coldAt",
  "completed",
  "completedAt"
];

const SHOW_METADATA_MERGE_FIELDS = [
  "metadataUpdatedAt",
  "name"
];

const SHOW_EPISODE_MERGE_FIELDS = [
  "episodeLabel",
  "episodeSource"
];

const SHOW_SKIP_MERGE_FIELDS = [
  "skipEndingSeconds",
  "skipIntroSeconds",
  "skipUpdatedAt"
];

const SHOW_PROGRESS_MERGE_FIELDS = [
  "duration",
  "episodeCompleted",
  "id",
  "pageTitle",
  "position",
  "progress",
  "progressUpdatedAt",
  "seriesKey",
  "site",
  "siteLabel",
  "url"
];

function pickNewerShowGroup(left, right, timeField, fields) {
  const readTime =
    typeof timeField === "function"
      ? timeField
      : (record) => Number(record[timeField] || 0);
  const timeDifference = readTime(left) - readTime(right);
  if (timeDifference !== 0) {
    return timeDifference > 0 ? left : right;
  }
  const leftFingerprint = JSON.stringify(
    fields.map((field) => left[field] ?? null)
  );
  const rightFingerprint = JSON.stringify(
    fields.map((field) => right[field] ?? null)
  );
  return leftFingerprint >= rightFingerprint ? left : right;
}

function mergeShowRecords(first, second) {
  const left = sanitizeRecord(first);
  const right = sanitizeRecord(second);
  const progressSource = pickNewerShowGroup(
    left,
    right,
    "progressUpdatedAt",
    SHOW_PROGRESS_MERGE_FIELDS
  );
  const statusSource = pickNewerShowGroup(
    left,
    right,
    "statusUpdatedAt",
    SHOW_STATUS_MERGE_FIELDS
  );
  const hasMetadataTimestamp = Boolean(
    Number(left.metadataUpdatedAt) || Number(right.metadataUpdatedAt)
  );
  const metadataSource = hasMetadataTimestamp
    ? pickNewerShowGroup(
        left,
        right,
        "metadataUpdatedAt",
        SHOW_METADATA_MERGE_FIELDS
      )
    : progressSource;
  const episodeSource = pickNewerShowGroup(
    left,
    right,
    (record) =>
      Math.max(
        Number(record.progressUpdatedAt) || 0,
        Number(record.metadataUpdatedAt) || 0
      ),
    SHOW_EPISODE_MERGE_FIELDS
  );
  const hasSkipTimestamp = Boolean(
    Number(left.skipUpdatedAt) || Number(right.skipUpdatedAt)
  );
  const skipSource = hasSkipTimestamp
    ? pickNewerShowGroup(
        left,
        right,
        "skipUpdatedAt",
        SHOW_SKIP_MERGE_FIELDS
      )
    : progressSource;
  const statusFields = {};
  for (const field of SHOW_STATUS_MERGE_FIELDS) {
    statusFields[field] = statusSource[field];
  }
  const metadataFields = {};
  for (const field of SHOW_METADATA_MERGE_FIELDS) {
    metadataFields[field] = metadataSource[field];
  }
  const episodeFields = {};
  for (const field of SHOW_EPISODE_MERGE_FIELDS) {
    episodeFields[field] = episodeSource[field];
  }
  const skipFields = {};
  for (const field of SHOW_SKIP_MERGE_FIELDS) {
    skipFields[field] = skipSource[field];
  }
  const maxWatchedEpisodeNumber = Math.max(
    Number(left.maxWatchedEpisodeNumber) || 0,
    Number(right.maxWatchedEpisodeNumber) || 0
  );
  return sanitizeRecord({
    ...progressSource,
    ...statusFields,
    ...metadataFields,
    ...episodeFields,
    ...skipFields,
    maxWatchedEpisodeLabel:
      maxWatchedEpisodeNumber > 0
        ? Core.episodeLabelFromNumber(maxWatchedEpisodeNumber)
        : "",
    maxWatchedEpisodeNumber,
    progressUpdatedAt: progressSource.progressUpdatedAt,
    updatedAt: Math.max(
      Number(progressSource.progressUpdatedAt) || 0,
      Number(statusSource.statusUpdatedAt) || 0,
      Number(metadataSource.metadataUpdatedAt) || 0,
      Number(skipSource.skipUpdatedAt) || 0
    )
  });
}

function showRecordsEqual(first, second) {
  return (
    JSON.stringify(sanitizeRecord(first)) ===
    JSON.stringify(sanitizeRecord(second))
  );
}

async function getRecord(showId) {
  const key = syncKeyFor(showId);
  const localKey = localKeyFor(showId);
  const [syncResult, localResult] = await Promise.all([
    storageGet(chrome.storage.sync, key).catch(() => ({})),
    storageGet(chrome.storage.local, localKey).catch(() => ({}))
  ]);
  const synced = syncResult[key];
  const local = localResult[localKey];

  if (synced && local) {
    return mergeShowRecords(local, synced);
  }
  return synced || local || null;
}

function collectRecords(stored, prefix) {
  const records = [];
  for (const [key, value] of Object.entries(stored || {})) {
    if (key.startsWith(prefix) && value && value.id) {
      records.push(value);
    }
  }
  return records;
}

function collectEpisodes(stored, prefix) {
  const episodes = [];
  for (const [key, value] of Object.entries(stored || {})) {
    if (key.startsWith(prefix) && value && value.id && value.showId) {
      episodes.push({
        ...value,
        storageKey: key
      });
    }
  }
  return episodes;
}

function collectLatestEpisodeStates(stored, prefix) {
  const states = [];
  for (const [key, value] of Object.entries(stored || {})) {
    if (key.startsWith(prefix) && value && value.showId) {
      states.push({
        ...sanitizeLatestEpisodeState(value),
        storageKey: key
      });
    }
  }
  return states;
}

async function readLocalShows() {
  const result = await storageGet(chrome.storage.local, null);
  return collectRecords(result, LOCAL_SHOW_PREFIX);
}

async function readLocalEpisodes() {
  const result = await storageGet(chrome.storage.local, null);
  return collectEpisodes(result, EPISODE_LOCAL_PREFIX);
}

function buildCloudMergePayload(syncData, localData) {
  const payload = {};
  let pending = 0;

  for (const record of collectRecords(localData, LOCAL_SHOW_PREFIX)) {
    const normalized = sanitizeRecord(record);
    const key = syncKeyFor(normalized.id);
    const cloudRecord = syncData[key];
    const merged = cloudRecord
      ? mergeShowRecords(normalized, cloudRecord)
      : normalized;
    if (!cloudRecord || !showRecordsEqual(merged, cloudRecord)) {
      payload[key] = merged;
      pending += 1;
    }
  }

  for (const episode of collectEpisodes(localData, EPISODE_LOCAL_PREFIX)) {
    const normalized = sanitizeEpisodeRecord(episode);
    const key = syncKeyForEpisode(normalized.id);
    const cloudRecord = syncData[key];
    if (
      !cloudRecord ||
      Number(normalized.updatedAt) > Number(cloudRecord.updatedAt)
    ) {
      payload[key] = normalized;
      pending += 1;
    }
  }

  for (const state of collectLatestEpisodeStates(
    localData,
    LATEST_EPISODE_LOCAL_PREFIX
  )) {
    const normalized = sanitizeLatestEpisodeState(state);
    const key = latestSyncKeyFor(normalized.showId);
    const cloudRecord = syncData[key];
    if (
      !cloudRecord ||
      Number(normalized.updatedAt) > Number(cloudRecord.updatedAt)
    ) {
      payload[key] = normalized;
      pending += 1;
    }
  }

  return { payload, pending };
}

function buildLocalMirrorPayload(syncData, localData) {
  const payload = {};

  for (const record of collectRecords(syncData, SYNC_SHOW_PREFIX)) {
    const normalized = sanitizeRecord(record);
    const key = localKeyFor(normalized.id);
    const localRecord = localData[key];
    const merged = localRecord
      ? mergeShowRecords(localRecord, normalized)
      : normalized;
    if (!localRecord || !showRecordsEqual(merged, localRecord)) {
      payload[key] = merged;
    }
  }

  for (const episode of collectEpisodes(syncData, EPISODE_SYNC_PREFIX)) {
    const normalized = sanitizeEpisodeRecord(episode);
    const key = localKeyForEpisode(normalized.id);
    const localRecord = localData[key];
    if (
      !localRecord ||
      Number(normalized.updatedAt) > Number(localRecord.updatedAt)
    ) {
      payload[key] = normalized;
    }
  }

  for (const state of collectLatestEpisodeStates(
    syncData,
    LATEST_EPISODE_SYNC_PREFIX
  )) {
    const normalized = sanitizeLatestEpisodeState(state);
    const key = latestLocalKeyFor(normalized.showId);
    const localRecord = localData[key];
    if (
      !localRecord ||
      Number(normalized.updatedAt) > Number(localRecord.updatedAt)
    ) {
      payload[key] = normalized;
    }
  }

  return payload;
}

async function synchronizeStorage(options) {
  const settings = options || {};
  const startedAt = Date.now();
  let syncData;
  let localData;

  try {
    [syncData, localData] = await Promise.all([
      storageGet(chrome.storage.sync, null),
      storageGet(chrome.storage.local, null)
    ]);
  } catch (error) {
    await setSyncIssue(error);
    return {
      cloudEpisodes: 0,
      cloudShows: 0,
      devices: [],
      error: error.message || String(error),
      lastSyncAt: startedAt,
      pending: 0,
      status: "error"
    };
  }

  const pullPayload = buildLocalMirrorPayload(syncData, localData);
  if (Object.keys(pullPayload).length) {
    try {
      await storageSet(chrome.storage.local, pullPayload);
      localData = { ...localData, ...pullPayload };
    } catch (error) {
      await setSyncIssue(error);
    }
  }

  let merge = buildCloudMergePayload(syncData, localData);
  if (merge.pending > 0) {
    try {
      // Pull once more immediately before writing so an older local cache
      // cannot overwrite a cloud record that arrived during the merge.
      syncData = await storageGet(chrome.storage.sync, null);
      const latestPull = buildLocalMirrorPayload(syncData, localData);
      if (Object.keys(latestPull).length) {
        await storageSet(chrome.storage.local, latestPull);
        localData = { ...localData, ...latestPull };
      }
      merge = buildCloudMergePayload(syncData, localData);
      if (merge.pending > 0) {
        await storageSet(chrome.storage.sync, merge.payload);
      }
      await setSyncIssue(null);
    } catch (error) {
      await setSyncIssue(error);
      return {
        cloudEpisodes: collectEpisodes(syncData, EPISODE_SYNC_PREFIX).length,
        cloudShows: collectRecords(syncData, SYNC_SHOW_PREFIX).length,
        devices: [],
        error: error.message || String(error),
        lastSyncAt: startedAt,
        pending: merge.pending,
        status: "error"
      };
    }
  } else {
    await setSyncIssue(null);
  }

  const deviceState = await touchDeviceHeartbeat({
    force: Boolean(settings.forceDeviceHeartbeat)
  }).catch(() => null);
  const finalSyncData = await storageGet(chrome.storage.sync, null).catch(
    () => syncData
  );
  const finalPull = buildLocalMirrorPayload(finalSyncData, localData);
  if (Object.keys(finalPull).length) {
    await storageSet(chrome.storage.local, finalPull).catch(() => {});
    localData = { ...localData, ...finalPull };
  }
  const finalMerge = buildCloudMergePayload(finalSyncData, localData);
  const localState = await storageGet(
    chrome.storage.local,
    SYNC_ISSUE_KEY
  ).catch(() => ({}));
  const syncIssue = localState[SYNC_ISSUE_KEY] || null;

  return {
    cloudEpisodes: collectEpisodes(finalSyncData, EPISODE_SYNC_PREFIX).length,
    cloudShows: collectRecords(finalSyncData, SYNC_SHOW_PREFIX).length,
    device: deviceState ? deviceState.device : null,
    devices: deviceState ? deviceState.devices : [],
    lastSyncAt: Date.now(),
    pending: finalMerge.pending,
    status: syncIssue || finalMerge.pending > 0 ? "pending" : "synced"
  };
}

async function getAllRecords() {
  const [syncResult, localResult] = await Promise.all([
    storageGet(chrome.storage.sync, null).catch(() => ({})),
    storageGet(chrome.storage.local, null).catch(() => ({}))
  ]);

  const recordsById = new Map();
  for (const record of [
    ...collectRecords(syncResult, SYNC_SHOW_PREFIX),
    ...collectRecords(localResult, LOCAL_SHOW_PREFIX)
  ]) {
    const current = recordsById.get(record.id);
    recordsById.set(
      record.id,
      current
        ? mergeShowRecords(current, record)
        : sanitizeRecord(record)
    );
  }

  return Array.from(recordsById.values()).sort(
    (left, right) => Number(right.updatedAt) - Number(left.updatedAt)
  );
}

async function getAllEpisodes() {
  const [syncResult, localResult] = await Promise.all([
    storageGet(chrome.storage.sync, null).catch(() => ({})),
    storageGet(chrome.storage.local, null).catch(() => ({}))
  ]);

  const episodesById = new Map();
  for (const episode of [
    ...collectEpisodes(syncResult, EPISODE_SYNC_PREFIX),
    ...collectEpisodes(localResult, EPISODE_LOCAL_PREFIX)
  ]) {
    const current = episodesById.get(episode.id);
    if (!current || Number(episode.updatedAt) > Number(current.updatedAt)) {
      episodesById.set(episode.id, {
        ...sanitizeEpisodeRecord(episode),
        storageKey: episode.storageKey
      });
    }
  }

  return Array.from(episodesById.values()).sort(
    (left, right) => Number(right.updatedAt) - Number(left.updatedAt)
  );
}

async function getAllLatestEpisodeStates() {
  const [syncResult, localResult] = await Promise.all([
    storageGet(chrome.storage.sync, null).catch(() => ({})),
    storageGet(chrome.storage.local, null).catch(() => ({}))
  ]);

  const statesByShowId = new Map();
  for (const state of [
    ...collectLatestEpisodeStates(syncResult, LATEST_EPISODE_SYNC_PREFIX),
    ...collectLatestEpisodeStates(localResult, LATEST_EPISODE_LOCAL_PREFIX)
  ]) {
    const current = statesByShowId.get(state.showId);
    if (!current || Number(state.updatedAt) > Number(current.updatedAt)) {
      statesByShowId.set(state.showId, state);
    }
  }

  return Array.from(statesByShowId.values());
}

async function getLatestEpisodeState(showId) {
  const syncKey = latestSyncKeyFor(showId);
  const localKey = latestLocalKeyFor(showId);
  const [syncResult, localResult] = await Promise.all([
    storageGet(chrome.storage.sync, syncKey).catch(() => ({})),
    storageGet(chrome.storage.local, localKey).catch(() => ({}))
  ]);
  const synced = syncResult[syncKey];
  const local = localResult[localKey];
  if (!synced && !local) {
    return null;
  }
  const selected =
    synced &&
    (!local || Number(synced.updatedAt) >= Number(local.updatedAt))
      ? synced
      : local;
  return sanitizeLatestEpisodeState(selected);
}

async function reconcileMaxWatchedEpisodes(records, episodes) {
  const maxByShowId = new Map();
  for (const episode of episodes) {
    const number = Core.parseEpisodeNumber(episode.episodeLabel);
    if (number != null) {
      maxByShowId.set(
        episode.showId,
        Math.max(number, maxByShowId.get(episode.showId) || 0)
      );
    }
  }

  return Promise.all(
    records.map(async (record) => {
      const maxFromHistory = maxByShowId.get(record.id) || 0;
      if (maxFromHistory <= Number(record.maxWatchedEpisodeNumber || 0)) {
        return record;
      }

      const result = await writeRecord(
        sanitizeRecord({
          ...record,
          maxWatchedEpisodeLabel:
            Core.episodeLabelFromNumber(maxFromHistory),
          maxWatchedEpisodeNumber: maxFromHistory
        })
      );
      return result.record;
    })
  );
}

function presentRecordWithLatest(record, latestState) {
  const latest = latestState
    ? sanitizeLatestEpisodeState(latestState)
    : null;
  return {
    ...record,
    hasNewEpisode: Boolean(
      latest &&
        latest.episodeNumber >
          Number(record.maxWatchedEpisodeNumber || 0)
    ),
    latestCheckError: latest?.error || "",
    latestCheckedAt: Number(latest?.checkedAt) || 0,
    latestEpisodeConfidence: Number(latest?.confidence) || 0,
    latestEpisodeDetectedAt: Number(latest?.detectedAt) || 0,
    latestEpisodeLabel: latest?.episodeLabel || "",
    latestEpisodeNumber: Number(latest?.episodeNumber) || 0,
    latestEpisodeSource: latest?.source || "",
    latestEpisodeStatus: latest?.status || "unknown",
    latestEpisodeUrl: latest?.url || ""
  };
}

function presentRecordsWithLatest(records, latestStates) {
  const latestByShowId = new Map(
    latestStates.map((state) => [state.showId, state])
  );
  return records.map((record) =>
    presentRecordWithLatest(record, latestByShowId.get(record.id))
  );
}

async function updateLatestUpdateBadge() {
  const [rawRecords, episodes, latestStates, sessions] = await Promise.all([
    getAllRecords(),
    getAllEpisodes(),
    getAllLatestEpisodeStates(),
    loadSessions().catch(() => ({}))
  ]);
  const records = await reconcileMaxWatchedEpisodes(rawRecords, episodes);
  const hasUpdates = presentRecordsWithLatest(
    records,
    latestStates
  ).some((record) => record.hasNewEpisode);
  const text = hasUpdates ? "NEW" : "";
  if (text === latestUpdateBadgeText) {
    return hasUpdates;
  }

  latestUpdateBadgeText = text;
  try {
    const color = hasUpdates ? "#ff6b57" : "#f4b860";
    chrome.action.setBadgeBackgroundColor({ color });
    chrome.action.setBadgeText({ text });
    for (const tabId of Object.keys(sessions).map(Number).filter(Boolean)) {
      chrome.action.setBadgeBackgroundColor({ color, tabId });
      chrome.action.setBadgeText({
        tabId,
        text: hasUpdates ? "NEW" : "ON"
      });
    }
  } catch (_error) {
    // Badge updates must not interrupt tracking or synchronization.
  }
  return hasUpdates;
}

async function fetchLatestEpisodeFromPage(record) {
  if (typeof fetch !== "function") {
    throw new Error(I18n.t("当前环境无法检查网站更新"));
  }
  if (!/^https?:\/\//i.test(record.url || "")) {
    throw new Error(I18n.t("没有可检查的观看页面"));
  }

  const controller =
    typeof AbortController === "function"
      ? new AbortController()
      : null;
  const timer = setTimeout(() => {
    controller?.abort();
  }, LATEST_EPISODE_FETCH_TIMEOUT_MS);

  try {
    const response = await fetch(record.url, {
      cache: "no-store",
      credentials: "include",
      redirect: "follow",
      signal: controller?.signal
    });
    if (!response || !response.ok) {
      throw new Error(
        I18n.t("网站返回错误 {status}", {
          status: Number(response && response.status) || 0
        })
      );
    }
    return await response.text();
  } finally {
    clearTimeout(timer);
  }
}

async function fetchBilibiliSeasonEpisodeUrl(seasonId, episodeNumber) {
  if (typeof fetch !== "function") {
    return "";
  }
  const normalizedSeasonId = String(seasonId || "").match(/^ss?(\d+)$/i);
  const numericSeasonId = normalizedSeasonId
    ? normalizedSeasonId[1]
    : String(seasonId || "").match(/^\d+$/)
      ? String(seasonId)
      : "";
  const targetNumber = Number(episodeNumber);
  if (!numericSeasonId || !Number.isInteger(targetNumber) || targetNumber <= 0) {
    return "";
  }
  const controller =
    typeof AbortController === "function"
      ? new AbortController()
      : null;
  const timer = setTimeout(() => {
    controller?.abort();
  }, LATEST_EPISODE_FETCH_TIMEOUT_MS);
  try {
    const response = await fetch(
      `https://api.bilibili.com/pgc/view/web/season?season_id=${numericSeasonId}`,
      {
        cache: "no-store",
        redirect: "follow",
        signal: controller?.signal
      }
    );
    if (!response || !response.ok || typeof response.json !== "function") {
      return "";
    }
    const payload = await response.json();
    if (!payload || Number(payload.code) !== 0 || !payload.result) {
      return "";
    }
    const episodes = Array.isArray(payload.result.episodes)
      ? payload.result.episodes
      : [];
    const match = episodes.find((episode) => {
      if (!episode || typeof episode !== "object") {
        return false;
      }
      let number = Core.parseEpisodeNumber(
        episode.show_title || episode.long_title || ""
      );
      if (number == null) {
        const numericTitle = String(episode.title || "").match(
          /^\s*(\d{1,4})\s*$/
        );
        number = numericTitle ? Number(numericTitle[1]) : null;
      }
      return Number(number) === targetNumber;
    });
    if (!match) {
      return "";
    }
    const link = String(match.link || match.share_url || "").trim();
    if (/^https?:\/\//i.test(link)) {
      return link;
    }
    const episodeId = match.ep_id ?? match.id;
    return episodeId
      ? `https://www.bilibili.com/bangumi/play/ep${episodeId}`
      : "";
  } catch (_error) {
    return "";
  } finally {
    clearTimeout(timer);
  }
}

function extractReliableLatestEpisode(html, options) {
  if (!EpisodeDiscovery || !EpisodeDiscovery.extractLatestEpisode) {
    throw new Error(I18n.t("当前环境无法检查网站更新"));
  }
  const discovery = EpisodeDiscovery.extractLatestEpisode(html, options);
  if (
    !discovery ||
    Number(discovery.confidence) < MIN_LATEST_EPISODE_CONFIDENCE
  ) {
    throw new Error(I18n.t("未找到分集信息"));
  }
  return discovery;
}

async function reopenCompletedShowForNewEpisode(
  currentRecord,
  discoveredNumber
) {
  const normalizedRecord = sanitizeRecord(currentRecord);
  const discoveredBeyondWatched =
    discoveredNumber >
    Number(normalizedRecord.maxWatchedEpisodeNumber || 0);
  if (
    !normalizedRecord.completed ||
    !discoveredBeyondWatched
  ) {
    return { reopened: false, synced: true };
  }

  const reopenedAt = Math.max(
    Date.now(),
    Number(normalizedRecord.updatedAt || 0) + 1
  );
  const reopened = await writeRecord(
    sanitizeRecord({
      ...normalizedRecord,
      cold: false,
      coldAt: 0,
      completed: false,
      completedAt: 0,
      favorite: false,
      favoriteAt: 0,
      status: "normal",
      statusUpdatedAt: reopenedAt,
      updatedAt: reopenedAt
    })
  );
  return {
    reopened: true,
    synced: reopened.synced
  };
}

async function saveLatestEpisodeCheckResult(
  record,
  currentState,
  discovery,
  error,
  options
) {
  const settings = options || {};
  const now = Date.now();
  const previousNumber = Number(currentState?.episodeNumber) || 0;
  const discoveredNumber = Number(discovery?.number) || 0;
  const hasDiscovery = Boolean(
    discovery && !error && discoveredNumber > 0
  );
  const nextNumber = hasDiscovery
    ? settings.allowCorrection
      ? discoveredNumber
      : Math.max(previousNumber, discoveredNumber)
    : previousNumber;
  const hasNewNumber = Boolean(
    hasDiscovery && discoveredNumber > previousNumber
  );
  const nextUrl = hasDiscovery
    ? discovery.url && /^https?:\/\//i.test(discovery.url)
      ? discovery.url
      : nextNumber === previousNumber
        ? currentState?.url || ""
        : ""
    : currentState?.url || "";

  let deferredSync = 0;
  if (hasNewNumber) {
    const reopened = await reopenCompletedShowForNewEpisode(
      record,
      discoveredNumber
    );
    if (!reopened.synced) {
      deferredSync += 1;
    }
  }

  const result = await writeLatestEpisodeState({
    checkedAt: now,
    confidence: hasDiscovery
      ? discovery.confidence
      : currentState?.confidence || 0,
    detectedAt: hasNewNumber
      ? now
      : currentState?.detectedAt || 0,
    episodeLabel:
      nextNumber > 0
        ? Core.episodeLabelFromNumber(nextNumber)
        : "",
    episodeNumber: nextNumber,
    error: error || "",
    id: record.id,
    showId: record.id,
    source: hasDiscovery
      ? discovery.source
      : currentState?.source || "",
    status: error ? "error" : "ok",
    updatedAt: now,
    url: nextUrl
  });
  if (!result.synced) {
    deferredSync += 1;
  }
  return {
    corrected: hasDiscovery && nextNumber !== previousNumber,
    deferredSync,
    hasNewNumber,
    state: result.state,
    updated: hasNewNumber, // Preserve the existing background-check counter.
  };
}

function readPageDiscoverySourceInMainWorld() {
  return {
    html: document.documentElement
      ? document.documentElement.outerHTML.slice(0, 2500000)
      : "",
    url: location.href || ""
  };
}

async function readPageDiscoverySourceFromTab(tabId) {
  try {
    const results = await executeScript({
      target: { tabId: Number(tabId) },
      func: readPageDiscoverySourceInMainWorld
    });
    const topFrame =
      results.find((item) => Number(item.frameId) === 0) ||
      results[0] ||
      null;
    const source = topFrame && topFrame.result;
    if (!source || typeof source.html !== "string") {
      return null;
    }
    return {
      html: source.html,
      url: /^https?:\/\//i.test(source.url || "") ? source.url : ""
    };
  } catch (_error) {
    return null;
  }
}

async function refreshLatestEpisodeFromVisitedTab(
  tabId,
  record,
  fallbackUrl
) {
  const numericTabId = Number(tabId);
  if (!numericTabId || !record || !record.id) {
    return { corrected: false, ok: false, skipped: true };
  }
  if (latestPageCorrectionChecks.has(numericTabId)) {
    return latestPageCorrectionChecks.get(numericTabId);
  }

  const check = (async () => {
    const source = await readPageDiscoverySourceFromTab(numericTabId);
    if (!source || !source.html) {
      return { corrected: false, ok: false, skipped: true };
    }
    const pageUrl = source.url || fallbackUrl || record.url || "";
    if (!/^https?:\/\//i.test(pageUrl)) {
      return { corrected: false, ok: false, skipped: true };
    }

    let discovery = null;
    let error = null;
    try {
      discovery = extractReliableLatestEpisode(source.html, {
        currentUrl: pageUrl,
        seriesName: record.name
      });
    } catch (parseError) {
      error =
        parseError instanceof Error
          ? parseError.message
          : String(parseError);
    }

    const currentRecord = (await getRecord(record.id)) || record;
    const currentState = await getLatestEpisodeState(record.id);
    const saved = await saveLatestEpisodeCheckResult(
      currentRecord,
      currentState,
      discovery,
      error,
      { allowCorrection: true }
    );
    await updateLatestUpdateBadge().catch(() => {});
    return {
      corrected: saved.corrected,
      deferredSync: saved.deferredSync,
      error: error || "",
      ok: !error,
      state: saved.state
    };
  })();

  latestPageCorrectionChecks.set(numericTabId, check);
  try {
    return await check;
  } finally {
    latestPageCorrectionChecks.delete(numericTabId);
  }
}

async function checkLatestEpisodes(options) {
  const settings = options || {};
  if (latestEpisodeCheckPromise) {
    return latestEpisodeCheckPromise;
  }

  const check = (async () => {
    const now = Date.now();
    const [rawRecords, storedEpisodes, initialStates] = await Promise.all([
      getAllRecords(),
      getAllEpisodes(),
      getAllLatestEpisodeStates()
    ]);
    const records = await reconcileMaxWatchedEpisodes(
      rawRecords,
      storedEpisodes
    );
    const statesByShowId = new Map(
      initialStates.map((state) => [state.showId, state])
    );
    const candidates = records.filter((record) => {
      if (!/^https?:\/\//i.test(record.url || "")) {
        return false;
      }
      if (settings.force) {
        return true;
      }
      const state = statesByShowId.get(record.id);
      return (
        !state ||
        now - Number(state.checkedAt || 0) >=
          LATEST_EPISODE_CHECK_INTERVAL_MS
      );
    });

    let checked = 0;
    let failed = 0;
    let updated = 0;
    let deferredSync = 0;

    for (const record of candidates) {
      checked += 1;
      let discovery = null;
      let error = null;
      try {
        const html = await fetchLatestEpisodeFromPage(record);
        discovery = extractReliableLatestEpisode(html, {
          currentUrl: record.url,
          seriesName: record.name
        });
      } catch (fetchError) {
        error =
          fetchError instanceof Error
            ? fetchError.message
            : String(fetchError);
      }

      const currentRecord = await getRecord(record.id);
      if (!currentRecord) {
        continue;
      }

      const currentState = await getLatestEpisodeState(record.id);
      const saved = await saveLatestEpisodeCheckResult(
        currentRecord,
        currentState,
        discovery,
        error,
        { allowCorrection: false }
      );
      deferredSync += saved.deferredSync;
      if (saved.hasNewNumber) {
        updated += 1;
      }
      if (error) {
        failed += 1;
      }
    }

    await updateLatestUpdateBadge().catch(() => {});
    return {
      checked,
      deferredSync,
      failed,
      ok: true,
      updated
    };
  })();

  latestEpisodeCheckPromise = check.finally(() => {
    latestEpisodeCheckPromise = null;
  });
  return latestEpisodeCheckPromise;
}

function synthesizeCurrentEpisodes(records, episodes) {
  const existingEpisodes = new Set(
    episodes.map(
      (episode) =>
        `${episode.showId}|${Core.normalizeText(episode.episodeLabel).toLocaleLowerCase()}`
    )
  );
  const synthesized = [];

  for (const record of records) {
    const episodeKey = `${record.id}|${Core.normalizeText(
      record.episodeLabel
    ).toLocaleLowerCase()}`;
    if (!record.episodeLabel || existingEpisodes.has(episodeKey)) {
      continue;
    }
    const identity = Core.normalizeText(record.episodeLabel) || record.url;
    synthesized.push({
      completed: Boolean(record.episodeCompleted),
      duration: record.duration,
      episodeLabel: record.episodeLabel,
      firstSeenAt: record.updatedAt,
      id: episodeIdFor(record.id, identity),
      pageTitle: record.pageTitle,
      position: record.position,
      progress: record.progress,
      showId: record.id,
      storageKey: null,
      synthesized: true,
      updatedAt: record.updatedAt,
      url: record.url,
      version: SCHEMA_VERSION
    });
  }

  return [...episodes, ...synthesized].sort(
    (left, right) => Number(right.updatedAt) - Number(left.updatedAt)
  );
}

async function getLibraryState() {
  const syncState = await synchronizeStorage();
  const [rawRecords, storedEpisodes, latestStates, settings] =
    await Promise.all([
    getAllRecords(),
    getAllEpisodes(),
    getAllLatestEpisodeStates(),
    getAppSettings()
  ]);
  const records = await reconcileMaxWatchedEpisodes(
    rawRecords,
    storedEpisodes
  );
  const episodes = synthesizeCurrentEpisodes(records, storedEpisodes);
  const shows = presentRecordsWithLatest(records, latestStates);
  const localState = await storageGet(chrome.storage.local, SYNC_ISSUE_KEY).catch(
    () => ({})
  );
  await updateLatestUpdateBadge().catch(() => {});

  return {
    episodes,
    device: syncState.device,
    devices: syncState.devices,
    ok: true,
    settings,
    shows,
    syncIssue: localState[SYNC_ISSUE_KEY] || null,
    syncState
  };
}

// This function is serialized into every frame by chrome.scripting.executeScript.
// Keep it self-contained: it cannot reference background.js variables.
function inspectFrameInMainWorld() {
  const normalize = (value) =>
    String(value == null ? "" : value).replace(/\s+/g, " ").trim();

  const readText = (selectors) => {
    for (const selector of selectors) {
      let elements;
      try {
        elements = document.querySelectorAll(selector);
      } catch (_error) {
        continue;
      }
      for (const element of elements) {
        const text = normalize(element.textContent);
        const style = getComputedStyle(element);
        if (
          text &&
          style.display !== "none" &&
          style.visibility !== "hidden" &&
          element.getClientRects().length > 0
        ) {
          return text;
        }
      }
    }
    return "";
  };

  const readPresenceText = (selectors) => {
    for (const selector of selectors) {
      let elements;
      try {
        elements = document.querySelectorAll(selector);
      } catch (_error) {
        continue;
      }
      for (const element of elements) {
        const text = normalize(element.textContent);
        if (text) {
          return text;
        }
      }
    }
    return "";
  };

  const readMeta = (name) => {
    const element =
      document.querySelector(`meta[property="${name}"]`) ||
      document.querySelector(`meta[name="${name}"]`);
    return normalize(element && element.content);
  };

  const readBilibiliSeasonInfo = () => {
    if (!/(^|\.)bilibili\.com$/i.test(location.hostname || "")) {
      return null;
    }
    const script = document.getElementById("__NEXT_DATA__");
    if (!script || !script.textContent) {
      return null;
    }
    let root;
    try {
      root = JSON.parse(script.textContent);
    } catch (_error) {
      return null;
    }
    const findSeasonData = (value, depth) => {
      if (!value || typeof value !== "object" || depth > 12) {
        return null;
      }
      if (
        !Array.isArray(value) &&
        value.season_id != null &&
        Array.isArray(value.seasons) &&
        (Array.isArray(value.episodes) ||
          value.title ||
          value.season_title)
      ) {
        return value;
      }
      for (const key of Object.keys(value)) {
        const found = findSeasonData(value[key], depth + 1);
        if (found) {
          return found;
        }
      }
      return null;
    };
    const data = findSeasonData(root, 0);
    if (!data) {
      return null;
    }
    const seasonIdNumber = String(data.season_id || "").trim();
    if (!/^\d+$/.test(seasonIdNumber)) {
      return null;
    }
    const seasons = Array.isArray(data.seasons) ? data.seasons : [];
    const currentSeason =
      seasons.find(
        (season) => String(season && season.season_id) === seasonIdNumber
      ) || null;
    const embeddedEpisodes = Array.isArray(data.episodes)
      ? data.episodes.length
      : 0;
    const latestTitleNumber = Number(
      String((data.new_ep && data.new_ep.title) || "").match(/\d{1,4}/)?.[0]
    );
    return {
      episodeCount:
        embeddedEpisodes ||
        Math.max(0, Number(data.total) || 0) ||
        latestTitleNumber ||
        0,
      seasonCount: seasons.length,
      seasonId: `ss${seasonIdNumber}`,
      seasonLabel: normalize(currentSeason && currentSeason.season_title),
      seasonSeriesTitle: normalize(data.title || data.season_title)
    };
  };

  const isVisibleElement = (element) => {
    const style = getComputedStyle(element);
    return (
      style.display !== "none" &&
      style.visibility !== "hidden" &&
      element.getClientRects().length > 0
    );
  };

  const adMarkerPattern =
    /(^|[\s_-])(ad|ads|advert|advertisement|adplayer|ad-player|preroll|pre-roll|midroll|mid-roll|txp[_-]?ad)(?=$|[\s_-])/i;
  const adTextPattern =
    /^(?:广告(?:倒计时)?|跳过广告|关闭广告|广告\s*\d+\s*秒?|advertisement|ad\s*\d*)$/i;

  const adMarkerText = (element) =>
    normalize(
      [
        element.id,
        typeof element.className === "string" ? element.className : "",
        element.getAttribute("aria-label"),
        element.getAttribute("data-role"),
        element.getAttribute("data-testid")
      ]
        .filter(Boolean)
        .join(" ")
    );

  const detectAdEvidence = (video) => {
    const source = String(video.currentSrc || video.src || "");
    const sourcePath = source.split(/[?#]/, 1)[0];
    if (adMarkerPattern.test(sourcePath)) {
      return { detected: true, reason: "source" };
    }

    const videoRoot =
      typeof video.getRootNode === "function" ? video.getRootNode() : null;
    let container =
      video.parentElement || (videoRoot && videoRoot.host ? videoRoot.host : null);
    for (let depth = 0; depth < 12 && container; depth += 1) {
      if (container === document.body || container === document.documentElement) {
        break;
      }
      if (adMarkerPattern.test(adMarkerText(container))) {
        return { detected: true, reason: "container" };
      }

      const candidates = container.querySelectorAll(
        [
          "[class*='advert']",
          "[class*='ad-countdown']",
          "[class*='skip-ad']",
          "[class*='txp_ad']",
          "[class*='txp-ad']",
          "[data-testid*='ad']",
          "[aria-label*='广告']",
          "[aria-label*='advertisement' i]"
        ].join(",")
      );
      for (const candidate of candidates) {
        if (
          isVisibleElement(candidate) &&
          (adTextPattern.test(normalize(candidate.textContent)) ||
            adMarkerPattern.test(adMarkerText(candidate)))
        ) {
          return { detected: true, reason: "overlay" };
        }
      }
      const rootNode =
        typeof container.getRootNode === "function"
          ? container.getRootNode()
          : null;
      container =
        container.parentElement ||
        (rootNode && rootNode.host ? rootNode.host : null);
    }

    return { detected: false, reason: "" };
  };

  const isPreviewPlayer = (video) => {
    let node = video && video.parentElement;
    for (let depth = 0; depth < 10 && node; depth += 1) {
      const marker = [
        node.id,
        typeof node.className === "string" ? node.className : "",
        node.getAttribute ? node.getAttribute("data-role") : ""
      ]
        .filter(Boolean)
        .join(" ");
      if (
        /preview-mini-player|preview-player|video-preview|hover-preview/i.test(
          marker
        )
      ) {
        return true;
      }
      const root =
        typeof node.getRootNode === "function" ? node.getRootNode() : null;
      node =
        node.parentElement || (root && root.host ? root.host : null);
    }
    return false;
  };

  const videos = [];
  const visitedRoots = new Set();
  const visitedVideos = new Set();
  const collectVideos = (root) => {
    if (!root || visitedRoots.has(root)) {
      return;
    }
    visitedRoots.add(root);

    for (const video of root.querySelectorAll(
      "video, fake-iframe-video, fake-video"
    )) {
      if (!visitedVideos.has(video)) {
        visitedVideos.add(video);
        videos.push(video);
      }
    }
    for (const element of root.querySelectorAll("*")) {
      if (element.shadowRoot) {
        collectVideos(element.shadowRoot);
      }
    }
  };
  collectVideos(document);
  const seasonInfo = readBilibiliSeasonInfo();
  let bestVideo = null;
  let bestScore = -1;
  let bestAdEvidence = { detected: false, reason: "" };
  let bestSource = "";

  for (const video of videos) {
    const rect = video.getBoundingClientRect();
    const style = getComputedStyle(video);
    if (style.display === "none" || style.visibility === "hidden") {
      continue;
    }

    const duration = Number(video.duration);
    const adEvidence = detectAdEvidence(video);
    const previewPlayer = isPreviewPlayer(video);
    const score =
      (previewPlayer ? 0 : 1e13) +
      (!video.paused && !video.ended ? 1e11 : 0) +
      (!adEvidence.detected ? 1e9 : 0) +
      Math.max(0, rect.width) * Math.max(0, rect.height) * 100 +
      (Number.isFinite(duration) ? Math.min(duration, 10000) : 0);
    if (score > bestScore) {
      bestScore = score;
      bestVideo = video;
      bestAdEvidence = adEvidence;
      bestSource = String(video.currentSrc || video.src || "");
    }
  }

  const episodeText =
    readText([
      ".bpx-player-top-title",
      "[class*=\"player-top-title\" i]",
      "[class*=\"episoderowactive\" i]",
      "[aria-current=\"true\"]",
      "[class*=\"episode\"][class*=\"active\"]",
      "[class*=\"episode\"][class*=\"current\"]",
      "[class*=\"episode\"][class*=\"selected\"]",
      "[class*=\"active\"][class*=\"playlist-item\"]"
    ]) ||
    readPresenceText([
      ".bpx-player-top-title",
      "[class*=\"episoderowactive\" i]"
    ]);
  const titleText = readText([
    "[data-uia=\"video-title\"]",
    "[class*=\"video-title\"]",
    "[class*=\"player-title\"]",
    "[class*=\"media-title\"]",
    "h1"
  ]);

  const duration = bestVideo && Number(bestVideo.duration);
  const currentTime = bestVideo && Number(bestVideo.currentTime);

  return {
    activeEpisodeText: episodeText,
    adDetected: bestAdEvidence.detected,
    adReason: bestAdEvidence.reason,
    currentTime: Number.isFinite(currentTime) ? Math.max(0, currentTime) : 0,
    duration:
      bestVideo && Number.isFinite(duration) && duration > 0 ? duration : 0,
    ended: Boolean(bestVideo && bestVideo.ended),
    frameTitle: normalize(document.title),
    hasVideo: Boolean(bestVideo),
    heading: titleText,
    mediaSessionTitle: normalize(
      navigator.mediaSession &&
        navigator.mediaSession.metadata &&
        (navigator.mediaSession.metadata.title ||
          navigator.mediaSession.metadata.artist)
    ),
    ogTitle: readMeta("og:title"),
    paused: bestVideo ? Boolean(bestVideo.paused) : true,
    readyState: bestVideo ? Number(bestVideo.readyState) || 0 : 0,
    score: Math.max(0, bestScore),
    seasonCount: seasonInfo ? seasonInfo.seasonCount : 0,
    seasonEpisodeCount: seasonInfo ? seasonInfo.episodeCount : 0,
    seasonId: seasonInfo ? seasonInfo.seasonId : "",
    seasonLabel: seasonInfo ? seasonInfo.seasonLabel : "",
    seasonSeriesTitle: seasonInfo ? seasonInfo.seasonSeriesTitle : "",
    url: location.href,
    videoSource: bestSource,
    videoWidth: bestVideo ? Math.round(bestVideo.clientWidth || 0) : 0,
    videoHeight: bestVideo ? Math.round(bestVideo.clientHeight || 0) : 0
  };
}

function scoreTitleCandidate(value, rawValue) {
  const normalized = Core.normalizeText(value);
  if (normalized.length < 2) {
    return -100;
  }

  let score = Math.min(normalized.length, 24) / 4;
  if (Core.extractEpisodeLabel(rawValue)) {
    score += 3;
  }
  if (/^(视频|播放|首页|动漫|在线观看|当前视频)$/i.test(normalized)) {
    score -= 20;
  }
  return score;
}

function isInternalPlayerFrame(result) {
  const url = String((result && result.url) || "");
  const title = Core.normalizeText(result && result.frameTitle);
  return (
    /fake-video-element-iframe\.html/i.test(url) ||
    /thumbplayer-offline-log\.html/i.test(url) ||
    /video\.qq\.com\/getcookie\//i.test(url) ||
    /^(?:wasm-player-fake-video|Thumbplayer 离线日志|txv-2)$/i.test(title)
  );
}

function buildSnapshot(tab, results) {
  const frameResults = results
    .map((injection) => injection && injection.result)
    .filter(Boolean);
  const contentFrameResults = frameResults.filter(
    (result) => !isInternalPlayerFrame(result)
  );
  const allVideoResults = frameResults
    .filter((result) => result.hasVideo && Number(result.score) > 0)
    .sort((left, right) => Number(right.score) - Number(left.score));
  const contentVideoResults = contentFrameResults
    .filter((result) => result.hasVideo && Number(result.score) > 0)
    .sort((left, right) => Number(right.score) - Number(left.score));
  const videoResults = contentVideoResults.length
    ? contentVideoResults
    : allVideoResults;
  const bestVideo = videoResults[0] || null;
  const bestContentVideo =
    bestVideo && !isInternalPlayerFrame(bestVideo) ? bestVideo : null;
  const site = Core.getSite(tab.url || "");
  const seasonInfo =
    frameResults.find((result) => result.seasonId) || null;

  const rawTexts = [
    bestContentVideo && bestContentVideo.activeEpisodeText,
    tab.title,
    bestContentVideo && bestContentVideo.frameTitle,
    bestContentVideo && bestContentVideo.ogTitle,
    bestContentVideo && bestContentVideo.mediaSessionTitle,
    ...contentFrameResults.map((result) => result.activeEpisodeText),
    ...contentFrameResults.map((result) => result.frameTitle),
    ...contentFrameResults.map((result) => result.ogTitle)
  ]
    .map((value) => Core.normalizeText(value))
    .filter(Boolean);

  const titleCandidates = [];
  const seenTitles = new Set();
  for (const rawValue of [
    tab.title,
    bestContentVideo && bestContentVideo.heading,
    bestContentVideo && bestContentVideo.mediaSessionTitle,
    bestContentVideo && bestContentVideo.ogTitle,
    bestContentVideo && bestContentVideo.frameTitle,
    ...contentFrameResults.map((result) => result.heading),
    ...contentFrameResults.map((result) => result.ogTitle)
  ]) {
    const raw = Core.normalizeText(rawValue);
    if (!raw) {
      continue;
    }
    const cleaned = Core.cleanSeriesTitle(raw);
    const key = cleaned.toLocaleLowerCase();
    if (!cleaned || seenTitles.has(key)) {
      continue;
    }
    seenTitles.add(key);
    titleCandidates.push({
      score: scoreTitleCandidate(cleaned, raw),
      value: cleaned
    });
  }

  titleCandidates.sort((left, right) => right.score - left.score);
  let title = titleCandidates[0]?.value || I18n.t("当前视频");
  let seasonId = "";
  let seasonLabel = "";
  if (site.id === "bilibili" && seasonInfo) {
    seasonId = Core.normalizeText(seasonInfo.seasonId)
      .toLocaleLowerCase();
    seasonLabel = Core.normalizeText(seasonInfo.seasonLabel);
    const seasonSeriesTitle =
      Core.cleanSeriesTitle(seasonInfo.seasonSeriesTitle || "") || title;
    const titleIncludesSeason =
      seasonLabel &&
      seasonSeriesTitle
        .toLocaleLowerCase()
        .includes(seasonLabel.toLocaleLowerCase());
    title =
      seasonLabel && !titleIncludesSeason
        ? `${seasonSeriesTitle} ${seasonLabel}`
        : seasonSeriesTitle;
  }
  let episodeLabel =
    rawTexts.map((text) => Core.extractEpisodeLabel(text)).find(Boolean) || "";
  if (site.id === "bilibili" && episodeLabel) {
    const episodeNumber = Core.parseEpisodeNumber(episodeLabel);
    if (episodeNumber != null) {
      episodeLabel = Core.episodeLabelFromNumber(episodeNumber);
    }
  }
  const duration = bestVideo ? Math.max(0, Number(bestVideo.duration) || 0) : 0;
  const currentTime = bestVideo
    ? Math.max(0, Number(bestVideo.currentTime) || 0)
    : 0;
  const pageTitle =
    Core.normalizeText(tab.title) ||
    Core.normalizeText(bestContentVideo && bestContentVideo.frameTitle);

  return {
    adDetected: Boolean(bestVideo && bestVideo.adDetected),
    adReason: limitText(bestVideo && bestVideo.adReason, 40),
    audible: Boolean(tab.audible),
    canTrack: Boolean(bestVideo && duration > 0),
    capturedAt: Date.now(),
    currentTime,
    duration,
    ended: Boolean(bestVideo && bestVideo.ended),
    episodeLabel,
    hasVideo: Boolean(bestVideo),
    pageTitle,
    paused: bestVideo ? Boolean(bestVideo.paused) : true,
    seasonId,
    seasonLabel,
    seriesKey: Core.deriveSeriesKey(tab.url || "", title, {
      seasonId
    }),
    site: site.id,
    siteLabel: site.label,
    title,
    url: tab.url || "",
    videoSource: limitText(bestVideo && bestVideo.videoSource, 1800)
  };
}

async function exportBackup() {
  await synchronizeStorage();
  const [shows, episodes, latestStates] = await Promise.all([
    getAllRecords(),
    getAllEpisodes(),
    getAllLatestEpisodeStates()
  ]);
  return {
    backup: {
      episodes: episodes.map(({ storageKey: _storageKey, ...episode }) =>
        sanitizeEpisodeRecord(episode)
      ),
      exportedAt: Date.now(),
      latestStates: latestStates.map(
        ({ storageKey: _storageKey, ...state }) =>
          sanitizeLatestEpisodeState(state)
      ),
      shows,
      version: 1
    },
    ok: true
  };
}

async function importBackup(message) {
  const backup = message.backup;
  if (
    !backup ||
    !Array.isArray(backup.shows) ||
    !Array.isArray(backup.episodes)
  ) {
    throw new Error(I18n.t("备份文件格式无效"));
  }

  const [syncAll, localAll] = await Promise.all([
    storageGet(chrome.storage.sync, null).catch(() => ({})),
    storageGet(chrome.storage.local, null).catch(() => ({}))
  ]);
  const syncValues = {};
  let showCount = 0;
  let episodeCount = 0;

  for (const source of backup.shows) {
    const record = sanitizeRecord(source);
    if (!record.id || !record.seriesKey) {
      continue;
    }
    const key = syncKeyFor(record.id);
    const existing = syncAll[key] || localAll[localKeyFor(record.id)];
    const merged = existing
      ? mergeShowRecords(record, existing)
      : record;
    if (!existing || !showRecordsEqual(merged, existing)) {
      syncValues[key] = merged;
      showCount += 1;
    }
  }

  for (const source of backup.episodes) {
    const episode = sanitizeEpisodeRecord(source);
    if (!episode.id || !episode.showId) {
      continue;
    }
    const key = syncKeyForEpisode(episode.id);
    const existing =
      syncAll[key] || localAll[localKeyForEpisode(episode.id)];
    if (!existing || Number(episode.updatedAt) >= Number(existing.updatedAt)) {
      syncValues[key] = episode;
      episodeCount += 1;
    }
  }

  if (Array.isArray(backup.latestStates)) {
    for (const source of backup.latestStates) {
      const state = sanitizeLatestEpisodeState(source);
      if (!state.showId) {
        continue;
      }
      const key = latestSyncKeyFor(state.showId);
      const existing = syncAll[key] || localAll[latestLocalKeyFor(state.showId)];
      if (!existing || Number(state.updatedAt) >= Number(existing.updatedAt)) {
        syncValues[key] = state;
      }
    }
  }

  if (Object.keys(syncValues).length) {
    const localValues = {};
    for (const [key, value] of Object.entries(syncValues)) {
      if (key.startsWith(SYNC_SHOW_PREFIX)) {
        localValues[localKeyFor(key.slice(SYNC_SHOW_PREFIX.length))] = value;
      } else if (key.startsWith(EPISODE_SYNC_PREFIX)) {
        localValues[localKeyForEpisode(key.slice(EPISODE_SYNC_PREFIX.length))] =
          value;
      } else if (key.startsWith(LATEST_EPISODE_SYNC_PREFIX)) {
        localValues[
          latestLocalKeyFor(key.slice(LATEST_EPISODE_SYNC_PREFIX.length))
        ] = value;
      }
    }
    await storageSet(chrome.storage.local, localValues);
    try {
      await storageSet(chrome.storage.sync, syncValues);
      await setSyncIssue(null);
    } catch (error) {
      await setSyncIssue(error);
    }
  }

  await updateLatestUpdateBadge().catch(() => {});
  return {
    episodes: episodeCount,
    ok: true,
    shows: showCount
  };
}

async function getTabSnapshot(tabId, options) {
  const settings = options || {};
  const cached = snapshotCache.get(tabId);
  if (!settings.fresh && cached && Date.now() - cached.cachedAt < SNAPSHOT_CACHE_MS) {
    return cached.snapshot;
  }

  const tab = await getTab(tabId).catch(() => null);
  if (!tab) {
    return {
      canTrack: false,
      capturedAt: Date.now(),
      error: I18n.t("标签页已关闭"),
      hasVideo: false
    };
  }

  if (!/^https?:\/\//i.test(tab.url || "")) {
    return {
      canTrack: false,
      capturedAt: Date.now(),
      error: I18n.t("当前页面不支持视频检测"),
      hasVideo: false,
      pageTitle: tab.title || "",
      site: "generic",
      siteLabel: I18n.t("网页视频"),
      title: tab.title || I18n.t("当前页面"),
      url: tab.url || ""
    };
  }

  try {
    const results = await executeScript({
      target: { allFrames: true, tabId },
      world: "MAIN",
      func: inspectFrameInMainWorld
    });
    const snapshot = buildSnapshot(tab, results);
    snapshotCache.set(tabId, { cachedAt: Date.now(), snapshot });
    return snapshot;
  } catch (error) {
    const snapshot = {
      canTrack: false,
      capturedAt: Date.now(),
      error: error instanceof Error ? error.message : String(error),
      hasVideo: false,
      pageTitle: tab.title || "",
      site: Core.getSite(tab.url || "").id,
      siteLabel: Core.getSite(tab.url || "").label,
      title: Core.cleanSeriesTitle(tab.title || I18n.t("当前视频")),
      url: tab.url || ""
    };
    snapshotCache.set(tabId, { cachedAt: Date.now(), snapshot });
    return snapshot;
  }
}

function resumeEpisodeIsComplete(episode) {
  return (
    Boolean(episode.completed) ||
    Core.calculateProgress(episode.position, episode.duration) >= 80
  );
}

function resumePositionIsUsable(episode) {
  const position = Math.max(0, Number(episode.position) || 0);
  const duration = Math.max(0, Number(episode.duration) || 0);
  if (!position || !duration || position >= duration) {
    return false;
  }
  const nearEndSeconds = Math.min(
    RESUME_NEAR_END_MAX_SECONDS,
    Math.max(
      Math.min(RESUME_NEAR_END_MIN_SECONDS, duration * 0.1),
      duration * 0.02
    )
  );
  return duration - position > nearEndSeconds;
}

function sortedEpisodesForShow(show, episodes) {
  return episodes
    .filter((episode) => episode.showId === show.id)
    .sort((left, right) => Number(right.updatedAt) - Number(left.updatedAt));
}

function currentEpisodeForShow(show, sorted) {
  const currentLabel = Core.normalizeText(show.episodeLabel).toLocaleLowerCase();
  return (
    sorted.find(
      (episode) =>
        Core.normalizeText(episode.episodeLabel).toLocaleLowerCase() ===
        currentLabel
    ) ||
    (currentLabel ? null : sorted[0] || null)
  );
}

function latestEpisodeUpdate(show, latestState) {
  const latestEpisodeNumber = Math.max(
    0,
    Math.floor(Number(latestState && latestState.episodeNumber) || 0)
  );
  if (!latestEpisodeNumber) {
    return null;
  }
  const maxWatchedEpisodeNumber = Math.max(
    Number(show.maxWatchedEpisodeNumber) || 0,
    Core.parseEpisodeNumber(show.episodeLabel) || 0
  );
  if (latestEpisodeNumber <= maxWatchedEpisodeNumber) {
    return null;
  }
  const latestUrl = String((latestState && latestState.url) || "");
  return {
    episodeNumber: latestEpisodeNumber,
    episodeLabel:
      limitText(latestState.episodeLabel, 40) ||
      Core.episodeLabelFromNumber(latestEpisodeNumber),
    lastWatchedEpisodeNumber: maxWatchedEpisodeNumber,
    nextEpisodeNumber: maxWatchedEpisodeNumber + 1,
    url: /^https?:\/\//i.test(latestUrl) ? latestUrl : ""
  };
}

function lastWatchedEpisodeIsComplete(show, sorted, current) {
  const matched = current || currentEpisodeForShow(show, sorted);
  return Boolean(
    (matched && resumeEpisodeIsComplete(matched)) ||
      resumeEpisodeIsComplete(show)
  );
}

function selectResumeTarget(show, episodes, latestState) {
  const sorted = sortedEpisodesForShow(show, episodes);
  const current = currentEpisodeForShow(show, sorted);
  const allComplete =
    sorted.length > 0
      ? sorted.every(resumeEpisodeIsComplete)
      : resumeEpisodeIsComplete(show);
  const latestUpdate = latestEpisodeUpdate(show, latestState);

  if (
    latestUpdate &&
    lastWatchedEpisodeIsComplete(show, sorted, current)
  ) {
    let nextEpisodeNumber = latestUpdate.nextEpisodeNumber;
    while (nextEpisodeNumber <= latestUpdate.episodeNumber) {
      const knownNextEpisode = sorted.find(
        (episode) =>
          Core.parseEpisodeNumber(episode.episodeLabel) === nextEpisodeNumber
      );
      if (
        !knownNextEpisode ||
        !resumeEpisodeIsComplete(knownNextEpisode)
      ) {
        break;
      }
      nextEpisodeNumber += 1;
    }

    if (nextEpisodeNumber <= latestUpdate.episodeNumber) {
      const knownNextEpisode = sorted.find(
        (episode) =>
          Core.parseEpisodeNumber(episode.episodeLabel) === nextEpisodeNumber
      );
      if (knownNextEpisode) {
        return {
          allComplete: false,
          canResume: resumePositionIsUsable(knownNextEpisode),
          current,
          nextEpisodeTarget: true,
          target: knownNextEpisode
        };
      }

      const episodeLabel = Core.episodeLabelFromNumber(nextEpisodeNumber);
      return {
        allComplete: false,
        canResume: false,
        current,
        nextEpisodeTarget: true,
        target: {
          completed: false,
          duration: 0,
          episodeLabel,
          episodeNumber: nextEpisodeNumber,
          id: episodeIdFor(show.id, episodeLabel),
          pageTitle: show.pageTitle || "",
          position: 0,
          progress: 0,
          showId: show.id,
          synthesized: true,
          updatedAt: Number(latestState.updatedAt) || Date.now(),
          url:
            nextEpisodeNumber === latestUpdate.episodeNumber
              ? latestUpdate.url
              : "",
          version: SCHEMA_VERSION
        }
      };
    }
  }

  // An explicit "continue" should not skip a valid current record just
  // because the 80% heuristic already marked it as complete.
  if (current && resumePositionIsUsable(current)) {
    return {
      allComplete,
      canResume: true,
      current,
      target: current
    };
  }

  const unfinished = sorted.find(
    (episode) => !resumeEpisodeIsComplete(episode)
  );
  const target = unfinished || current || sorted[0] || show;
  return {
    allComplete,
    canResume: resumePositionIsUsable(target),
    current,
    target
  };
}

async function resolveLatestEpisodeTargetUrl(show, episodes, latestState) {
  const update = latestEpisodeUpdate(show, latestState);
  if (!update || update.url) {
    return latestState;
  }

  const sorted = sortedEpisodesForShow(show, episodes);
  const current = currentEpisodeForShow(show, sorted);
  if (!lastWatchedEpisodeIsComplete(show, sorted, current)) {
    return latestState;
  }
  const lastWatched = current || sorted[0] || show;
  const knownEpisode = sorted.find(
    (episode) =>
      Core.parseEpisodeNumber(episode.episodeLabel) === update.episodeNumber &&
      /^https?:\/\//i.test(episode.url || "")
  );
  if (knownEpisode) {
    return { ...latestState, url: knownEpisode.url };
  }

  const lastWatchedNumber = Core.parseEpisodeNumber(lastWatched.episodeLabel);
  if (
    EpisodeDiscovery &&
    typeof EpisodeDiscovery.deriveEpisodeUrl === "function"
  ) {
    const derivedUrl = EpisodeDiscovery.deriveEpisodeUrl(
      lastWatched.url,
      lastWatchedNumber,
      update.episodeNumber
    );
    if (/^https?:\/\//i.test(derivedUrl)) {
      return { ...latestState, url: derivedUrl };
    }
  }

  try {
    const html = await fetchLatestEpisodeFromPage(show);
    const discovery =
      EpisodeDiscovery &&
      typeof EpisodeDiscovery.extractLatestEpisode === "function"
        ? EpisodeDiscovery.extractLatestEpisode(html, {
            currentUrl: show.url,
            seriesName: show.name
          })
        : null;
    if (
      discovery &&
      discovery.number >= update.episodeNumber &&
      /^https?:\/\//i.test(discovery.url || "")
    ) {
      const nextNumber = discovery.number;
      const nextState = {
        ...latestState,
        detectedAt:
          nextNumber > update.episodeNumber
            ? Date.now()
            : Number(latestState.detectedAt) || 0,
        episodeLabel:
          discovery.label || Core.episodeLabelFromNumber(nextNumber),
        episodeNumber: nextNumber,
        source: discovery.source || latestState.source || "",
        updatedAt: Date.now(),
        url: discovery.url
      };
      const saved = await writeLatestEpisodeState(nextState).catch(() => null);
      if (nextNumber > update.episodeNumber) {
        await updateLatestUpdateBadge().catch(() => {});
      }
      return saved?.state || nextState;
    }
  } catch (_error) {
    // Opening the show still works when the site blocks a direct lookup.
  }

  return latestState;
}

async function resolveNextEpisodeTargetUrl(
  show,
  episodes,
  selection,
  latestState
) {
  const target = selection && selection.target;
  if (!target) {
    return "";
  }
  if (/^https?:\/\//i.test(target.url || "")) {
    return target.url;
  }
  const targetNumber =
    Number(target.episodeNumber) ||
    Core.parseEpisodeNumber(target.episodeLabel);
  if (!targetNumber) {
    return "";
  }

  const sorted = sortedEpisodesForShow(show, episodes);
  const knownTarget = sorted.find(
    (episode) =>
      Core.parseEpisodeNumber(episode.episodeLabel) === targetNumber &&
      /^https?:\/\//i.test(episode.url || "")
  );
  if (knownTarget) {
    return knownTarget.url;
  }

  if (Core.getSite(show.url || "").id === "bilibili") {
    const seasonIdMatch = String(show.url || "").match(
      /\/bangumi\/play\/ss(\d+)/i
    );
    if (seasonIdMatch) {
      const apiUrl = await fetchBilibiliSeasonEpisodeUrl(
        seasonIdMatch[1],
        targetNumber
      );
      if (apiUrl) {
        return apiUrl;
      }
    }
  }

  const current = currentEpisodeForShow(show, sorted);
  const highestWatchedNumber = Math.max(
    Number(show.maxWatchedEpisodeNumber) || 0,
    Core.parseEpisodeNumber(show.episodeLabel) || 0,
    Core.parseEpisodeNumber(current && current.episodeLabel) || 0
  );
  const highestWatched =
    sorted.find(
      (episode) =>
        Core.parseEpisodeNumber(episode.episodeLabel) ===
        highestWatchedNumber
    ) || current || show;
  const latestNumber =
    Math.max(
      Number(latestState && latestState.episodeNumber) || 0,
      Core.parseEpisodeNumber(latestState && latestState.episodeLabel) || 0
    ) || 0;
  const candidates = [
    {
      episodeNumber: Core.parseEpisodeNumber(highestWatched.episodeLabel),
      url: highestWatched.url
    },
    {
      episodeNumber: Core.parseEpisodeNumber(show.episodeLabel),
      url: show.url
    },
    {
      episodeNumber: latestNumber,
      url: latestState && latestState.url
    }
  ];
  for (const candidate of candidates) {
    const candidateUrl = String(candidate.url || "");
    if (!/^https?:\/\//i.test(candidateUrl)) {
      continue;
    }
    if (Number(candidate.episodeNumber) === targetNumber) {
      return candidateUrl;
    }
    if (
      EpisodeDiscovery &&
      typeof EpisodeDiscovery.deriveEpisodeUrl === "function"
    ) {
      const derivedUrl = EpisodeDiscovery.deriveEpisodeUrl(
        candidateUrl,
        candidate.episodeNumber,
        targetNumber
      );
      if (/^https?:\/\//i.test(derivedUrl)) {
        return derivedUrl;
      }
    }
  }

  try {
    const html = await fetchLatestEpisodeFromPage(show);
    if (
      EpisodeDiscovery &&
      typeof EpisodeDiscovery.findEpisodeUrl === "function"
    ) {
      const mappedUrl = EpisodeDiscovery.findEpisodeUrl(html, {
        currentUrl: show.url,
        episodeNumber: targetNumber
      });
      if (/^https?:\/\//i.test(mappedUrl)) {
        return mappedUrl;
      }
    }
    const discovery =
      EpisodeDiscovery &&
      typeof EpisodeDiscovery.extractLatestEpisode === "function"
        ? EpisodeDiscovery.extractLatestEpisode(html, {
            currentUrl: show.url,
            seriesName: show.name
          })
        : null;
    if (discovery && discovery.seasonId) {
      const apiUrl = await fetchBilibiliSeasonEpisodeUrl(
        discovery.seasonId,
        targetNumber
      );
      if (apiUrl) {
        return apiUrl;
      }
    }
    if (
      discovery &&
      Number(discovery.number) >= targetNumber &&
      /^https?:\/\//i.test(discovery.url || "")
    ) {
      if (Number(discovery.number) === targetNumber) {
        return discovery.url;
      }
      const derivedUrl = EpisodeDiscovery.deriveEpisodeUrl(
        discovery.url,
        discovery.number,
        targetNumber
      );
      if (/^https?:\/\//i.test(derivedUrl)) {
        return derivedUrl;
      }
    }
  } catch (_error) {
    // The show page remains a fallback when a direct URL cannot be derived.
  }

  return "";
}

async function waitForTabReady(tabId, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  let tab = null;

  while (Date.now() < deadline) {
    tab = await getTab(tabId).catch(() => null);
    if (tab && (!tab.status || tab.status === "complete")) {
      return tab;
    }
    await delay(250);
  }

  return tab || getTab(tabId).catch(() => null);
}

async function findReusableTab(url) {
  const tabs = await queryTabs({}).catch(() => []);
  return (
    tabs.find(
      (tab) =>
        tab &&
        tab.id &&
        typeof tab.url === "string" &&
        tab.url === url
    ) || null
  );
}

async function activateTab(tab) {
  if (!tab || !tab.id) {
    return null;
  }
  const activeTab = await updateTab(tab.id, { active: true }).catch(
    () => tab
  );
  await focusWindow(tab.windowId);
  return activeTab || tab;
}

// This function is serialized into the top frame by chrome.scripting.executeScript.
// Keep it self-contained: it cannot reference background.js variables.
function setResumeOverlayInMainWorld(payload) {
  const overlayId = "video-tracker-resume-status";
  const existing = document.getElementById(overlayId);
  const message = String((payload && payload.message) || "");
  if (!message) {
    if (existing && existing.parentNode) {
      existing.parentNode.removeChild(existing);
    }
    return;
  }

  let overlay = existing;
  if (!overlay) {
    overlay = document.createElement("div");
    overlay.id = overlayId;
    overlay.setAttribute("role", "status");
    overlay.setAttribute("aria-live", "polite");
    overlay.style.cssText = [
      "position:fixed",
      "z-index:2147483647",
      "top:18px",
      "left:50%",
      "transform:translateX(-50%)",
      "max-width:min(520px,calc(100vw - 32px))",
      "padding:10px 16px",
      "border:1px solid rgba(255,255,255,.22)",
      "border-radius:8px",
      "background:rgba(20,23,20,.92)",
      "box-shadow:0 12px 34px rgba(0,0,0,.35)",
      "color:#fff",
      "font:600 14px/1.45 system-ui,-apple-system,'Segoe UI',sans-serif",
      "text-align:center",
      "pointer-events:none",
      "transition:opacity 180ms ease"
    ].join(";");
    (document.documentElement || document.body).appendChild(overlay);
  }
  overlay.textContent = message;
  overlay.style.opacity = "1";

  const removeAfterMs = Math.max(0, Number(payload && payload.removeAfterMs) || 0);
  if (removeAfterMs) {
    setTimeout(() => {
      const current = document.getElementById(overlayId);
      if (!current) {
        return;
      }
      current.style.opacity = "0";
      setTimeout(() => {
        if (current.parentNode) {
          current.parentNode.removeChild(current);
        }
      }, 220);
    }, removeAfterMs);
  }
}

async function setResumeOverlay(tabId, message, removeAfterMs) {
  await executeScript({
    args: [{ message, removeAfterMs }],
    target: { frameIds: [0], tabId: Number(tabId) },
    world: "MAIN",
    func: setResumeOverlayInMainWorld
  }).catch(() => []);
}

// This function is serialized into the top frame by chrome.scripting.executeScript.
// Keep it self-contained: it cannot reference background.js variables.
function confirmSkipCountdownInMainWorld(payload) {
  const config = payload && typeof payload === "object" ? payload : {};
  const id = String(config.id || "");
  const seconds = Math.max(
    1,
    Math.min(60, Math.round(Number(config.seconds) || 5))
  );
  const template = String(
    config.template || "{seconds} 秒后跳过"
  );
  const cancelLabel = String(config.cancelLabel || "取消");
  const promptId = "video-tracker-skip-prompt";
  const previous = window.__videoTrackerSkipPrompt;
  if (previous && typeof previous.cancel === "function") {
    previous.cancel(true);
  }

  return new Promise((resolve) => {
    let settled = false;
    let remaining = seconds;
    let timer = 0;

    const root = document.createElement("div");
    root.id = promptId;
    root.setAttribute("role", "dialog");
    root.setAttribute("aria-live", "polite");
    root.style.cssText = [
      "position:fixed",
      "z-index:2147483647",
      "left:50%",
      "top:18px",
      "transform:translateX(-50%)",
      "display:flex",
      "align-items:center",
      "gap:12px",
      "max-width:min(460px,calc(100vw - 32px))",
      "padding:12px 14px 12px 16px",
      "border:1px solid rgba(255,255,255,.24)",
      "border-radius:10px",
      "background:rgba(20,23,20,.96)",
      "box-shadow:0 16px 40px rgba(0,0,0,.45)",
      "color:#fff",
      "font:600 14px/1.45 system-ui,-apple-system,'Segoe UI',sans-serif",
      "pointer-events:auto"
    ].join(";");

    const message = document.createElement("span");
    message.style.cssText = "flex:1;min-width:0";

    const button = document.createElement("button");
    button.type = "button";
    button.textContent = cancelLabel;
    button.style.cssText = [
      "min-height:32px",
      "flex:0 0 auto",
      "padding:0 12px",
      "border:1px solid rgba(255,255,255,.28)",
      "border-radius:6px",
      "background:rgba(255,255,255,.1)",
      "color:#fff",
      "cursor:pointer",
      "font:inherit"
    ].join(";");
    button.addEventListener("pointerdown", (event) => {
      event.stopPropagation();
    });

    const onKeyDown = (event) => {
      if (event.key !== "Escape") {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      finish(true);
    };

    const cleanup = () => {
      if (timer) {
        clearTimeout(timer);
        timer = 0;
      }
      document.removeEventListener("keydown", onKeyDown, true);
      const current = document.getElementById(promptId);
      if (current && current.parentNode) {
        current.parentNode.removeChild(current);
      }
      if (window.__videoTrackerSkipPrompt === state) {
        window.__videoTrackerSkipPrompt = null;
      }
    };

    const finish = (cancelled) => {
      if (settled) {
        return;
      }
      settled = true;
      cleanup();
      resolve({
        cancelled: Boolean(cancelled),
        confirmed: !cancelled,
        id
      });
    };

    const state = {
      id,
      cancel: () => finish(true)
    };

    const updateMessage = () => {
      message.textContent = template.replace(
        "{seconds}",
        String(remaining)
      );
    };

    button.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      finish(true);
    });
    root.append(message, button);

    const existing = document.getElementById(promptId);
    if (existing && existing.parentNode) {
      existing.parentNode.removeChild(existing);
    }
    (document.documentElement || document.body).appendChild(root);
    window.__videoTrackerSkipPrompt = state;
    document.addEventListener("keydown", onKeyDown, true);
    updateMessage();

    const tick = () => {
      if (settled) {
        return;
      }
      remaining -= 1;
      if (remaining <= 0) {
        finish(false);
        return;
      }
      updateMessage();
      timer = setTimeout(tick, 1000);
    };
    timer = setTimeout(tick, 1000);
  });
}

async function waitForSkipConfirmation(tabId, action) {
  const id = `skip-${action}-${Date.now()}-${Math.random()
    .toString(36)
    .slice(2, 8)}`;
  const template = I18n.t(
    action === "ending"
      ? "{seconds} 秒后跳过结尾"
      : "{seconds} 秒后跳过开头"
  );
  try {
    const results = await executeScript({
      args: [
        {
          cancelLabel: I18n.t("取消"),
          id,
          seconds: SKIP_CONFIRM_SECONDS,
          template
        }
      ],
      target: { frameIds: [0], tabId: Number(tabId) },
      world: "MAIN",
      func: confirmSkipCountdownInMainWorld
    });
    const result = results && results[0] && results[0].result;
    return Boolean(
      result &&
        result.id === id &&
        result.confirmed &&
        !result.cancelled
    );
  } catch (_error) {
    return false;
  }
}

function cancelSkipPromptInMainWorld() {
  const prompt = window.__videoTrackerSkipPrompt;
  if (prompt && typeof prompt.cancel === "function") {
    prompt.cancel(true);
    return { cancelled: true };
  }
  return { cancelled: false };
}

// This function is serialized into every frame by chrome.scripting.executeScript.
// Keep it self-contained: it cannot reference background.js variables.
function seekPlaybackInMainWorld(
  targetPosition,
  expectedDuration,
  endingSkipSeconds,
  introOnly
) {
  const desired = Math.max(0, Number(targetPosition) || 0);
  const baseline = Math.max(0, Number(expectedDuration) || 0);
  const endingSkip = Math.max(
    0,
    Math.min(600, Math.round(Number(endingSkipSeconds) || 0))
  );
  const guardDurationMs = 12000;
  const maxResetRestores = 3;
  const minimumCompatibleDuration =
    baseline >= 180 ? baseline * 0.55 : 0;
  const normalizeGuardText = (value) =>
    String(value == null ? "" : value)
      .replace(/\s+/g, " ")
      .trim();
  const readEpisodeMarker = (value) => {
    const text = normalizeGuardText(value);
    if (!text) {
      return "";
    }
    const patterns = [
      /\bS\d{1,2}\s*E\d{1,4}\b/i,
      /第\s*[0-9零〇一二两三四五六七八九十百千万]+\s*[集话話期回]/,
      /先行\s*\d{1,4}\s*[集话話]/,
      /\b(?:Episode|EP?)\s*[.\-:：]?\s*\d{1,4}\b/i,
      /(?:^|[\s·_-])\d{1,4}\s*[集话話期回](?=$|[\s·_:：\-_|｜])/
    ];
    for (const pattern of patterns) {
      const match = text.match(pattern);
      if (match) {
        return normalizeGuardText(match[0]).toLocaleLowerCase();
      }
    }
    return "";
  };
  const readResumeContext = () => {
    let activeMarker = "";
    const selectors = [
      "[aria-current=\"true\"]",
      "[class*=\"episode\"][class*=\"active\"]",
      "[class*=\"episode\"][class*=\"current\"]",
      "[class*=\"episode\"][class*=\"selected\"]",
      "[class*=\"active\"][class*=\"playlist-item\"]"
    ];
    for (const selector of selectors) {
      let elements = [];
      try {
        elements = Array.from(document.querySelectorAll(selector));
      } catch (_error) {
        elements = [];
      }
      for (const element of elements) {
        const marker = readEpisodeMarker(element && element.textContent);
        if (marker) {
          activeMarker = marker;
          break;
        }
      }
      if (activeMarker) {
        break;
      }
    }
    return [
      String(location.href || ""),
      readEpisodeMarker(document.title),
      activeMarker
    ].join("\n");
  };
  const readMediaSourceKey = (video) => {
    const raw = String(
      (video && (video.currentSrc || video.src)) || ""
    );
    if (!raw || /^blob:/i.test(raw)) {
      return "";
    }
    try {
      const source = new URL(raw, location.href);
      return `${source.origin}${source.pathname}${source.search}`;
    } catch (_error) {
      return raw.slice(0, 600);
    }
  };
  const deactivatePageGuard = (pageGuard, cancelled) => {
    if (!pageGuard) {
      return;
    }
    pageGuard.active = false;
    if (cancelled) {
      pageGuard.cancelled = true;
    }
    if (pageGuard.timerId) {
      clearInterval(pageGuard.timerId);
      pageGuard.timerId = 0;
    }
    if (pageGuard.observer) {
      pageGuard.observer.disconnect();
      pageGuard.observer = null;
    }
  };
  const cancelAllVideoGuards = () => {
    const foundVideos = [];
    const seenRoots = new Set();
    const seenVideos = new Set();
    const visit = (root) => {
      if (!root || seenRoots.has(root)) {
        return;
      }
      seenRoots.add(root);
      for (const video of root.querySelectorAll(
        "video, fake-iframe-video, fake-video"
      )) {
        if (!seenVideos.has(video)) {
          seenVideos.add(video);
          foundVideos.push(video);
        }
      }
      for (const element of root.querySelectorAll("*")) {
        if (element.shadowRoot) {
          visit(element.shadowRoot);
        }
      }
    };
    visit(document);
    for (const video of foundVideos) {
      try {
        const videoGuard = video.__videoTrackerResumeGuard;
        if (videoGuard) {
          videoGuard.active = false;
          videoGuard.userInteracted = true;
          videoGuard.expiresAt = 0;
        }
        video.__videoTrackerResumeTarget = false;
      } catch (_error) {
        // Ignore read-only media wrappers.
      }
    }
  };
  const isEpisodeSwitchControl = (target) => {
    if (!target || typeof target.closest !== "function") {
      return false;
    }
    const link = target.closest("a[href]");
    if (link) {
      const href = link.getAttribute("href") || "";
      if (href && !/^javascript:/i.test(href)) {
        try {
          const destination = new URL(href, location.href);
          const current = new URL(location.href);
          const samePage =
            destination.origin === current.origin &&
            destination.pathname === current.pathname &&
            destination.search === current.search &&
            destination.hash === current.hash;
          if (!samePage) {
            return true;
          }
        } catch (_error) {
          return true;
        }
      }
    }
    const control = target.closest(
      [
        "[data-episode]",
        "[data-episode-id]",
        "[data-episode-number]",
        "[class*='episode-item']",
        "[class*='episode-link']",
        "[class*='episode-btn']",
        "[class*='episode-list'] a",
        "[class*='episode-list'] button",
        "[class*='episode-list'] li",
        "[class*='playlist-item']",
        "[class*='playlist'] a",
        "[class*='playlist'] button",
        "[class*='playlist'] li"
      ].join(",")
    );
    if (control) {
      return true;
    }
    const labelNode = target.closest("a,button,[role='button'],li");
    if (labelNode) {
      const label = normalizeGuardText(labelNode.textContent);
      if (
        /(下一集|下集|下一话|下一話|下一期|next\s*episode)/i.test(
          label
        ) ||
        readEpisodeMarker(label)
      ) {
        return true;
      }
    }
    return false;
  };

  const existingPageGuard = window.__videoTrackerPageResumeGuard;
  if (existingPageGuard && existingPageGuard.cancelled) {
    return {
      cancelled: true,
      found: false,
      reason: existingPageGuard.resetLoop ? "reset-loop" : "",
      seeked: false
    };
  }
  if (
    existingPageGuard &&
    existingPageGuard.active &&
    existingPageGuard.contextKey &&
    existingPageGuard.contextKey !== readResumeContext()
  ) {
    deactivatePageGuard(existingPageGuard, true);
    cancelAllVideoGuards();
    return { cancelled: true, found: false, seeked: false };
  }
  const videos = [];
  const visitedRoots = new Set();
  const visitedVideos = new Set();
  const collectVideos = (root) => {
    if (!root || visitedRoots.has(root)) {
      return;
    }
    visitedRoots.add(root);

    for (const video of root.querySelectorAll(
      "video, fake-iframe-video, fake-video"
    )) {
      if (!visitedVideos.has(video)) {
        visitedVideos.add(video);
        videos.push(video);
      }
    }
    for (const element of root.querySelectorAll("*")) {
      if (element.shadowRoot) {
        collectVideos(element.shadowRoot);
      }
    }
  };
  collectVideos(document);
  const isPreviewPlayer = (video) => {
    let node = video && video.parentElement;
    for (let depth = 0; depth < 10 && node; depth += 1) {
      const marker = [
        node.id,
        typeof node.className === "string" ? node.className : "",
        node.getAttribute ? node.getAttribute("data-role") : ""
      ]
        .filter(Boolean)
        .join(" ");
      if (
        /preview-mini-player|preview-player|video-preview|hover-preview/i.test(
          marker
        )
      ) {
        return true;
      }
      const root =
        typeof node.getRootNode === "function" ? node.getRootNode() : null;
      node =
        node.parentElement || (root && root.host ? root.host : null);
    }
    return false;
  };
  let bestVideo = null;
  let bestScore = -Infinity;

  for (const video of videos) {
    const rect = video.getBoundingClientRect();
    const style = getComputedStyle(video);
    const duration = Number(video.duration);
    if (
      style.display === "none" ||
      style.visibility === "hidden" ||
      !Number.isFinite(duration) ||
      duration <= 0
    ) {
      continue;
    }

    const durationCompatible =
      !minimumCompatibleDuration || duration >= minimumCompatibleDuration;
    const previewPlayer = isPreviewPlayer(video);
    const score =
      (video.__videoTrackerResumeTarget ? 1e15 : 0) +
      (durationCompatible ? 1e13 : 0) +
      (previewPlayer ? 0 : 1e12) +
      (!video.paused && !video.ended ? 1e10 : 0) +
      Math.max(0, rect.width) * Math.max(0, rect.height) * 100 +
      Math.min(duration, 10000);
    if (score > bestScore) {
      bestScore = score;
      bestVideo = video;
    }
  }

  if (!bestVideo) {
    return { found: false, seeked: false };
  }
  const duration = Number(bestVideo.duration);
  if (
    minimumCompatibleDuration &&
    duration < minimumCompatibleDuration
  ) {
    return {
      duration,
      found: true,
      reason: "duration-mismatch",
      seeked: false
    };
  }
  const introOutOfRange =
    Boolean(introOnly) &&
    desired > 0 &&
    desired > duration * 0.25;
  if (introOutOfRange) {
    return {
      currentTime: Number(bestVideo.currentTime) || 0,
      duration,
      found: true,
      seeked: true,
      shortIntroSkipped: true,
      videoSource: String(bestVideo.currentSrc || bestVideo.src || "")
    };
  }

  const maximumPosition = Math.max(0, duration - 0.5);
  const position = Math.min(desired, maximumPosition);
  const installResumeGuard = (video, targetPosition) => {
    let guard = video.__videoTrackerResumeGuard;
    const now = Date.now();
    if (!guard) {
      guard = {
        active: false,
        expiresAt: 0,
        playAttempted: false,
        position: 0,
        restoreCount: 0,
        restoring: false,
        userInteracted: false
      };
      try {
        video.__videoTrackerResumeGuard = guard;
      } catch (_error) {
        return;
      }

      const isSeekControl = (target) => {
        if (!target || typeof target.closest !== "function") {
          return false;
        }
        return Boolean(
          target.closest(
            [
              "input[type='range']",
              "[role='slider']",
              "[aria-valuenow]",
              "[class*='seek']",
              "[class*='slider']",
              "[class*='progress'][class*='bar']"
            ].join(",")
          )
        );
      };
      const stopForUser = (event) => {
        if (event.type === "keydown") {
          if (
            ![
              "ArrowLeft",
              "ArrowRight",
              "Home",
              "End",
              "PageUp",
              "PageDown"
            ].includes(event.key)
          ) {
            return;
          }
        } else {
          if (event.target === video) {
            const pageGuard = window.__videoTrackerPageResumeGuard;
            if (pageGuard) {
              deactivatePageGuard(pageGuard, true);
            }
            cancelAllVideoGuards();
            return;
          }
          if (isEpisodeSwitchControl(event.target)) {
            guard.active = false;
            guard.userInteracted = true;
            const pageGuard = window.__videoTrackerPageResumeGuard;
            if (pageGuard) {
              deactivatePageGuard(pageGuard, true);
            }
            cancelAllVideoGuards();
            return;
          }
          if (!isSeekControl(event.target)) {
            return;
          }
        }
        guard.active = false;
        guard.userInteracted = true;
        const pageGuard = window.__videoTrackerPageResumeGuard;
        if (
          pageGuard &&
          Math.abs(Number(pageGuard.position) - guard.position) <= 2
        ) {
          deactivatePageGuard(pageGuard, true);
        }
      };
      document.addEventListener("pointerdown", stopForUser, true);
      document.addEventListener("keydown", stopForUser, true);

      const restoreIfReset = () => {
        if (
          !guard.active ||
          guard.userInteracted ||
          guard.restoring ||
          Date.now() > guard.expiresAt
        ) {
          return;
        }
        const pageGuard = window.__videoTrackerPageResumeGuard;
        if (!pageGuard || !pageGuard.active) {
          guard.active = false;
          return;
        }
        if (
          pageGuard.contextKey &&
          readResumeContext() !== pageGuard.contextKey
        ) {
          deactivatePageGuard(pageGuard, true);
          guard.active = false;
          guard.userInteracted = true;
          return;
        }
        const sourceKey = readMediaSourceKey(video);
        if (
          pageGuard.sourceKey &&
          sourceKey &&
          sourceKey !== pageGuard.sourceKey
        ) {
          deactivatePageGuard(pageGuard, false);
          cancelAllVideoGuards();
          return;
        }
        const currentDuration = Number(video.duration);
        const currentTime = Number(video.currentTime) || 0;
        if (
          !Number.isFinite(currentDuration) ||
          currentDuration <= 0 ||
          guard.position >= currentDuration - 0.5
        ) {
          return;
        }
        const resetThreshold = Math.min(
          6,
          Math.max(1.5, guard.position * 0.03)
        );
        if (currentTime >= resetThreshold) {
          return;
        }

        if (
          guard.restoreCount >= maxResetRestores ||
          Number(pageGuard.restoreCount) >= maxResetRestores
        ) {
          pageGuard.resetLoop = true;
          deactivatePageGuard(pageGuard, true);
          cancelAllVideoGuards();
          return;
        }
        guard.restoreCount += 1;
        pageGuard.restoreCount = Number(pageGuard.restoreCount || 0) + 1;
        guard.restoring = true;
        try {
          video.currentTime = Math.min(
            guard.position,
            Math.max(0, currentDuration - 0.5)
          );
        } catch (_error) {
          // A replaced media element can reject an old guard seek.
        }
        setTimeout(() => {
          guard.restoring = false;
        }, 650);
      };

      for (const eventName of [
        "loadedmetadata",
        "canplay",
        "playing",
        "seeked",
        "timeupdate"
      ]) {
        video.addEventListener(eventName, restoreIfReset);
      }
    }

    const startingNewGuard =
      !guard.active ||
      now > guard.expiresAt ||
      Math.abs(Number(guard.position) - targetPosition) > 2;
    if (startingNewGuard) {
      guard.userInteracted = false;
    }
    guard.active = true;
    guard.expiresAt = now + guardDurationMs;
    guard.position = targetPosition;
  };

  const installPageResumeGuard = (
    targetPosition,
    contextKey,
    sourceKey,
    requestedEndingSkip
  ) => {
    let pageGuard = window.__videoTrackerPageResumeGuard;
    const guardNeedsReset =
      pageGuard &&
      (Date.now() > Number(pageGuard.expiresAt || 0) ||
        !pageGuard.active ||
        pageGuard.cancelled ||
        (contextKey &&
          pageGuard.contextKey &&
          pageGuard.contextKey !== contextKey) ||
        (sourceKey &&
          pageGuard.sourceKey &&
          pageGuard.sourceKey !== sourceKey));
    if (guardNeedsReset) {
      deactivatePageGuard(pageGuard, false);
      cancelAllVideoGuards();
      pageGuard = null;
      window.__videoTrackerPageResumeGuard = null;
    }
    if (!pageGuard) {
      pageGuard = {
        active: false,
        cancelled: false,
        contextKey,
        endingSkipped: false,
        endingSkipSeconds: requestedEndingSkip,
        expiresAt: 0,
        observer: null,
        playAttempted: false,
        position: 0,
        resetLoop: false,
        restoreCount: 0,
        sourceKey,
        timerId: 0
      };
      try {
        window.__videoTrackerPageResumeGuard = pageGuard;
      } catch (_error) {
        return false;
      }

      const findGuardVideo = () => {
        const videos = [];
        const visitedRoots = new Set();
        const visitedVideos = new Set();
        const visit = (root) => {
          if (!root || visitedRoots.has(root)) {
            return;
          }
          visitedRoots.add(root);
          for (const video of root.querySelectorAll(
            "video, fake-iframe-video, fake-video"
          )) {
            if (!visitedVideos.has(video)) {
              visitedVideos.add(video);
              videos.push(video);
            }
          }
          for (const element of root.querySelectorAll("*")) {
            if (element.shadowRoot) {
              visit(element.shadowRoot);
            }
          }
        };
        visit(document);
        return (
          videos
            .filter((video) => {
              const duration = Number(video.duration);
              const style = getComputedStyle(video);
              return (
                Number.isFinite(duration) &&
                duration > 0 &&
                style.display !== "none" &&
                style.visibility !== "hidden"
              );
            })
            .sort((left, right) => {
              const leftCompatible =
                !minimumCompatibleDuration ||
                Number(left.duration) >= minimumCompatibleDuration;
              const rightCompatible =
                !minimumCompatibleDuration ||
                Number(right.duration) >= minimumCompatibleDuration;
              const score = (video) => {
                const rect = video.getBoundingClientRect();
                return (
                  (Number(video.duration) >= minimumCompatibleDuration
                    ? 1e12
                    : 0) +
                  (!video.paused && !video.ended ? 1e10 : 0) +
                  Math.max(0, rect.width) * Math.max(0, rect.height)
                );
              };
              return (
                Number(rightCompatible) - Number(leftCompatible) ||
                score(right) - score(left)
              );
            })[0] || null
        );
      };

      const restoreGuardVideo = () => {
        if (!pageGuard.active || pageGuard.resetLoop) {
          return;
        }
        if (Date.now() > pageGuard.expiresAt) {
          deactivatePageGuard(pageGuard, false);
          return;
        }
        if (
          pageGuard.contextKey &&
          readResumeContext() !== pageGuard.contextKey
        ) {
          deactivatePageGuard(pageGuard, true);
          cancelAllVideoGuards();
          return;
        }
        const video = findGuardVideo();
        if (!video) {
          return;
        }
        const sourceChanges =
          pageGuard.sourceKey &&
          readMediaSourceKey(video) &&
          readMediaSourceKey(video) !== pageGuard.sourceKey;
        if (sourceChanges) {
          deactivatePageGuard(pageGuard, false);
          cancelAllVideoGuards();
          return;
        }
        if (!pageGuard.sourceKey) {
          pageGuard.sourceKey = readMediaSourceKey(video);
        }
        const duration = Number(video.duration);
        if (
          !Number.isFinite(duration) ||
          duration <= 0 ||
          pageGuard.position >= duration - 0.5
        ) {
          return;
        }
        if (
          pageGuard.endingSkipSeconds > 0 &&
          duration >= 300
        ) {
          const boundedEndingSkip = Math.min(
            pageGuard.endingSkipSeconds,
            duration * 0.08
          );
          const endingThreshold = Math.max(
            duration * 0.5,
            duration - boundedEndingSkip
          );
          const endingTime = Number(video.currentTime) || 0;
          if (
            pageGuard.endingSkipped &&
            endingTime < endingThreshold - 10
          ) {
            pageGuard.endingSkipped = false;
          }
          if (
            !pageGuard.endingSkipped &&
            endingTime >= endingThreshold &&
            endingTime < duration - 1
          ) {
            pageGuard.endingSkipped = true;
            try {
              video.currentTime = Math.max(0, duration - 0.15);
            } catch (_error) {
              pageGuard.endingSkipped = false;
            }
            return;
          }
        }
        installResumeGuard(video, pageGuard.position);
        const videoGuard = video.__videoTrackerResumeGuard;
        if (
          videoGuard &&
          (videoGuard.restoring || videoGuard.userInteracted)
        ) {
          return;
        }
        const currentTime = Number(video.currentTime) || 0;
        const resetThreshold = Math.min(
          6,
          Math.max(1.5, pageGuard.position * 0.03)
        );
        if (currentTime >= resetThreshold) {
          return;
        }
        if (
          Number(pageGuard.restoreCount) >= maxResetRestores ||
          Number(videoGuard && videoGuard.restoreCount) >= maxResetRestores
        ) {
          pageGuard.resetLoop = true;
          deactivatePageGuard(pageGuard, true);
          cancelAllVideoGuards();
          return;
        }
        pageGuard.restoreCount = Number(pageGuard.restoreCount || 0) + 1;
        if (videoGuard) {
          videoGuard.restoreCount = Number(videoGuard.restoreCount || 0) + 1;
          videoGuard.restoring = true;
        }
        try {
          video.currentTime = Math.min(
            pageGuard.position,
            Math.max(0, duration - 0.5)
          );
        } catch (_error) {
          // The page may be replacing the media element.
        }
        setTimeout(() => {
          if (videoGuard) {
            videoGuard.restoring = false;
          }
        }, 650);
      };

      const stopOnNavigation = () => {
        if (!pageGuard.active) {
          return;
        }
        if (
          pageGuard.contextKey &&
          readResumeContext() !== pageGuard.contextKey
        ) {
          deactivatePageGuard(pageGuard, true);
          cancelAllVideoGuards();
        }
      };
      const stopOnEpisodeClick = (event) => {
        if (!pageGuard.active) {
          return;
        }
        if (isEpisodeSwitchControl(event.target)) {
          deactivatePageGuard(pageGuard, true);
          cancelAllVideoGuards();
        }
      };
      try {
        window.addEventListener("popstate", stopOnNavigation);
        window.addEventListener("hashchange", stopOnNavigation);
        document.addEventListener(
          "pointerdown",
          stopOnEpisodeClick,
          true
        );
      } catch (_error) {
        // Some embedded documents restrict event registration.
      }

      const observer = new MutationObserver(restoreGuardVideo);
      pageGuard.observer = observer;
      const root = document.documentElement || document.body;
      if (root) {
        observer.observe(root, { childList: true, subtree: true });
      }
      pageGuard.timerId = setInterval(restoreGuardVideo, 500);
    }

    const now = Date.now();
    const startingNewGuard =
      !pageGuard.active ||
      now > pageGuard.expiresAt ||
      Math.abs(Number(pageGuard.position) - targetPosition) > 2;
    if (startingNewGuard) {
      pageGuard.cancelled = false;
      pageGuard.active = true;
      pageGuard.endingSkipped = false;
    }
    pageGuard.endingSkipSeconds = Number(requestedEndingSkip) || 0;
    if (contextKey) {
      pageGuard.contextKey = contextKey;
    }
    if (sourceKey) {
      pageGuard.sourceKey = sourceKey;
    }
    pageGuard.expiresAt = now + guardDurationMs;
    pageGuard.position = targetPosition;
    return true;
  };

  const contextKey = readResumeContext();
  const sourceKey = readMediaSourceKey(bestVideo);
  if (
    !installPageResumeGuard(
      position,
      contextKey,
      sourceKey,
      endingSkip
    )
  ) {
    return { cancelled: true, found: false, seeked: false };
  }
  installResumeGuard(bestVideo, position);

  try {
    bestVideo.__videoTrackerResumeTarget = true;
  } catch (_error) {
    // A page may expose a read-only video wrapper.
  }

  const currentTime = Number(bestVideo.currentTime) || 0;
  const tolerance = Math.min(4, Math.max(1, position * 0.01));
  const alreadyThere = currentTime + tolerance >= position;
  if (!alreadyThere) {
    try {
      bestVideo.currentTime = position;
    } catch (_error) {
      return {
        currentTime,
        duration,
        found: true,
        reason: "seek-failed",
        seeked: false
      };
    }
  }

  try {
    bestVideo.dispatchEvent(new Event("timeupdate", { bubbles: true }));
  } catch (_error) {
    // Native seeking already emits the standard media events.
  }

  const activePageGuard = window.__videoTrackerPageResumeGuard;
  if (
    bestVideo.paused &&
    activePageGuard &&
    !activePageGuard.playAttempted
  ) {
    activePageGuard.playAttempted = true;
    try {
      const playResult = bestVideo.play();
      if (playResult && typeof playResult.catch === "function") {
        playResult.catch(() => {});
      }
    } catch (_error) {
      // Autoplay can be denied; the stored position is still restored.
    }
  }

  return {
    currentTime: Number(bestVideo.currentTime) || currentTime,
    duration,
    found: true,
    guardArmed: true,
    pageGuardArmed: true,
    readyState: Number(bestVideo.readyState) || 0,
    seeked: true,
    videoSource: String(bestVideo.currentSrc || bestVideo.src || "")
  };
}

// This function is serialized into every frame by chrome.scripting.executeScript.
// Keep it self-contained: it cannot reference background.js variables.
function cancelPlaybackGuardInMainWorld() {
  const pageGuard = window.__videoTrackerPageResumeGuard;
  if (pageGuard) {
    pageGuard.active = false;
    pageGuard.cancelled = true;
    if (pageGuard.timerId) {
      clearInterval(pageGuard.timerId);
      pageGuard.timerId = 0;
    }
    if (pageGuard.observer) {
      pageGuard.observer.disconnect();
      pageGuard.observer = null;
    }
  }
  window.__videoTrackerPageResumeGuard = null;

  const visitedRoots = new Set();
  const visitedVideos = new Set();
  const visit = (root) => {
    if (!root || visitedRoots.has(root)) {
      return;
    }
    visitedRoots.add(root);
    for (const video of root.querySelectorAll(
      "video, fake-iframe-video, fake-video"
    )) {
      visitedVideos.add(video);
    }
    for (const element of root.querySelectorAll("*")) {
      if (element.shadowRoot) {
        visit(element.shadowRoot);
      }
    }
  };
  visit(document);
  for (const video of visitedVideos) {
    try {
      video.__videoTrackerResumeTarget = false;
      const guard = video.__videoTrackerResumeGuard;
      if (guard) {
        guard.active = false;
        guard.userInteracted = true;
        guard.expiresAt = 0;
      }
    } catch (_error) {
      // Ignore read-only media wrappers.
    }
  }
  return { cancelled: true };
}

// This function is serialized into every frame by chrome.scripting.executeScript.
// Keep it self-contained: it cannot reference background.js variables.
function skipPlaybackEndingInMainWorld(endingSkipSeconds) {
  const endingSkip = Math.max(
    0,
    Math.min(600, Math.round(Number(endingSkipSeconds) || 0))
  );
  if (!endingSkip) {
    return { skipped: false };
  }
  const videos = [];
  const visitedRoots = new Set();
  const visitedVideos = new Set();
  const visit = (root) => {
    if (!root || visitedRoots.has(root)) {
      return;
    }
    visitedRoots.add(root);
    for (const video of root.querySelectorAll(
      "video, fake-iframe-video, fake-video"
    )) {
      if (!visitedVideos.has(video)) {
        visitedVideos.add(video);
        videos.push(video);
      }
    }
    for (const element of root.querySelectorAll("*")) {
      if (element.shadowRoot) {
        visit(element.shadowRoot);
      }
    }
  };
  visit(document);
  const video =
    videos
      .filter((item) => {
        const duration = Number(item.duration);
        const style = getComputedStyle(item);
        return (
          Number.isFinite(duration) &&
          duration >= 300 &&
          style.display !== "none" &&
          style.visibility !== "hidden"
        );
      })
      .sort((left, right) => {
        const leftRect = left.getBoundingClientRect();
        const rightRect = right.getBoundingClientRect();
        return (
          Number(!right.paused && !right.ended) -
            Number(!left.paused && !left.ended) ||
          Math.max(0, rightRect.width) * Math.max(0, rightRect.height) -
            Math.max(0, leftRect.width) * Math.max(0, leftRect.height) ||
          Number(right.duration) - Number(left.duration)
        );
      })[0] || null;
  if (!video) {
    return { skipped: false };
  }
  const duration = Number(video.duration);
  const currentTime = Number(video.currentTime) || 0;
  const boundedEndingSkip = Math.min(endingSkip, duration * 0.08);
  const threshold = Math.max(
    duration * 0.5,
    duration - boundedEndingSkip
  );
  if (currentTime < threshold || currentTime >= duration - 1) {
    return { skipped: false };
  }
  try {
    video.currentTime = Math.max(0, duration - 0.15);
    return { skipped: true };
  } catch (_error) {
    return { skipped: false };
  }
}

// This function is serialized into the top frame (isolated world).
// Keep it self-contained: it cannot reference background.js variables.
function watchResumeEpisodeSwitchInIsolatedWorld() {
  const existingWatcher = globalThis.__videoTrackerResumeSwitchWatcher;
  if (
    existingWatcher &&
    typeof existingWatcher.refresh === "function"
  ) {
    existingWatcher.refresh();
    return;
  }
  let expireTimer = 0;
  const watcherToken = {
    refresh() {
      if (expireTimer) {
        clearTimeout(expireTimer);
      }
      expireTimer = setTimeout(cleanup, 45000);
    }
  };
  try {
    globalThis.__videoTrackerResumeSwitchWatcher = watcherToken;
  } catch (_error) {
    return;
  }
  const normalizeText = (value) =>
    String(value == null ? "" : value)
      .replace(/\s+/g, " ")
      .trim();
  const isEpisodeLabel = (value) =>
    /第\s*[0-9零〇一二两三四五六七八九十百千万]+\s*[集话話期回]|先行\s*\d{1,4}\s*[集话話]|\bS\d{1,2}\s*E\d{1,4}\b|\b(?:Episode|EP?)\s*[.\-:：]?\s*\d{1,4}\b|(?:^|[\s·_-])\d{1,4}\s*[集话話期回](?=$|[\s·_:：\-_|｜])/i.test(
      normalizeText(value)
    );
  const isEpisodeSwitchControl = (target) => {
    if (!target || typeof target.closest !== "function") {
      return false;
    }
    const link = target.closest("a[href]");
    if (link) {
      const href = link.getAttribute("href") || "";
      if (href && !/^javascript:/i.test(href)) {
        try {
          const destination = new URL(href, location.href);
          const current = new URL(location.href);
          const samePage =
            destination.origin === current.origin &&
            destination.pathname === current.pathname &&
            destination.search === current.search &&
            destination.hash === current.hash;
          if (!samePage) {
            return true;
          }
        } catch (_error) {
          return true;
        }
      }
    }
    const control = target.closest(
      [
        "[data-episode]",
        "[data-episode-id]",
        "[data-episode-number]",
        "[class*='episode-item']",
        "[class*='episode-link']",
        "[class*='episode-btn']",
        "[class*='episode-list'] a",
        "[class*='episode-list'] button",
        "[class*='episode-list'] li",
        "[class*='playlist-item']",
        "[class*='playlist'] a",
        "[class*='playlist'] button",
        "[class*='playlist'] li"
      ].join(",")
    );
    if (control) {
      return true;
    }
    const labelNode = target.closest("a,button,[role='button'],li");
    if (labelNode) {
      const label = normalizeText(labelNode.textContent);
      if (
        /(下一集|下集|下一话|下一話|下一期|next\s*episode)/i.test(
          label
        ) ||
        isEpisodeLabel(label)
      ) {
        return true;
      }
    }
    return false;
  };
  const cleanup = () => {
    if (expireTimer) {
      clearTimeout(expireTimer);
      expireTimer = 0;
    }
    try {
      document.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("popstate", notify, true);
      window.removeEventListener("hashchange", notify, true);
    } catch (_error) {
      // The document may already be unloading.
    }
    try {
      if (
        globalThis.__videoTrackerResumeSwitchWatcher === watcherToken
      ) {
        globalThis.__videoTrackerResumeSwitchWatcher = false;
      }
    } catch (_error) {
      // Ignore read-only global objects.
    }
  };
  const notify = () => {
    cleanup();
    try {
      chrome.runtime.sendMessage(
        { type: "VT_USER_EPISODE_SWITCH" },
        () => {
          void chrome.runtime.lastError;
        }
      );
    } catch (_error) {
      // The extension context may be reloading.
    }
  };
  const onPointerDown = (event) => {
    if (isEpisodeSwitchControl(event.target)) {
      notify();
    }
  };
  document.addEventListener("pointerdown", onPointerDown, true);
  window.addEventListener("popstate", notify, true);
  window.addEventListener("hashchange", notify, true);
  watcherToken.refresh();
}

async function installResumeSwitchWatcher(tabId) {
  if (!tabId) {
    return;
  }
  await executeScript({
    target: { frameIds: [0], tabId: Number(tabId) },
    func: watchResumeEpisodeSwitchInIsolatedWorld
  }).catch(() => {});
}

async function seekResultLooksLikeAdvertisement(tabId, result) {
  if (!result) {
    return false;
  }
  const videoSource = String(result.videoSource || "");
  if (sourceLooksLikeAdvertisement(videoSource)) {
    return true;
  }
  const duration = Math.max(0, Number(result.duration) || 0);
  if (duration > 0 && duration <= AD_DURATION_MAX_SEC) {
    const tab = await getTab(tabId).catch(() => null);
    const site = tab ? Core.getSite(tab.url || "") : null;
    if (site && site.id === "tencent") {
      return true;
    }
  }
  const snapshot = await getTabSnapshot(tabId, { fresh: true }).catch(
    () => null
  );
  return Boolean(snapshot && snapshot.adDetected);
}

async function seekTabPlayback(
  tabId,
  position,
  duration,
  resumeAttempt,
  expectedEpisodeNumber,
  endingSkipSeconds,
  introOnly
) {
  let lastError = "";
  let lastReason = "";
  let lastMatch = null;
  let stableSamples = 0;
  let baselineUrl = "";

  for (
    let attemptIndex = 0;
    attemptIndex < RESUME_SEEK_MAX_ATTEMPTS;
    attemptIndex += 1
  ) {
    if (resumeAttempt && resumeAttempt.cancelled) {
      return { cancelled: true, resumed: false };
    }
    try {
      const tab = await getTab(tabId).catch(() => null);
      if (tab) {
        const tabUrl = /^https?:\/\//i.test(tab.url || "")
          ? normalizeResumePageUrl(tab.url)
          : "";
        if (!baselineUrl && tabUrl) {
          baselineUrl = tabUrl;
        } else if (
          baselineUrl &&
          tabUrl &&
          resumePageUrlChanged(baselineUrl, tab.url)
        ) {
          resumeGuards.delete(Number(tabId));
          return { cancelled: true, resumed: false };
        }
        if (expectedEpisodeNumber != null && tab.title) {
          const observedEpisode = Core.parseEpisodeNumber(tab.title);
          if (
            observedEpisode != null &&
            observedEpisode !== expectedEpisodeNumber
          ) {
            resumeGuards.delete(Number(tabId));
            return { cancelled: true, resumed: false };
          }
        }
      }
      const results = await executeScript({
        args: [
          position,
          duration,
          Number(endingSkipSeconds) || 0,
          Boolean(introOnly)
        ],
        target: { allFrames: true, tabId },
        world: "MAIN",
        func: seekPlaybackInMainWorld
      });
      const allResults = results
        .map((injection) => injection && injection.result)
        .filter(Boolean);
      if (resumeAttempt && resumeAttempt.cancelled) {
        resumeGuards.delete(Number(tabId));
        return { cancelled: true, resumed: false };
      }
      const cancelledResult = allResults.find((result) => result.cancelled);
      if (cancelledResult) {
        resumeGuards.delete(Number(tabId));
        return {
          cancelled: true,
          reason: cancelledResult.reason || "",
          resumed: false
        };
      }
      const matches = allResults
        .filter((result) => result.found && result.seeked)
        .sort((left, right) => {
          const leftDistance = Math.abs(
            Number(left.currentTime) - Number(position)
          );
          const rightDistance = Math.abs(
            Number(right.currentTime) - Number(position)
          );
          return leftDistance - rightDistance;
        });
      const bestMatch = matches[0] || null;
      if (bestMatch) {
        const matchDuration = Math.max(0, Number(bestMatch.duration) || 0);
        const targetPosition = matchDuration
          ? Math.min(position, Math.max(0, matchDuration - 0.5))
          : position;
        const matchCurrentTime = Math.max(
          0,
          Number(bestMatch.currentTime) || 0
        );
        const tolerance = Math.min(
          4,
          Math.max(1, targetPosition * 0.01)
        );
        const introMatchIsAdvertisement =
          Boolean(introOnly) &&
          Boolean(bestMatch.shortIntroSkipped) &&
          (await seekResultLooksLikeAdvertisement(tabId, bestMatch));
        if (introMatchIsAdvertisement) {
          stableSamples = 0;
          lastMatch = null;
          lastReason = "advertisement";
        } else if (
          bestMatch.shortIntroSkipped ||
          matchCurrentTime + tolerance >= targetPosition
        ) {
          stableSamples += 1;
          lastMatch = bestMatch;
        } else {
          stableSamples = 0;
        }
      } else {
        stableSamples = 0;
      }

      const durationMismatch = allResults.find(
        (result) => result.reason === "duration-mismatch"
      );
      if (durationMismatch) {
        lastReason = "duration-mismatch";
      }

      if (stableSamples >= RESUME_SEEK_STABLE_SAMPLES && lastMatch) {
        return {
          currentTime: Math.max(
            0,
            Number(lastMatch.currentTime) || position
          ),
          duration: Math.max(0, Number(lastMatch.duration) || 0),
          introSkipped: !Boolean(lastMatch.shortIntroSkipped),
          resumed: true,
          shortIntroSkipped: Boolean(lastMatch.shortIntroSkipped),
          videoSource: String(lastMatch.videoSource || "")
        };
      }
    } catch (error) {
      lastError = error instanceof Error ? error.message : String(error);
    }
    if (attemptIndex + 1 < RESUME_SEEK_MAX_ATTEMPTS) {
      await delay(RESUME_SEEK_RETRY_MS);
    }
  }

  return { error: lastError || lastReason, resumed: false };
}

async function resumeShow(message) {
  const showId = limitText(message.id, 80);
  const requestedEpisodeId = limitText(
    message.episodeId || message.episodeStorageKey,
    180
  );
  if (!showId) {
    throw new Error(I18n.t("追踪记录不存在"));
  }

  const [show, storedEpisodes, latestStates, appSettings] =
    await Promise.all([
    getRecord(showId),
    getAllEpisodes(),
    getAllLatestEpisodeStates(),
    getAppSettings()
  ]);
  if (!show) {
    throw new Error(I18n.t("追踪记录不存在"));
  }

  const episodes = synthesizeCurrentEpisodes([show], storedEpisodes);
  let latestState =
    latestStates.find((state) => state.showId === show.id) || null;
  const requestedEpisode = requestedEpisodeId
    ? episodes.find(
        (episode) =>
          episode.id === requestedEpisodeId ||
          episode.storageKey === requestedEpisodeId
      ) || null
    : null;
  if (requestedEpisodeId && !requestedEpisode) {
    throw new Error(I18n.t("追踪记录不存在"));
  }
  if (!requestedEpisode) {
    latestState = await resolveLatestEpisodeTargetUrl(
      show,
      episodes,
      latestState
    );
  }
  let selection = requestedEpisode
    ? {
        allComplete: episodes
          .filter((episode) => episode.showId === show.id)
          .every(resumeEpisodeIsComplete),
        canResume: resumePositionIsUsable(requestedEpisode),
        current: requestedEpisode,
        target: requestedEpisode
      }
    : selectResumeTarget(show, episodes, latestState);
  if (
    !requestedEpisode &&
    selection.nextEpisodeTarget &&
    !/^https?:\/\//i.test(selection.target.url || "")
  ) {
    const targetUrl = await resolveNextEpisodeTargetUrl(
      show,
      episodes,
      selection,
      latestState
    );
    if (targetUrl) {
      selection = {
        ...selection,
        target: { ...selection.target, url: targetUrl }
      };
    }
  }
  const target = selection.target;
  const url = String(target.url || show.url || "");
  if (!/^https?:\/\//i.test(url)) {
    throw new Error(I18n.t("这条记录没有可打开的页面"));
  }

  let tab = await findReusableTab(url);
  const reusedTab = Boolean(tab);
  if (reusedTab) {
    tab = await activateTab(tab);
  } else {
    tab = await createTab({ active: true, url });
  }
  if (!tab || !tab.id) {
    throw new Error(I18n.t("无法打开观看页面"));
  }

  const readyTab = await waitForTabReady(
    tab.id,
    RESUME_TAB_LOAD_TIMEOUT_MS
  );
  const storedPosition = Math.max(0, Number(target.position) || 0);
  const duration = Math.max(0, Number(target.duration) || 0);
  let shouldResume = selection.canResume;
  const effectiveSkip = effectiveShowSkipSettings(show, appSettings);
  let introPosition = 0;
  const configuredIntroSkip = effectiveSkip.skipIntroSeconds;
  if (configuredIntroSkip > 0) {
    const introTolerance = Math.min(
      4,
      Math.max(1, configuredIntroSkip * 0.01)
    );
    const startsInsideIntro =
      storedPosition <= 0 ||
      storedPosition + introTolerance < configuredIntroSkip;
    const introFitsContent =
      duration <= 0 || configuredIntroSkip <= duration * 0.25;
    if (startsInsideIntro && introFitsContent) {
      introPosition = configuredIntroSkip;
      shouldResume = false;
    }
  }
  let requestedPosition = shouldResume
    ? Math.max(0, storedPosition - RESUME_REWIND_SECONDS)
    : introPosition;
  let shouldSeek = shouldResume || introPosition > 0;
  if (!shouldResume && introPosition > 0) {
    await cancelPlaybackGuardsOnTab(tab.id);
    const confirmed = await waitForSkipConfirmation(tab.id, "intro");
    if (!confirmed) {
      introPosition = 0;
      requestedPosition = 0;
      shouldSeek = false;
      await setResumeOverlay(tab.id, "", 0);
      await maybeResumeTrackedTab(tab.id).catch(() => {});
      return {
        allComplete: selection.allComplete,
        cancelled: false,
        currentTime: 0,
        episodeLabel: target.episodeLabel || show.episodeLabel || "",
        ok: true,
        requestedPosition: 0,
        reusedTab,
        resumed: false,
        skippedIntro: false,
        skipCancelled: true,
        tabId: tab.id,
        url
      };
    }
  }
  let resumeAttempt = null;
  if (shouldSeek) {
    await cancelPlaybackGuardsOnTab(tab.id);
    await installResumeSwitchWatcher(tab.id);
    const readyUrl = normalizeResumePageUrl(
      (readyTab && readyTab.url) || url
    );
    resumeGuards.set(Number(tab.id), {
      episodeNumber: Core.parseEpisodeNumber(
        target.episodeLabel || show.episodeLabel
      ),
      expiresAt: Date.now() + 35000,
      url: readyUrl
    });
    await setResumeOverlay(
      tab.id,
      I18n.t(
        shouldResume
          ? "正在恢复播放位置 {time}"
          : "正在跳过开头至 {time}",
        {
          time: Core.formatTime(requestedPosition)
        }
      )
    );
  }
  let seekResult = { resumed: false };
  if (shouldSeek) {
    resumeAttempt = beginResumeAttempt(tab.id);
    seekResult = await seekTabPlayback(
      tab.id,
      requestedPosition,
      duration,
      resumeAttempt,
      Core.parseEpisodeNumber(target.episodeLabel || show.episodeLabel),
      0,
      !shouldResume
    ).finally(() => endResumeAttempt(resumeAttempt));
  }
  if (seekResult.cancelled) {
    resumeGuards.delete(Number(tab.id));
    await cancelPlaybackGuardsOnTab(tab.id);
    if (seekResult.reason === "reset-loop") {
      await setResumeOverlay(
        tab.id,
        I18n.t("无法自动恢复播放位置，请拖动进度条到 {time}", {
          time: Core.formatTime(requestedPosition)
        }),
        4200
      );
    } else {
      await setResumeOverlay(tab.id, "", 0);
    }
    await maybeResumeTrackedTab(tab.id).catch(() => {});
    return {
      allComplete: selection.allComplete,
      cancelled: true,
      currentTime: 0,
      episodeLabel: target.episodeLabel || show.episodeLabel || "",
      ok: true,
      requestedPosition: 0,
      reusedTab,
      resumed: false,
      tabId: tab.id,
      url
    };
  }
  if (seekResult.resumed) {
    resumeGuards.set(Number(tab.id), {
      episodeNumber: Core.parseEpisodeNumber(
        target.episodeLabel || show.episodeLabel
      ),
      expiresAt: Date.now() + 35000,
      url: normalizeResumePageUrl(
        (readyTab && readyTab.url) || url
      )
    });
    if (shouldResume || !seekResult.shortIntroSkipped) {
      await setResumeOverlay(
        tab.id,
        I18n.t(
          shouldResume
            ? "已恢复播放位置 {time}"
            : "已跳过开头至 {time}",
          {
            time: Core.formatTime(seekResult.currentTime)
          }
        ),
        1200
      );
    } else {
      await setResumeOverlay(tab.id, "", 0);
    }
    const resumedSession = await maybeResumeTrackedTab(tab.id).catch(
      () => null
    );
    if (resumedSession) {
      resumedSession.lastObservedAt = Date.now();
      resumedSession.lastObservedPosition = Math.max(
        0,
        Number(seekResult.currentTime) || 0
      );
      resumedSession.watchedSeconds = 0;
      if (seekResult.duration) {
        resumedSession.contentDuration = seekResult.duration;
      }
      if (seekResult.videoSource) {
        resumedSession.contentSourceKey = videoSourceKey(
          seekResult.videoSource
        );
      }
      await saveSessions().catch(() => {});
    }
  } else if (shouldResume) {
    resumeGuards.delete(Number(tab.id));
    await setResumeOverlay(
      tab.id,
      I18n.t("无法自动恢复播放位置，请拖动进度条到 {time}", {
        time: Core.formatTime(requestedPosition)
      }),
      4200
    );
  } else if (shouldSeek) {
    resumeGuards.delete(Number(tab.id));
  }

  const introSkipped = Boolean(
    !shouldResume &&
    seekResult.resumed &&
    !seekResult.shortIntroSkipped
  );
  return {
    allComplete: selection.allComplete,
    currentTime: seekResult.resumed
      ? seekResult.currentTime
      : storedPosition,
    episodeLabel: target.episodeLabel || show.episodeLabel || "",
    ok: true,
    requestedPosition,
    reusedTab,
    resumed: Boolean(shouldResume && seekResult.resumed),
    skippedIntro: introSkipped,
    tabId: tab.id,
    url
  };
}

function createWatchPending(identity, now, paused, position) {
  const currentPosition = Math.max(0, Number(position) || 0);
  return {
    identity,
    lastObservedAt: now,
    lastPaused: Boolean(paused),
    maxPosition: currentPosition,
    startPosition: currentPosition,
    watchedMs: 0
  };
}

function advanceWatchPending(existing, identity, now, paused, position) {
  if (!existing || existing.identity !== identity) {
    return createWatchPending(identity, now, paused, position);
  }

  const currentPosition = Math.max(0, Number(position) || 0);
  const elapsed = Math.max(
    0,
    Math.min(now - Number(existing.lastObservedAt || now), MAX_WATCH_SAMPLE_MS)
  );
  return {
    identity,
    lastObservedAt: now,
    lastPaused: Boolean(paused),
    maxPosition: Math.max(
      Number(existing.maxPosition) || Number(existing.startPosition) || 0,
      currentPosition
    ),
    startPosition: Math.max(
      0,
      Number(existing.startPosition) || 0
    ),
    watchedMs:
      Number(existing.watchedMs || 0) + (existing.lastPaused ? 0 : elapsed)
  };
}

function watchPendingConfirmed(pending) {
  if (!pending) {
    return false;
  }
  const startPosition = Math.max(0, Number(pending.startPosition) || 0);
  const maxPosition = Math.max(
    startPosition,
    Number(pending.maxPosition) || 0
  );
  return (
    Number(pending.watchedMs || 0) >= REGRESSION_CONFIRM_MS &&
    maxPosition - startPosition >= REGRESSION_CONFIRM_PROGRESS_SECONDS
  );
}

function snapshotRegressesEpisode(record, snapshot) {
  const recordedEpisode = Core.parseEpisodeNumber(record.episodeLabel);
  const observedEpisode = Core.parseEpisodeNumber(snapshot.episodeLabel);
  return (
    recordedEpisode != null &&
    observedEpisode != null &&
    observedEpisode < recordedEpisode
  );
}

function snapshotIsSameEpisode(record, snapshot) {
  const recordedEpisode = Core.normalizeText(record.episodeLabel);
  const observedEpisode = Core.normalizeText(snapshot.episodeLabel);
  return !recordedEpisode || !observedEpisode || recordedEpisode === observedEpisode;
}

function snapshotEpisodeKey(snapshot) {
  return (
    Core.normalizeText(snapshot && snapshot.episodeLabel) ||
    normalizeResumePageUrl(snapshot && snapshot.url)
  );
}

function trackedEpisodeKey(session, record) {
  const storedKey = Core.normalizeText(session && session.episodeKey);
  if (storedKey) {
    return storedKey;
  }
  if (record && record.episodeSource === "manual") {
    return "";
  }
  return Core.normalizeText(record && record.episodeLabel);
}

function episodeIdentityChanged(previousKey, nextKey) {
  const previous = Core.normalizeText(previousKey).toLocaleLowerCase();
  const next = Core.normalizeText(nextKey).toLocaleLowerCase();
  if (!previous || !next || previous === next) {
    return false;
  }
  const previousNumber = Core.parseEpisodeNumber(previous);
  const nextNumber = Core.parseEpisodeNumber(next);
  if (previousNumber != null && nextNumber != null) {
    return previousNumber !== nextNumber;
  }
  return true;
}

function episodeIdentityAdvanced(previousKey, nextKey) {
  const previousNumber = Core.parseEpisodeNumber(previousKey);
  const nextNumber = Core.parseEpisodeNumber(nextKey);
  return (
    previousNumber != null &&
    nextNumber != null &&
    nextNumber > previousNumber
  );
}

function videoSourceKey(value) {
  try {
    const source = new URL(value);
    return `${source.origin}${source.pathname}`;
  } catch (_error) {
    return limitText(value, 600);
  }
}

function sourceLooksLikeAdvertisement(value) {
  const key = videoSourceKey(value);
  return /(^|[/_.-])(ad|ads|advert|advertisement|adplayer|ad-player|preroll|pre-roll|midroll|mid-roll)([/_.-]|$)/i.test(
    key
  );
}

function updateNaturalWatchProgress(session, snapshot, now) {
  const position = Math.max(0, Number(snapshot.currentTime) || 0);
  const lastPosition = Number(session.lastObservedPosition);
  const lastObservedAt = Number(session.lastObservedAt);
  if (Number.isFinite(lastPosition) && Number.isFinite(lastObservedAt)) {
    const delta = position - lastPosition;
    const elapsedSeconds = Math.max(0, (now - lastObservedAt) / 1000);
    const maximumStep = Math.max(5, elapsedSeconds * 3 + 5);
    if (delta > 0 && delta <= maximumStep) {
      session.watchedSeconds =
        (Number(session.watchedSeconds) || 0) +
        Math.min(delta, MAX_WATCH_SAMPLE_MS / 1000);
    }
  }
  session.lastObservedPosition = position;
  session.lastObservedAt = now;
}

function episodeReachedSkippedEnding(snapshot, endingSkipSeconds) {
  const duration = Math.max(0, Number(snapshot.duration) || 0);
  const position = Math.max(0, Number(snapshot.currentTime) || 0);
  const endingSkip = Math.max(
    0,
    Math.min(MAX_SKIP_SECONDS, Number(endingSkipSeconds) || 0)
  );
  if (endingSkip <= 0 || duration < CONTENT_DURATION_MIN_SEC) {
    return false;
  }
  const boundedEndingSkip = Math.min(endingSkip, duration * 0.08);
  return (
    position >=
      Math.max(duration * 0.5, duration - boundedEndingSkip) &&
    position < duration - 1
  );
}

function episodeIntroSkipTarget(snapshot, introSkipSeconds) {
  const duration = Math.max(0, Number(snapshot && snapshot.duration) || 0);
  const position = Math.max(
    0,
    Number(snapshot && snapshot.currentTime) || 0
  );
  const introSkip = Math.max(
    0,
    Math.min(MAX_SKIP_SECONDS, Math.round(Number(introSkipSeconds) || 0))
  );
  if (introSkip <= 0 || duration <= 0 || introSkip > duration * 0.25) {
    return 0;
  }
  const tolerance = Math.min(4, Math.max(1, introSkip * 0.01));
  if (position + tolerance >= introSkip || position >= duration - 1) {
    return 0;
  }
  return Math.min(introSkip, Math.max(0, duration - 0.5));
}

function episodeReachedCompletion(
  snapshot,
  session,
  endingSkipSeconds
) {
  const duration = Math.max(0, Number(snapshot.duration) || 0);
  const position = Math.max(0, Number(snapshot.currentTime) || 0);
  if (!duration) {
    return false;
  }
  if (
    snapshot.ended ||
    (duration > 0 && duration - position <= 1)
  ) {
    return true;
  }
  if (episodeReachedSkippedEnding(snapshot, endingSkipSeconds)) {
    return true;
  }
  if (position / duration < COMPLETION_PROGRESS_RATIO) {
    return false;
  }
  const requiredWatchSeconds = Math.min(
    COMPLETION_MIN_WATCH_SECONDS,
    Math.max(60, duration * 0.2)
  );
  return Number(session.watchedSeconds) >= requiredWatchSeconds;
}

function evaluateAdvertisement(snapshot, record, session, now) {
  const duration = Math.max(0, Number(snapshot.duration) || 0);
  const sourceKey = videoSourceKey(snapshot.videoSource || "");
  const baseline = Math.max(
    Number(record && record.duration) || 0,
    Number(session.contentDuration) || 0
  );

  if (snapshot.adDetected) {
    return { blocked: true, reason: snapshot.adReason || "ad-signal" };
  }
  if (sourceLooksLikeAdvertisement(snapshot.videoSource)) {
    return { blocked: true, reason: "ad-source" };
  }
  if (
    snapshot.site === "tencent" &&
    duration > 0 &&
    duration <= AD_DURATION_MAX_SEC
  ) {
    return { blocked: true, reason: "short-duration" };
  }

  if (baseline >= CONTENT_DURATION_MIN_SEC && duration > 0) {
    if (duration <= AD_DURATION_MAX_SEC) {
      return { blocked: true, reason: "duration-drop" };
    }
    if (
      record &&
      snapshotIsSameEpisode(record, snapshot) &&
      duration < baseline * AD_DURATION_DROP_RATIO
    ) {
      return { blocked: true, reason: "duration-drop" };
    }

    const sourceChanged =
      session.contentSourceKey &&
      sourceKey &&
      sourceKey !== session.contentSourceKey;
    const significantDurationChange =
      Math.abs(duration - baseline) / baseline > 0.2;
    if (sourceChanged && significantDurationChange) {
      const observationKey = [
        sourceKey,
        Math.round(duration),
        Core.normalizeText(snapshot.episodeLabel)
      ].join("|");
      if (session.adObservationKey !== observationKey) {
        session.adObservationKey = observationKey;
        session.adObservationSince = now;
      }
      if (
        now - Number(session.adObservationSince || now) <
        AD_STABILITY_MS
      ) {
        return { blocked: true, reason: "unstable-source" };
      }
    }
  }

  session.adObservationKey = "";
  session.adObservationSince = 0;
  if (duration > 0) {
    session.contentDuration = duration;
  }
  if (sourceKey) {
    session.contentSourceKey = sourceKey;
  }
  return { blocked: false, reason: "" };
}

async function startTracking(message) {
  const tabId = Number(message.tabId);
  if (!tabId) {
    throw new Error(I18n.t("没有找到当前标签页"));
  }

  const snapshot = await getTabSnapshot(tabId, { fresh: true });
  if (!snapshot || !snapshot.canTrack) {
    throw new Error(
      snapshot && snapshot.error
        ? I18n.t("无法读取视频：{error}", { error: snapshot.error })
        : I18n.t("当前页面还没有可记录的播放进度")
    );
  }
  await clearTrackingSuppression(tabId);

  const seriesKey =
    limitText(snapshot.seriesKey, 240) ||
    Core.deriveSeriesKey(snapshot.url, snapshot.title);
  const showId = Core.createShowId(seriesKey);
  const existingRecord = await getRecord(showId);
  const existingStatus = existingRecord
    ? sanitizeRecord(existingRecord)
    : null;
  const previousMaxWatched = Number(
    existingStatus?.maxWatchedEpisodeNumber
  ) || 0;
  const watchedEpisodeNumber =
    Core.parseEpisodeNumber(
      message.episodeLabel || snapshot.episodeLabel
    ) || 0;
  const watchedNewEpisode = Boolean(
    existingStatus &&
      watchedEpisodeNumber > previousMaxWatched
  );
  const keepCompleted = Boolean(
    existingStatus?.completed && !watchedNewEpisode
  );
  const snapshotRecord = recordFromSnapshot(snapshot, {
    episodeLabel: message.episodeLabel,
    episodeSource: message.episodeSource,
    id: showId,
    name: message.name || snapshot.title
  });
  const candidateStatus = keepCompleted
    ? "completed"
    : existingStatus && existingStatus.status !== "completed"
      ? existingStatus.status
      : "normal";
  const candidateStatusChanged = Boolean(
    existingStatus && existingStatus.status !== candidateStatus
  );
  const candidateRecord = sanitizeRecord({
    ...snapshotRecord,
    coldAt:
      candidateStatus === "cold"
        ? existingStatus?.coldAt || snapshotRecord.updatedAt
        : 0,
    completedAt:
      candidateStatus === "completed"
        ? existingStatus?.completedAt || snapshotRecord.updatedAt
        : 0,
    episodeLabel:
      existingStatus?.episodeSource === "manual"
        ? existingStatus.episodeLabel
        : snapshotRecord.episodeLabel,
    episodeSource:
      existingStatus?.episodeSource === "manual"
        ? "manual"
        : snapshotRecord.episodeSource,
    favoriteAt:
      candidateStatus === "favorite"
        ? existingStatus?.favoriteAt || snapshotRecord.updatedAt
        : 0,
    metadataUpdatedAt: existingStatus?.metadataUpdatedAt || 0,
    maxWatchedEpisodeLabel: existingStatus?.maxWatchedEpisodeLabel,
    maxWatchedEpisodeNumber: Math.max(
      previousMaxWatched,
      watchedEpisodeNumber
    ),
    name:
      existingStatus && existingStatus.metadataUpdatedAt > 0
        ? existingStatus.name
        : snapshotRecord.name,
    skipEndingSeconds:
      existingStatus?.skipEndingSeconds ?? null,
    skipIntroSeconds:
      existingStatus?.skipIntroSeconds ?? null,
    skipUpdatedAt: existingStatus?.skipUpdatedAt || 0,
    status: candidateStatus,
    statusUpdatedAt: candidateStatusChanged
      ? snapshotRecord.updatedAt
      : existingStatus?.statusUpdatedAt || 0
  });
  const sessions = await loadSessions();
  const now = Date.now();
  const session = {
    adObservationKey: "",
    adObservationSince: 0,
    contentDuration: Number(existingRecord && existingRecord.duration) || 0,
    contentSourceKey: "",
    episodeKey: snapshotEpisodeKey(snapshot),
    lastObservedAt: now,
    lastObservedPosition: Number(snapshot.currentTime) || 0,
    lastSyncAt: now,
    seriesKey,
    showId,
    startedAt: now,
    watchedSeconds: 0
  };
  await refreshLatestEpisodeFromVisitedTab(
    tabId,
    existingRecord || candidateRecord,
    snapshot.url
  ).catch(() => {});
  const adGuard = evaluateAdvertisement(snapshot, existingRecord, session, now);
  if (adGuard.blocked) {
    session.pendingRecord = existingRecord ? null : candidateRecord;
    sessions[tabId] = session;
    await saveSessions();
    setBadge(tabId, true);
    createTrackingAlarm();
    return {
      advertisement: true,
      deferredSync: false,
      guardPending: true,
      ok: true,
      reason: adGuard.reason,
      record: existingRecord,
      session
    };
  }

  let record = candidateRecord;
  let writeResult = { episode: null, record: candidateRecord, synced: true };
  let guardPending = false;

  if (existingRecord && snapshotRegressesEpisode(existingRecord, snapshot)) {
    session.episodeRegression = createWatchPending(
      Core.normalizeText(snapshot.episodeLabel) || snapshot.url,
      now,
      snapshot.paused,
      snapshot.currentTime
    );
    record = existingRecord;
    guardPending = true;
  } else if (
    existingRecord &&
    snapshotIsSameEpisode(existingRecord, snapshot) &&
    snapshot.currentTime + POSITION_REGRESSION_TOLERANCE_SEC <
      existingRecord.position
  ) {
    session.positionRegression = createWatchPending(
      Core.normalizeText(snapshot.episodeLabel) ||
        Core.normalizeText(existingRecord.episodeLabel) ||
        snapshot.url,
      now,
      snapshot.paused,
      snapshot.currentTime
    );
    record = existingRecord;
    guardPending = true;
  } else {
    const device = await getLocalDeviceProfile();
    const episodeId = episodeIdFor(
      candidateRecord.id,
      Core.normalizeText(candidateRecord.episodeLabel) ||
        snapshot.url ||
        candidateRecord.url
    );
    const existingEpisode = await getEpisodeRecord(episodeId);
    const episodeRecord = episodeRecordFromSnapshot(
      candidateRecord,
      snapshot,
      existingEpisode,
      device,
      episodeReachedCompletion(snapshot, session)
    );
    writeResult = await writeRecord(candidateRecord, episodeRecord);
  }

  sessions[tabId] = session;
  await saveSessions();
  setBadge(tabId, true);
  createTrackingAlarm();
  await updateLatestUpdateBadge().catch(() => {});

  return {
    deferredSync: !guardPending && !writeResult.synced,
    guardPending,
    ok: true,
    record: writeResult.record,
    session
  };
}

async function updateTrackedTab(tabId, options) {
  const settings = options || {};
  const sessions = await loadSessions();
  const session = sessions[tabId];
  if (!session) {
    return { active: false };
  }

  const snapshot = await getTabSnapshot(tabId, { fresh: true });
  if (!snapshot || !snapshot.hasVideo || !snapshot.duration) {
    return { active: true, written: false };
  }

  const storedRecord = await getRecord(session.showId);
  const record =
    storedRecord ||
    (session.pendingRecord ? sanitizeRecord(session.pendingRecord) : null);
  if (!record) {
    delete sessions[tabId];
    await saveSessions();
    setBadge(tabId, false);
    return { active: false, reason: "record-missing" };
  }

  if (snapshot.seriesKey !== session.seriesKey) {
    delete sessions[tabId];
    await saveSessions();
    setBadge(tabId, false);
    return { active: false, reason: "series-changed" };
  }

  const pageUrlChanged = resumePageUrlChanged(
    normalizeResumePageUrl(record.url),
    snapshot.url || record.url
  );
  const now = Date.now();
  const previousSourceKey = String(session.contentSourceKey || "");
  const previousEpisodeKey = trackedEpisodeKey(session, record);
  const previousObservedPosition = Math.max(
    0,
    Number(session.lastObservedPosition) || 0
  );
  const previousContentDuration = Math.max(
    0,
    Number(session.contentDuration) || 0
  );
  const nextEpisodeKey = snapshotEpisodeKey(snapshot);
  const adGuard = evaluateAdvertisement(snapshot, record, session, now);
  sessions[tabId] = session;
  if (adGuard.blocked) {
    session.lastObservedAt = now;
    session.lastObservedPosition = Math.max(
      0,
      Number(snapshot.currentTime) || 0
    );
    await saveSessions();
    return {
      active: true,
      guard: "advertisement",
      reason: adGuard.reason,
      written: false
    };
  }
  updateNaturalWatchProgress(session, snapshot, now);

  const observedEpisode =
    Core.normalizeText(snapshot.episodeLabel) || snapshot.url;
  const episodeChanged = episodeIdentityChanged(
    previousEpisodeKey,
    nextEpisodeKey
  );
  const sameEpisode = snapshotIsSameEpisode(record, snapshot);
  let shouldRefreshLatest = pageUrlChanged || episodeChanged;
  if (!shouldRefreshLatest && settings.force) {
    const latestState = await getLatestEpisodeState(record.id);
    shouldRefreshLatest = !latestState || latestState.status === "error";
  }
  let guardConfirmed = false;

  if (snapshotRegressesEpisode(record, snapshot)) {
    session.episodeRegression = advanceWatchPending(
      session.episodeRegression,
      observedEpisode,
      now,
      snapshot.paused,
      snapshot.currentTime
    );
    delete session.positionRegression;
    sessions[tabId] = session;
    await saveSessions();

    if (!watchPendingConfirmed(session.episodeRegression)) {
      return {
        active: true,
        guard: "episode-regression",
        written: false
      };
    }

    delete session.episodeRegression;
    guardConfirmed = true;
  } else {
    delete session.episodeRegression;
  }

  if (
    !guardConfirmed &&
    !episodeChanged &&
    sameEpisode &&
    snapshot.currentTime + POSITION_REGRESSION_TOLERANCE_SEC < record.position
  ) {
    const identity =
      Core.normalizeText(snapshot.episodeLabel) ||
      Core.normalizeText(record.episodeLabel) ||
      snapshot.url;
    session.positionRegression = advanceWatchPending(
      session.positionRegression,
      identity,
      now,
      snapshot.paused,
      snapshot.currentTime
    );
    sessions[tabId] = session;
    await saveSessions();

    if (!watchPendingConfirmed(session.positionRegression)) {
      return {
        active: true,
        guard: "position-regression",
        written: false
      };
    }

    delete session.positionRegression;
    guardConfirmed = true;
  } else {
    delete session.positionRegression;
  }

  if (episodeChanged) {
    const currentTime = Math.max(0, Number(snapshot.currentTime) || 0);
    const sourceKey = videoSourceKey(snapshot.videoSource || "");
    const durationSame =
      previousContentDuration > 0 &&
      Math.abs(
        (Number(snapshot.duration) || 0) - previousContentDuration
      ) <=
        POSITION_REGRESSION_TOLERANCE_SEC;
    const positionNearPrevious =
      Math.abs(currentTime - previousObservedPosition) <=
      POSITION_REGRESSION_TOLERANCE_SEC;
    const looksLikePreviousVideo =
      Boolean(previousSourceKey) &&
      Boolean(sourceKey) &&
      sourceKey === previousSourceKey &&
      durationSame &&
      positionNearPrevious &&
      previousObservedPosition > POSITION_REGRESSION_TOLERANCE_SEC;
    if (looksLikePreviousVideo) {
      sessions[tabId] = session;
      await saveSessions();
      return {
        active: true,
        guard: "episode-transition",
        written: false
      };
    }

    session.watchedSeconds = 0;
    session.lastObservedAt = now;
    session.lastObservedPosition = currentTime;
    session.episodeKey = nextEpisodeKey;
    session.contentDuration =
      Number(session.contentDuration) ||
      Number(snapshot.duration) ||
      previousContentDuration;
    session.contentSourceKey = sourceKey;
    session.adObservationKey = "";
    session.adObservationSince = 0;
    delete session.episodeRegression;
    delete session.positionRegression;
  } else {
    session.episodeKey = nextEpisodeKey;
  }

  const appSettings = await getAppSettings();
  const effectiveSkip = effectiveShowSkipSettings(record, appSettings);
  const introPosition =
    episodeIdentityAdvanced(previousEpisodeKey, nextEpisodeKey)
    ? episodeIntroSkipTarget(snapshot, effectiveSkip.skipIntroSeconds)
    : 0;
  let introSkipped = false;
  if (introPosition > 0) {
    const confirmed = await waitForSkipConfirmation(tabId, "intro");
    if (confirmed) {
      const results = await executeScript({
        args: [
          introPosition,
          Math.max(0, Number(snapshot.duration) || 0),
          0,
          true
        ],
        target: { allFrames: true, tabId },
        world: "MAIN",
        func: seekPlaybackInMainWorld
      }).catch(() => []);
      const tolerance = Math.min(4, Math.max(1, introPosition * 0.01));
      const appliedResult = results
        .map((injection) => injection && injection.result)
        .find(
          (result) =>
            result &&
            !result.cancelled &&
            result.found &&
            result.seeked &&
            !result.shortIntroSkipped &&
            (Number(result.currentTime) || 0) + tolerance >= introPosition
        );
      introSkipped = Boolean(appliedResult);
      if (introSkipped) {
        session.lastObservedPosition = introPosition;
      }
    } else {
      session.introSkipDismissedKey = nextEpisodeKey;
    }
  }
  const observedPosition = introSkipped
    ? introPosition
    : snapshot.currentTime;
  const observedSnapshot = introSkipped
    ? { ...snapshot, currentTime: observedPosition }
    : snapshot;
  const endingWindowReached =
    !episodeChanged &&
    episodeReachedSkippedEnding(
      snapshot,
      effectiveSkip.skipEndingSeconds
    );
  if (!endingWindowReached) {
    delete session.endingSkipDismissedKey;
  }
  const endingSkipDismissed =
    endingWindowReached &&
    session.endingSkipDismissedKey === nextEpisodeKey;
  let skippedEnding = false;
  if (endingWindowReached && !endingSkipDismissed) {
    const confirmed = await waitForSkipConfirmation(tabId, "ending");
    if (confirmed) {
      const results = await executeScript({
        args: [effectiveSkip.skipEndingSeconds],
        target: { allFrames: true, tabId },
        world: "MAIN",
        func: skipPlaybackEndingInMainWorld
      }).catch(() => []);
      skippedEnding = results
        .map((injection) => injection && injection.result)
        .some((result) => result && result.skipped);
    } else {
      session.endingSkipDismissedKey = nextEpisodeKey;
    }
  }
  const completionEndingSkip =
    endingWindowReached &&
    session.endingSkipDismissedKey === nextEpisodeKey
      ? 0
      : effectiveSkip.skipEndingSeconds;
  const completedNow = Boolean(
    skippedEnding ||
    episodeReachedCompletion(
      observedSnapshot,
      session,
      completionEndingSkip
    )
  );
  let updated = sanitizeRecord({
    ...record,
    duration: snapshot.duration || record.duration,
    episodeCompleted: episodeChanged
      ? completedNow
      : Boolean(record.episodeCompleted) || completedNow,
    episodeLabel:
      record.episodeSource === "auto" && snapshot.episodeLabel
        ? snapshot.episodeLabel
        : record.episodeLabel,
    pageTitle: snapshot.pageTitle || record.pageTitle,
    position: observedPosition,
    progressUpdatedAt: now,
    seriesKey: session.seriesKey,
    site: snapshot.site || record.site,
    siteLabel: snapshot.siteLabel || record.siteLabel,
    updatedAt: now,
    url: snapshot.url || record.url
  });
  const maxWatchedIncreased =
    Number(updated.maxWatchedEpisodeNumber || 0) >
    Number(record.maxWatchedEpisodeNumber || 0);
  if (maxWatchedIncreased && updated.completed) {
    updated = sanitizeRecord({
      ...updated,
      cold: false,
      coldAt: 0,
      completed: false,
      completedAt: 0,
      favorite: false,
      favoriteAt: 0,
      status: "normal",
      statusUpdatedAt: now,
      updatedAt: now
    });
  }

  if (
    !settings.force &&
    !guardConfirmed &&
    !episodeChanged &&
    !shouldRefreshLatest &&
    now - Number(session.lastSyncAt || 0) < SYNC_INTERVAL_MS
  ) {
    sessions[tabId] = session;
    await saveSessions();
    return { active: true, written: false };
  }

  const episodeId = episodeIdFor(
    updated.id,
    Core.normalizeText(updated.episodeLabel) ||
      snapshot.url ||
      updated.url
  );
  const existingEpisode = await getEpisodeRecord(episodeId);
  const device = await getLocalDeviceProfile();
  const episodeRecord = episodeRecordFromSnapshot(
    updated,
    observedSnapshot,
    existingEpisode,
    device,
    completedNow
  );
  const result = await writeRecord(updated, episodeRecord);
  delete session.pendingRecord;
  session.lastSyncAt = now;
  sessions[tabId] = session;
  await saveSessions();
  if (maxWatchedIncreased) {
    await updateLatestUpdateBadge().catch(() => {});
  }
  if (shouldRefreshLatest) {
    await refreshLatestEpisodeFromVisitedTab(
      tabId,
      updated,
      snapshot.url
    ).catch(() => {});
  }

  return {
    active: true,
    deferredSync: !result.synced,
    written: true
  };
}

async function stopTracking(tabId) {
  const beforeStop = await loadSessions();
  const seriesKey = beforeStop[tabId]?.seriesKey || "";
  await updateTrackedTab(tabId, { force: true }).catch(() => {});
  const sessions = await loadSessions();
  const hadSession = Boolean(sessions[tabId]);
  delete sessions[tabId];
  await saveSessions();
  if (seriesKey) {
    await setTrackingSuppressed(tabId, seriesKey).catch(() => {});
  }
  setBadge(tabId, false);
  return { ok: true, stopped: hadSession };
}

async function updateShow(message) {
  const record = await getRecord(message.id);
  if (!record) {
    throw new Error(I18n.t("追踪记录不存在"));
  }

  const episodeSource = message.episodeSource === "manual" ? "manual" : "auto";
  const episodeLabel =
    episodeSource === "auto" && message.episodeLabel
      ? message.episodeLabel
      : message.episodeLabel || record.episodeLabel;
  const now = Date.now();
  const updated = sanitizeRecord({
    ...record,
    episodeLabel,
    episodeSource,
    metadataUpdatedAt: now,
    name: message.name || record.name,
    updatedAt: now
  });
  const result = await writeRecord(updated);
  return { deferredSync: !result.synced, ok: true, record: result.record };
}

async function setShowSkipSettings(message) {
  const record = await getRecord(message.id);
  if (!record) {
    throw new Error(I18n.t("追踪记录不存在"));
  }
  const skipIntroSeconds = validateSkipOverride(
    message.skipIntroSeconds
  );
  const skipEndingSeconds = validateSkipOverride(
    message.skipEndingSeconds
  );
  const now = Math.max(
    Date.now(),
    Number(record.updatedAt || 0) + 1,
    Number(record.skipUpdatedAt || 0) + 1
  );
  const updated = sanitizeRecord({
    ...record,
    skipEndingSeconds,
    skipIntroSeconds,
    skipUpdatedAt: now,
    updatedAt: now
  });
  const result = await writeRecord(updated);
  return {
    deferredSync: !result.synced,
    ok: true,
    record: result.record
  };
}

async function setShowStatus(message) {
  const storedRecord = await getRecord(message.id);
  if (!storedRecord) {
    throw new Error(I18n.t("追踪记录不存在"));
  }

  const record = sanitizeRecord(storedRecord);
  const hasField = (field) =>
    Object.prototype.hasOwnProperty.call(message, field);
  const hasExplicitStatus = hasField("status");
  if (
    !hasExplicitStatus &&
    !hasField("favorite") &&
    !hasField("cold") &&
    !hasField("completed")
  ) {
    throw new Error(I18n.t("无效的剧集记录"));
  }

  let nextStatus = record.status;
  if (hasExplicitStatus) {
    if (!isValidShowStatus(message.status)) {
      throw new Error(I18n.t("无效的剧集记录"));
    }
    nextStatus = message.status;
  } else {
    let favorite = Boolean(record.favorite);
    let cold = Boolean(record.cold);
    let completed = Boolean(record.completed);
    if (hasField("favorite")) {
      favorite = Boolean(message.favorite);
      if (favorite) {
        cold = false;
        completed = false;
      }
    }
    if (hasField("cold")) {
      cold = Boolean(message.cold);
      if (cold) {
        completed = false;
        favorite = false;
      }
    }
    if (hasField("completed")) {
      completed = Boolean(message.completed);
      if (completed) {
        cold = false;
        favorite = false;
      }
    }
    if (completed) {
      cold = false;
      favorite = false;
    } else if (cold) {
      favorite = false;
    }
    nextStatus = completed
      ? "completed"
      : cold
        ? "cold"
        : favorite
          ? "favorite"
          : "normal";
  }

  if (nextStatus === record.status) {
    return {
      deferredSync: false,
      ok: true,
      record
    };
  }

  const now = Math.max(
    Date.now(),
    (Number(record.updatedAt) || 0) + 1,
    (Number(record.statusUpdatedAt) || 0) + 1,
    (Number(record.favoriteAt) || 0) + 1,
    (Number(record.coldAt) || 0) + 1,
    (Number(record.completedAt) || 0) + 1
  );
  const updated = sanitizeRecord({
    ...record,
    coldAt: nextStatus === "cold" ? now : 0,
    completedAt: nextStatus === "completed" ? now : 0,
    favoriteAt: nextStatus === "favorite" ? now : 0,
    status: nextStatus,
    statusUpdatedAt: now,
    updatedAt: now
  });
  const result = await writeRecord(updated);
  return {
    deferredSync: !result.synced,
    ok: true,
    record: result.record
  };
}

async function deleteShow(message) {
  const showId = limitText(message.id, 80);
  if (!showId) {
    return { ok: false };
  }

  const [syncAll, localAll] = await Promise.all([
    storageGet(chrome.storage.sync, null).catch(() => ({})),
    storageGet(chrome.storage.local, null).catch(() => ({}))
  ]);
  const syncKeys = Object.keys(syncAll).filter(
    (key) =>
      key === syncKeyFor(showId) ||
      key === latestSyncKeyFor(showId) ||
      key.startsWith(`${EPISODE_SYNC_PREFIX}${showId}.`)
  );
  const localKeys = Object.keys(localAll).filter(
    (key) =>
      key === localKeyFor(showId) ||
      key === latestLocalKeyFor(showId) ||
      key.startsWith(`${EPISODE_LOCAL_PREFIX}${showId}.`)
  );
  if (syncKeys.length) {
    await storageRemove(chrome.storage.sync, syncKeys).catch(() => {});
  }
  if (localKeys.length) {
    await storageRemove(chrome.storage.local, localKeys).catch(() => {});
  }

  const sessions = await loadSessions();
  for (const [tabId, session] of Object.entries(sessions)) {
    if (session.showId === showId) {
      delete sessions[tabId];
      setBadge(Number(tabId), false);
    }
  }
  await saveSessions();
  await updateLatestUpdateBadge().catch(() => {});
  return { ok: true };
}

async function deleteEpisode(message) {
  const storageKey = String(message.storageKey || "");
  const episodeId = limitText(
    message.episodeId ||
      (storageKey.startsWith(EPISODE_SYNC_PREFIX)
        ? storageKey.slice(EPISODE_SYNC_PREFIX.length)
        : storageKey.startsWith(EPISODE_LOCAL_PREFIX)
          ? storageKey.slice(EPISODE_LOCAL_PREFIX.length)
          : ""),
    180
  );
  if (!episodeId) {
    return { ok: false, error: I18n.t("无效的剧集记录") };
  }

  const [episodes, sessions] = await Promise.all([
    getAllEpisodes(),
    loadSessions()
  ]);
  const target =
    episodes.find((episode) => episode.id === episodeId) ||
    episodes.find(
      (episode) =>
        storageKey && episode.storageKey === storageKey
    ) ||
    null;
  const showId = limitText(target?.showId || message.showId, 80);
  const episodeLabel = Core.normalizeText(
    target?.episodeLabel || message.episodeLabel
  );

  for (const [tabId, session] of Object.entries(sessions)) {
    if (session.showId === showId) {
      delete sessions[tabId];
      setBadge(Number(tabId), false);
    }
  }
  await saveSessions();

  await storageRemove(chrome.storage.sync, syncKeyForEpisode(episodeId)).catch(
    () => {}
  );
  await storageRemove(
    chrome.storage.local,
    localKeyForEpisode(episodeId)
  ).catch(() => {});

  const show = showId ? await getRecord(showId) : null;
  const currentLabel = Core.normalizeText(show && show.episodeLabel);
  if (
    show &&
    episodeLabel &&
    currentLabel &&
    currentLabel.toLocaleLowerCase() === episodeLabel.toLocaleLowerCase()
  ) {
    const remaining = (await getAllEpisodes())
      .filter((episode) => episode.showId === showId)
      .sort((left, right) => Number(right.updatedAt) - Number(left.updatedAt));
    if (remaining.length) {
      const next = remaining[0];
      const now = Date.now();
      const progressUpdatedAt =
        Number(next.updatedAt) ||
        Number(show.progressUpdatedAt) ||
        0;
      await writeRecord(
        sanitizeRecord({
          ...show,
          duration: next.duration,
          episodeCompleted: next.completed,
          episodeLabel: next.episodeLabel,
          metadataUpdatedAt: now,
          pageTitle: next.pageTitle,
          position: next.position,
          progressUpdatedAt,
          updatedAt: now,
          url: next.url
        })
      );
    } else {
      await deleteShow({ id: showId });
      return { ok: true, showDeleted: true };
    }
  }

  return { ok: true, showDeleted: false };
}

async function getAppState(message) {
  const syncState = await synchronizeStorage();
  const tabId = Number(message.tabId);
  if (tabId) {
    await maybeResumeTrackedTab(tabId).catch(() => {});
  }
  const [rawRecords, storedEpisodes, latestStates, sessionsResult] =
    await Promise.all([
    getAllRecords(),
    getAllEpisodes(),
    getAllLatestEpisodeStates(),
    loadSessions()
  ]);
  const records = presentRecordsWithLatest(
    await reconcileMaxWatchedEpisodes(rawRecords, storedEpisodes),
    latestStates
  );
  const localState = await storageGet(chrome.storage.local, SYNC_ISSUE_KEY).catch(
    () => ({})
  );

  return {
    ok: true,
    device: syncState.device,
    devices: syncState.devices,
    records,
    session: tabId ? sessionsResult[tabId] || null : null,
    syncIssue: localState[SYNC_ISSUE_KEY] || null,
    syncState
  };
}

function createTrackingAlarm() {
  if (chrome.alarms && chrome.alarms.create) {
    chrome.alarms.create(TRACKING_ALARM, {
      periodInMinutes: ALARM_PERIOD_MINUTES
    });
  }
}

function createLatestEpisodeAlarm() {
  if (chrome.alarms && chrome.alarms.create) {
    chrome.alarms.create(LATEST_EPISODE_ALARM, {
      periodInMinutes: LATEST_EPISODE_ALARM_PERIOD_MINUTES
    });
  }
}

async function heartbeat() {
  await synchronizeStorage().catch(() => {});
  await updateLatestUpdateBadge().catch(() => {});
  const sessions = await loadSessions();
  const trackedTabs = Object.keys(sessions).map(Number).filter(Boolean);
  if (!trackedTabs.length) {
    return;
  }

  const tabs = await queryTabs({}).catch(() => []);
  const tabsById = new Map(tabs.map((tab) => [tab.id, tab]));
  for (const tabId of trackedTabs) {
    const tab = tabsById.get(tabId);
    if (!tab || (!tab.active && !tab.audible)) {
      continue;
    }
    await updateTrackedTab(tabId, { force: false }).catch(() => {});
  }
}

async function handleMessage(message) {
  switch (message.type) {
    case "VT_GET_APP_STATE":
      return getAppState(message);
    case "VT_GET_LIBRARY_STATE":
      return getLibraryState();
    case "VT_GET_SETTINGS":
      return { ok: true, settings: await getAppSettings() };
    case "VT_SET_SETTINGS":
      return setAppSettings(message);
    case "VT_CHECK_LATEST_EPISODES":
      return checkLatestEpisodes({ force: true });
    case "VT_EXPORT_BACKUP":
      return exportBackup();
    case "VT_IMPORT_BACKUP":
      return importBackup(message);
    case "VT_SYNC_NOW":
      return synchronizeStorage({ forceDeviceHeartbeat: true });
    case "VT_GET_DEVICE_LIST": {
      const state = await synchronizeStorage();
      return {
        device: state.device,
        devices: state.devices,
        ok: true
      };
    }
    case "VT_RENAME_DEVICE":
      return renameDevice(message);
    case "VT_TOUCH_DEVICE":
      return touchDeviceHeartbeat({ force: true });
    case "VT_GET_SNAPSHOT":
      return getTabSnapshot(Number(message.tabId), { fresh: true });
    case "VT_RESUME_SHOW":
      return resumeShow(message);
    case "VT_START_TRACKING":
      return startTracking(message);
    case "VT_STOP_TRACKING":
      return stopTracking(Number(message.tabId));
    case "VT_SYNC_TAB":
      return updateTrackedTab(Number(message.tabId), { force: true });
    case "VT_UPDATE_SHOW":
      return updateShow(message);
    case "VT_SET_SHOW_STATUS":
      return setShowStatus(message);
    case "VT_SET_SHOW_SKIP":
      return setShowSkipSettings(message);
    case "VT_SET_SHOW_PINNED":
      return setShowStatus({
        favorite: Boolean(message.pinned),
        id: message.id
      });
    case "VT_DELETE_SHOW":
      return deleteShow(message);
    case "VT_DELETE_EPISODE":
      return deleteEpisode(message);
    default:
      return null;
  }
}

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (!message || !message.type) {
    return false;
  }
  if (message.type === "VT_USER_EPISODE_SWITCH") {
    const senderTabId = Number(_sender && _sender.tab && _sender.tab.id);
    if (senderTabId) {
      cancelTabResumeState(senderTabId).catch(() => {});
    }
    sendResponse({ ok: true });
    return false;
  }

  handleMessage(message)
    .then((response) => sendResponse(response))
    .catch((error) => {
      sendResponse({
        error: error instanceof Error ? error.message : String(error),
        ok: false
      });
    });
  return true;
});

chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
  const relevant =
    changeInfo.url ||
    changeInfo.title ||
    changeInfo.status === "complete" ||
    typeof changeInfo.audible === "boolean";
  if (!relevant) {
    return;
  }

  snapshotCache.delete(tabId);
  const numericTabId = Number(tabId);
  const guard = resumeGuards.get(numericTabId);
  if (guard && Date.now() > Number(guard.expiresAt || 0)) {
    resumeGuards.delete(numericTabId);
  } else if (
    guard &&
    (changeInfo.url || changeInfo.title) &&
    resumeGuardContextChanged(null, changeInfo, guard)
  ) {
    cancelTabResumeState(numericTabId).catch(() => {});
  }
  loadSessions()
    .then((sessions) => {
      if (sessions[tabId]) {
        return updateTrackedTab(tabId, { force: true });
      }
      return maybeResumeTrackedTab(tabId);
    })
    .catch(() => {});
});

chrome.tabs.onActivated.addListener(({ tabId }) => {
  snapshotCache.delete(tabId);
  loadSessions()
    .then((sessions) => {
      if (sessions[tabId]) {
        return updateTrackedTab(tabId, { force: true });
      }
      return maybeResumeTrackedTab(tabId);
    })
    .catch(() => {});
});

chrome.tabs.onRemoved.addListener(async (tabId) => {
  snapshotCache.delete(tabId);
  cancelResumeAttempts(tabId);
  resumeGuards.delete(Number(tabId));
  await clearTrackingSuppression(tabId).catch(() => {});
  const sessions = await loadSessions();
  if (!sessions[tabId]) {
    return;
  }
  delete sessions[tabId];
  await saveSessions();
});

chrome.windows.onFocusChanged.addListener(() => {
  heartbeat().catch(() => {});
});

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === TRACKING_ALARM) {
    heartbeat().catch(() => {});
  } else if (alarm.name === LATEST_EPISODE_ALARM) {
    checkLatestEpisodes().catch(() => {});
  }
});

chrome.runtime.onInstalled.addListener(async () => {
  await storageSet(chrome.storage.local, {
    [LOCAL_SCHEMA_KEY]: SCHEMA_VERSION
  }).catch(() => {});
  createTrackingAlarm();
  createLatestEpisodeAlarm();
  await resumeActiveTrackedTabs();
  await heartbeat();
  await checkLatestEpisodes().catch(() => {});
});

chrome.runtime.onStartup.addListener(() => {
  createTrackingAlarm();
  createLatestEpisodeAlarm();
  resumeActiveTrackedTabs()
    .then(() => heartbeat())
    .then(() => checkLatestEpisodes())
    .catch(() => {});
});
