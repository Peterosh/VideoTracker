"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const Core = require("../core.js");
const EpisodeDiscovery = require("../episode-discovery.js");

function createVideo(source, duration) {
  const listeners = new Map();
  return {
    currentSrc: source,
    src: source,
    currentTime: 0,
    duration: duration || 2700,
    ended: false,
    paused: false,
    readyState: 4,
    shadowRoot: null,
    addEventListener(name, listener) {
      if (!listeners.has(name)) {
        listeners.set(name, []);
      }
      listeners.get(name).push(listener);
    },
    dispatchEvent(event) {
      for (const listener of listeners.get(event.type) || []) {
        listener(event);
      }
      return true;
    },
    getBoundingClientRect() {
      return { height: 540, left: 0, top: 0, width: 960 };
    },
    play() {
      this.paused = false;
      return Promise.resolve();
    }
  };
}

function createAnchor(href) {
  return {
    textContent: "第 102 集",
    getAttribute(name) {
      return name === "href" ? href : null;
    },
    closest(selector) {
      if (selector === "a[href]") {
        return this;
      }
      if (selector === "a,button,[role='button'],li") {
        return this;
      }
      return null;
    }
  };
}

function createGuardEnvironment() {
  const documentListeners = new Map();
  const intervals = new Map();
  const timeouts = [];
  let nextTimerId = 1;
  const document = {
    title: "测试剧 第101集 - Site",
    videos: [],
    activeElements: [],
    body: { nodeName: "BODY" },
    documentElement: { nodeName: "HTML" },
    getElementById() {
      return null;
    },
    querySelector() {
      return null;
    },
    querySelectorAll(selector) {
      if (selector === "video, fake-iframe-video, fake-video") {
        return this.videos;
      }
      if (selector === "*") {
        return [];
      }
      return this.activeElements;
    },
    addEventListener(name, listener) {
      if (!documentListeners.has(name)) {
        documentListeners.set(name, []);
      }
      documentListeners.get(name).push(listener);
    },
    dispatchPointerDown(target) {
      for (const listener of documentListeners.get("pointerdown") || []) {
        listener({ target, type: "pointerdown" });
      }
    }
  };
  const location = { href: "https://example.com/play/101.html" };
  const listener = { addListener() {} };
  const storageArea = {
    get(_keys, callback) {
      callback({});
    },
    remove(_keys, callback) {
      callback();
    },
    set(_values, callback) {
      callback();
    }
  };
  const chrome = {
    action: {
      setBadgeBackgroundColor() {},
      setBadgeText() {}
    },
    alarms: {
      create() {},
      onAlarm: listener
    },
    runtime: {
      lastError: undefined,
      onInstalled: listener,
      onMessage: listener,
      onStartup: listener
    },
    scripting: {
      executeScript(_details, callback) {
        callback([]);
      }
    },
    storage: {
      local: storageArea,
      sync: storageArea
    },
    tabs: {
      create(_properties, callback) {
        callback({});
      },
      get(_tabId, callback) {
        callback({});
      },
      onActivated: listener,
      onRemoved: listener,
      onUpdated: listener,
      query(_query, callback) {
        callback([]);
      },
      update(_tabId, _properties, callback) {
        callback({});
      }
    },
    windows: {
      onFocusChanged: listener,
      update(_windowId, _properties, callback) {
        callback({});
      }
    }
  };
  class FakeMutationObserver {
    constructor(callback) {
      this.callback = callback;
      this.disconnected = false;
    }

    observe() {}

    disconnect() {
      this.disconnected = true;
    }
  }
  class FakeEvent {
    constructor(type, init) {
      this.type = type;
      Object.assign(this, init || {});
    }
  }
  const sandbox = {
    AbortController,
    URL,
    URLSearchParams,
    chrome,
    clearInterval(id) {
      const interval = intervals.get(id);
      if (interval) {
        interval.cleared = true;
      }
    },
    clearTimeout() {},
    console,
    document,
    Event: FakeEvent,
    getComputedStyle() {
      return { display: "block", visibility: "visible" };
    },
    importScripts() {},
    location,
    MutationObserver: FakeMutationObserver,
    navigator: {},
    queueMicrotask,
    self: {
      VideoTrackerCore: Core,
      VideoTrackerEpisodeDiscovery: EpisodeDiscovery,
      VideoTrackerI18n: { t: (value) => value }
    },
    setInterval(callback, milliseconds) {
      const id = nextTimerId;
      nextTimerId += 1;
      intervals.set(id, { callback, cleared: false, milliseconds });
      return id;
    },
    setTimeout(callback) {
      timeouts.push(callback);
      return nextTimerId++;
    }
  };
  sandbox.window = sandbox;
  const context = vm.createContext(sandbox);
  const source = fs.readFileSync(
    path.join(__dirname, "..", "background.js"),
    "utf8"
  );
  vm.runInContext(source, context, { filename: "background.js" });
  const api = vm.runInContext(
    "({ cancelPlaybackGuardInMainWorld, inspectFrameInMainWorld, seekPlaybackInMainWorld })",
    context
  );
  return {
    api,
    document,
    location,
    runIntervals() {
      for (const interval of intervals.values()) {
        if (!interval.cleared) {
          interval.callback();
        }
      }
      while (timeouts.length) {
        timeouts.shift()();
      }
    },
    read(expression) {
      return vm.runInContext(expression, context);
    }
  };
}

test("resume guard restores a same-episode replacement video", () => {
  const environment = createGuardEnvironment();
  const firstVideo = createVideo(
    "https://cdn.example.com/content/ep101.mp4"
  );
  environment.document.videos = [firstVideo];

  const result = environment.api.seekPlaybackInMainWorld(1000, 2700);
  assert.equal(result.seeked, true);
  assert.equal(firstVideo.currentTime, 1000);

  const replacement = createVideo(
    "https://cdn.example.com/content/ep101.mp4"
  );
  environment.document.videos = [replacement];
  environment.runIntervals();

  assert.ok(replacement.currentTime >= 999);
  assert.equal(
    environment.read("window.__videoTrackerPageResumeGuard.active"),
    true
  );
});

test("resume guard stops applying old progress after a video source switch", () => {
  const environment = createGuardEnvironment();
  const video = createVideo(
    "https://cdn.example.com/content/ep101.mp4"
  );
  environment.document.videos = [video];
  environment.api.seekPlaybackInMainWorld(1000, 2700);
  assert.equal(video.currentTime, 1000);

  video.currentSrc = "https://cdn.example.com/content/ep102.mp4";
  video.src = video.currentSrc;
  video.currentTime = 0;
  environment.runIntervals();

  assert.equal(video.currentTime, 0);
  assert.equal(
    environment.read("window.__videoTrackerPageResumeGuard.active"),
    false
  );
});

test("resume guard stops when the episode URL changes", () => {
  const environment = createGuardEnvironment();
  const video = createVideo(
    "https://cdn.example.com/content/ep101.mp4"
  );
  environment.document.videos = [video];
  environment.api.seekPlaybackInMainWorld(1000, 2700);

  environment.location.href = "https://example.com/play/102.html";
  environment.document.title = "测试剧 第102集 - Site";
  video.currentTime = 0;
  environment.runIntervals();

  assert.equal(video.currentTime, 0);
  assert.equal(
    environment.read("window.__videoTrackerPageResumeGuard.cancelled"),
    true
  );
});

test("resume guard stops when an episode link is clicked", () => {
  const environment = createGuardEnvironment();
  const video = createVideo(
    "https://cdn.example.com/content/ep101.mp4"
  );
  environment.document.videos = [video];
  environment.api.seekPlaybackInMainWorld(1000, 2700);

  environment.document.dispatchPointerDown(
    createAnchor("https://example.com/play/102.html")
  );
  video.currentTime = 0;
  environment.runIntervals();

  assert.equal(video.currentTime, 0);
  assert.equal(
    environment.read("window.__videoTrackerPageResumeGuard.cancelled"),
    true
  );
});

test("cancelling a resume guard stops automatic restore", () => {
  const environment = createGuardEnvironment();
  const video = createVideo(
    "https://cdn.example.com/content/ep101.mp4"
  );
  environment.document.videos = [video];
  environment.api.seekPlaybackInMainWorld(1000, 2700);

  environment.api.cancelPlaybackGuardInMainWorld();
  video.currentTime = 0;
  video.dispatchEvent({ type: "timeupdate" });
  environment.runIntervals();

  assert.equal(video.currentTime, 0);
  assert.equal(
    environment.read("window.__videoTrackerPageResumeGuard"),
    null
  );
});

test("stops restoring after repeated player resets", () => {
  const environment = createGuardEnvironment();
  const video = createVideo(
    "https://cdn.example.com/content/ep101.mp4"
  );
  environment.document.videos = [video];
  environment.api.seekPlaybackInMainWorld(1000, 2700);

  for (let attempt = 0; attempt < 4; attempt += 1) {
    video.currentTime = 0;
    environment.runIntervals();
  }

  assert.equal(video.currentTime, 0);
  assert.equal(
    environment.read("window.__videoTrackerPageResumeGuard.active"),
    false
  );
  assert.equal(
    environment.read("window.__videoTrackerPageResumeGuard.resetLoop"),
    true
  );
  const stoppedAt = video.currentTime;
  environment.runIntervals();
  assert.equal(video.currentTime, stoppedAt);
});

test("does not repeatedly force playback after the initial resume", () => {
  const environment = createGuardEnvironment();
  const video = createVideo(
    "https://cdn.example.com/content/ep101.mp4"
  );
  let playCalls = 0;
  video.paused = true;
  video.play = () => {
    playCalls += 1;
    return Promise.resolve();
  };
  environment.document.videos = [video];

  environment.api.seekPlaybackInMainWorld(1000, 2700);
  for (let index = 0; index < 4; index += 1) {
    environment.api.seekPlaybackInMainWorld(1000, 2700);
  }
  video.currentTime = 0;
  environment.runIntervals();

  assert.equal(playCalls, 1);
  assert.equal(video.currentTime, 1000);
});

test("skips the ending once the playback reaches the configured ending window", () => {
  const environment = createGuardEnvironment();
  const video = createVideo(
    "https://cdn.example.com/content/ep101.mp4",
    2700
  );
  environment.document.videos = [video];
  environment.api.seekPlaybackInMainWorld(90, 2700, 120, true);
  assert.equal(video.currentTime, 90);

  video.currentTime = 2585;
  environment.runIntervals();

  assert.ok(video.currentTime >= 2699.8);
  assert.equal(
    environment.read("window.__videoTrackerPageResumeGuard.endingSkipped"),
    true
  );
});

test("does not skip the opening of a clip shorter than the intro setting", () => {
  const environment = createGuardEnvironment();
  const video = createVideo(
    "https://cdn.example.com/content/clip.mp4",
    6
  );
  environment.document.videos = [video];
  const result = environment.api.seekPlaybackInMainWorld(
    90,
    0,
    120,
    true
  );

  assert.equal(result.shortIntroSkipped, true);
  assert.equal(video.currentTime, 0);
});

test("seeks Tencent fake video elements through the media API", () => {
  const environment = createGuardEnvironment();
  const video = createVideo("", 1243.12);
  environment.document.videos = [video];
  const result = environment.api.seekPlaybackInMainWorld(
    120,
    1243.12,
    0,
    true
  );

  assert.equal(result.found, true);
  assert.equal(result.seeked, true);
  assert.equal(video.currentTime, 120);
});

test("prefers the main Tencent fake player over an autoplay preview", () => {
  const environment = createGuardEnvironment();
  const mainContainer = {
    className: "txp_videos_container",
    getAttribute: () => null,
    id: "",
    parentElement: {
      className: "main-player-container",
      getAttribute: () => null,
      id: "main-player",
      parentElement: environment.document.body,
      querySelectorAll: () => []
    },
    querySelectorAll: () => []
  };
  const previewContainer = {
    className: "preview-player",
    getAttribute: () => null,
    id: "",
    parentElement: environment.document.body,
    querySelectorAll: () => []
  };
  const mainVideo = createVideo("", 1243.12);
  mainVideo.parentElement = mainContainer;
  mainVideo.paused = true;
  mainVideo.getBoundingClientRect = () => ({
    height: 485,
    left: 0,
    top: 0,
    width: 863
  });
  const previewVideo = createVideo("", 30.12);
  previewVideo.parentElement = previewContainer;
  previewVideo.currentTime = 5;
  previewVideo.getBoundingClientRect = () => ({
    height: 216,
    left: 913,
    top: 624,
    width: 384
  });
  environment.document.videos = [previewVideo, mainVideo];

  const result = environment.api.inspectFrameInMainWorld();

  assert.equal(result.hasVideo, true);
  assert.equal(result.duration, 1243.12);
  assert.equal(result.currentTime, 0);
  assert.equal(result.paused, true);
});

test("reads Bilibili episode and season metadata from the player page", () => {
  const environment = createGuardEnvironment();
  environment.location.href =
    "https://www.bilibili.com/bangumi/play/ss34430";
  environment.location.hostname = "www.bilibili.com";
  environment.document.title =
    "咒术回战-番剧-全集-高清正版在线观看-bilibili-哔哩哔哩";
  environment.document.activeElements = [
    {
      getClientRects: () => [{}],
      textContent: "第1话 两面宿傩"
    }
  ];
  environment.document.getElementById = (id) =>
    id === "__NEXT_DATA__"
      ? {
          textContent: JSON.stringify({
            props: {
              pageProps: {
                dehydratedState: {
                  queries: [
                    {
                      state: {
                        data: {
                          episodes: [{ id: 1 }, { id: 2 }],
                          season_id: 34430,
                          season_title: "咒术回战",
                          seasons: [
                            {
                              season_id: 34430,
                              season_title: "第一季"
                            },
                            {
                              season_id: 45574,
                              season_title: "第二季"
                            }
                          ],
                          title: "咒术回战"
                        }
                      }
                    }
                  ]
                }
              }
            }
          })
        }
      : null;
  const video = createVideo("", 1434.88);
  environment.document.videos = [video];

  const result = environment.api.inspectFrameInMainWorld();

  assert.equal(result.hasVideo, true);
  assert.equal(result.activeEpisodeText, "第1话 两面宿傩");
  assert.equal(result.seasonId, "ss34430");
  assert.equal(result.seasonLabel, "第一季");
  assert.equal(result.seasonSeriesTitle, "咒术回战");
  assert.equal(result.seasonCount, 2);
  assert.equal(result.seasonEpisodeCount, 2);
});
