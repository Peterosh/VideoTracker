"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { chromium } = require("playwright");

const root = path.resolve(__dirname, "..");
const artifactsDirectory = path.join(root, "artifacts");

function fixture() {
  const now = Date.now();
  const baseShow = {
    cold: false,
    coldAt: 0,
    completed: false,
    completedAt: 0,
    episodeCompleted: false,
    favorite: false,
    favoriteAt: 0,
    progressUpdatedAt: now - 4 * 60 * 1000,
    status: "normal",
    statusUpdatedAt: 0,
    version: 7
  };
  const shows = [
    {
      ...baseShow,
      duration: 1431,
      episodeLabel: "第 101 集",
      hasNewEpisode: false,
      id: "show_omofun",
      latestCheckedAt: now - 2 * 60 * 1000,
      latestCheckError: "未找到分集信息",
      latestEpisodeLabel: "第 103 集",
      latestEpisodeNumber: 103,
      latestEpisodeStatus: "error",
      maxWatchedEpisodeLabel: "第 101 集",
      maxWatchedEpisodeNumber: 101,
      name: "沧元图",
      pageTitle: "沧元图 101集-Omofun动漫",
      position: 780,
      progress: 54.5,
      seriesKey: "omofun:anime:01b4",
      site: "omofun",
      siteLabel: "Omofun",
      progressUpdatedAt: now - 2 * 60 * 60 * 1000,
      updatedAt: now - 60 * 1000,
      url: "https://cn.211dm.com/anime/01b4/play/1/101.html"
    },
    {
      ...baseShow,
      duration: 2700,
      episodeLabel: "第 12 集",
      hasNewEpisode: false,
      id: "show_tencent",
      latestCheckedAt: now - 60 * 60 * 1000,
      latestCheckError: "",
      latestEpisodeLabel: "第 12 集",
      latestEpisodeNumber: 12,
      latestEpisodeStatus: "ok",
      maxWatchedEpisodeLabel: "第 12 集",
      maxWatchedEpisodeNumber: 12,
      name: "庆余年",
      pageTitle: "庆余年 第12集 - 腾讯视频",
      position: 2430,
      progress: 90,
      seriesKey: "tencent:cover:active",
      site: "tencent",
      siteLabel: "腾讯视频",
      progressUpdatedAt: now - 10 * 60 * 1000,
      updatedAt: now - 30 * 60 * 1000,
      url: "https://v.qq.com/x/cover/active/ep12.html"
    }
  ];
  const episodes = [
    {
      completed: false,
      deviceBrowser: "Microsoft Edge",
      deviceId: "device-current",
      deviceIp: "10.95.8.33",
      deviceName: "书房电脑",
      devicePlatform: "Windows",
      devicePublicIp: "36.110.12.34",
      duration: 1431,
      episodeLabel: "第 101 集",
      firstSeenAt: now - 20 * 60 * 1000,
      id: "show_omofun.ep101",
      pageTitle: "沧元图 101集-Omofun动漫",
      position: 780,
      progress: 54.5,
      showId: "show_omofun",
      storageKey: "vt.episode.show_omofun.ep101",
      updatedAt: now - 4 * 60 * 1000,
      url: "https://cn.211dm.com/anime/01b4/play/1/101.html"
    },
    {
      completed: true,
      deviceBrowser: "Google Chrome",
      deviceId: "device-office",
      deviceIp: "192.168.1.20",
      deviceName: "办公室电脑",
      devicePlatform: "Windows",
      devicePublicIp: "58.246.10.20",
      duration: 1430,
      episodeLabel: "第 100 集",
      firstSeenAt: now - 2 * 24 * 60 * 60 * 1000,
      id: "show_omofun.ep100",
      pageTitle: "沧元图 100集-Omofun动漫",
      position: 1420,
      progress: 99.3,
      showId: "show_omofun",
      storageKey: "vt.episode.show_omofun.ep100",
      updatedAt: now - 24 * 60 * 60 * 1000,
      url: "https://cn.211dm.com/anime/01b4/play/1/100.html"
    },
    {
      completed: false,
      deviceBrowser: "Microsoft Edge",
      deviceId: "device-current",
      deviceIp: "10.95.8.33",
      deviceName: "书房电脑",
      devicePlatform: "Windows",
      devicePublicIp: "36.110.12.34",
      duration: 2700,
      episodeLabel: "第 12 集",
      firstSeenAt: now - 3 * 24 * 60 * 60 * 1000,
      id: "show_tencent.ep12",
      pageTitle: "庆余年 第12集 - 腾讯视频",
      position: 2430,
      progress: 90,
      showId: "show_tencent",
      storageKey: "vt.episode.show_tencent.ep12",
      updatedAt: now - 26 * 60 * 60 * 1000,
      url: "https://v.qq.com/x/cover/active/ep12.html"
    }
  ];
  return {
    device: {
      browser: "Microsoft Edge",
      customName: true,
      id: "device-current",
      localIp: "10.95.8.33",
      name: "书房电脑",
      platform: "Windows",
      publicIp: "36.110.12.34",
      updatedAt: now
    },
    devices: [
      {
        browser: "Microsoft Edge",
        current: true,
        id: "device-current",
        lastSeenAt: now - 10 * 1000,
        localIp: "10.95.8.33",
        name: "书房电脑",
        platform: "Windows",
        publicIp: "36.110.12.34"
      }
    ],
    episodes,
    settings: {
      defaultSkipEndingSeconds: 110,
      defaultSkipIntroSeconds: 75,
      updatedAt: now,
      version: 7
    },
    shows,
    syncIssue: null,
    syncState: {
      cloudEpisodes: 3,
      cloudShows: 2,
      lastSyncAt: now - 10 * 1000,
      pending: 0,
      status: "synced"
    }
  };
}

async function main() {
  fs.mkdirSync(artifactsDirectory, { recursive: true });
  let browser;
  try {
    browser = await chromium.launch({
      executablePath:
        "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
      headless: true
    });
    const context = await browser.newContext({
      deviceScaleFactor: 1,
      viewport: { height: 900, width: 1280 }
    });
    const page = await context.newPage();
    await page.addInitScript((libraryState) => {
      const currentState = JSON.parse(JSON.stringify(libraryState));
      window.__resumeMessages = [];
      window.__statusMessages = [];
      const localStore = {
        "vt.deviceProfile.v1": libraryState.device
      };
      function sendMessage(message, callback) {
        queueMicrotask(() => {
          if (message.type === "VT_GET_LIBRARY_STATE") {
            callback({ ok: true, ...currentState });
            return;
          }
          if (message.type === "VT_SET_SETTINGS") {
            currentState.settings = {
              defaultSkipEndingSeconds:
                message.defaultSkipEndingSeconds,
              defaultSkipIntroSeconds: message.defaultSkipIntroSeconds,
              updatedAt: Date.now(),
              version: 7
            };
            callback({
              deferredSync: false,
              ok: true,
              settings: currentState.settings
            });
            return;
          }
          if (message.type === "VT_SET_SHOW_SKIP") {
            const at = Date.now();
            let updatedRecord = null;
            currentState.shows = currentState.shows.map((show) => {
              if (show.id !== message.id) {
                return show;
              }
              updatedRecord = {
                ...show,
                skipEndingSeconds: message.skipEndingSeconds,
                skipIntroSeconds: message.skipIntroSeconds,
                skipUpdatedAt: at,
                updatedAt: at
              };
              return updatedRecord;
            });
            callback({
              deferredSync: false,
              ok: true,
              record: updatedRecord
            });
            return;
          }
          if (message.type === "VT_RESUME_SHOW") {
            window.__resumeMessages.push(message);
            callback({
              allComplete: false,
              currentTime: 777,
              episodeLabel: "第 101 集",
              ok: true,
              requestedPosition: 777,
              resumed: true,
              tabId: 1
            });
            return;
          }
          if (message.type === "VT_SET_SHOW_STATUS") {
            window.__statusMessages.push(message);
            setTimeout(() => {
              const at = Date.now();
              let updatedRecord = null;
              currentState.shows = currentState.shows.map((show) => {
                if (show.id !== message.id) {
                  return show;
                }
                const nextStatus =
                  message.status || show.status || "normal";
                updatedRecord = {
                  ...show,
                  cold: nextStatus === "cold",
                  coldAt: nextStatus === "cold" ? at : 0,
                  completed: nextStatus === "completed",
                  completedAt: nextStatus === "completed" ? at : 0,
                  favorite: nextStatus === "favorite",
                  favoriteAt: nextStatus === "favorite" ? at : 0,
                  status: nextStatus,
                  statusUpdatedAt: at,
                  updatedAt: Math.max(at, Number(show.updatedAt) + 1)
                };
                return updatedRecord;
              });
              callback({
                deferredSync: false,
                ok: true,
                record: updatedRecord
              });
            }, 120);
            return;
          }
          if (message.type === "VT_DELETE_EPISODE") {
            const deletedEpisode = currentState.episodes.find(
              (episode) => episode.id === message.episodeId
            );
            currentState.episodes = currentState.episodes.filter(
              (episode) => episode.id !== message.episodeId
            );
            const remaining = currentState.episodes.some(
              (episode) => episode.showId === deletedEpisode?.showId
            );
            if (!remaining && deletedEpisode) {
              currentState.shows = currentState.shows.filter(
                (show) => show.id !== deletedEpisode.showId
              );
            }
            callback({ ok: true, showDeleted: !remaining });
            return;
          }
          if (message.type === "VT_DELETE_SHOW") {
            currentState.shows = currentState.shows.filter(
              (show) => show.id !== message.id
            );
            currentState.episodes = currentState.episodes.filter(
              (episode) => episode.showId !== message.id
            );
            callback({ ok: true });
            return;
          }
          callback({ ok: false, error: "Unexpected message" });
        });
      }
      window.chrome = {
        runtime: {
          id: "test-extension",
          lastError: undefined,
          sendMessage
        },
        storage: {
          local: {
            get(keys, callback) {
              queueMicrotask(() => {
                if (typeof keys === "string") {
                  callback(
                    keys in localStore ? { [keys]: localStore[keys] } : {}
                  );
                  return;
                }
                callback({ ...localStore });
              });
            },
            set(values, callback) {
              Object.assign(localStore, values);
              queueMicrotask(callback);
            }
          },
          sync: {
            get(_keys, callback) {
              queueMicrotask(() => callback({}));
            }
          },
          onChanged: {
            addListener(listener) {
              window.__emitStorageChange = listener;
            }
          }
        },
        tabs: {
          create(_options, callback) {
            callback({ id: 10 });
          },
          query(_queryInfo, callback) {
            callback([]);
          },
          update(tabId, _properties, callback) {
            callback({ id: tabId });
          }
        }
      };
    }, fixture());

    await page.goto(pathToFileURL(path.join(root, "library.html")).href);
    await page.waitForSelector(".show-card");

    const initial = await page.evaluate(() => ({
      cards: document.querySelectorAll(".show-card").length,
      categoryLabels: Array.from(
        document.querySelectorAll("[data-category]"),
        (button) => button.querySelector("span")?.textContent
      ),
      favorite: document
        .querySelector(
          '[data-show-card="show_omofun"] [data-status-action="favorite"]'
        )
        ?.getAttribute("aria-pressed"),
      failureText: document
        .querySelector('[data-show-card="show_omofun"] .latest-failed-tag')
        ?.textContent.trim(),
      exportLabel: document
        .querySelector("#exportButton span:last-child")
        ?.textContent.trim(),
      hasLibraryEyebrow: Boolean(
        document.querySelector(".library-heading .eyebrow")
      ),
      horizontalOverflow:
        document.documentElement.scrollWidth > window.innerWidth,
      libraryTab: document.getElementById("libraryTab")?.textContent.trim(),
      progress: document
        .querySelector(
          '[data-show-card="show_omofun"] .show-card-progress'
        )
        ?.textContent.trim(),
      resumeLabel: document
        .querySelector(
          '[data-show-card="show_omofun"] [data-resume-show-id]'
        )
        ?.textContent.trim(),
      sortOptions: Array.from(
        document.getElementById("showSort")?.options || [],
        (option) => option.textContent.trim()
      ),
      sortValue: document.getElementById("showSort")?.value,
      sortDirections: Array.from(
        document.querySelectorAll("[data-sort-direction]"),
        (button) => ({
          label: button.textContent.trim(),
          pressed: button.getAttribute("aria-pressed"),
          value: button.dataset.sortDirection
        })
      ),
      firstCardId: document.querySelector(".show-card")?.dataset.showCard,
      title: document
        .querySelector('[data-show-card="show_omofun"] .show-card-name')
        ?.textContent.trim(),
      updated: document
        .querySelector(
          '[data-show-card="show_omofun"] .show-card-last-watched'
        )
        ?.textContent.trim(),
      updatedTime: document
        .querySelector(
          '[data-show-card="show_omofun"] .show-card-updated-time'
        )
        ?.textContent.trim()
    }));
    assert.equal(initial.cards, 2);
    assert.equal(initial.libraryTab, "追剧列表");
    assert.deepEqual(initial.categoryLabels, [
      "追剧列表",
      "特别关注",
      "已完结",
      "冷宫"
    ]);
    assert.equal(initial.title, "沧元图");
    assert.match(initial.progress, /看到 第 101 集 \/ 共 第 103 集/);
    assert.match(initial.updated, /最后观看/);
    assert.match(initial.updatedTime, /更新时间/);
    assert.equal(initial.resumeLabel, "观看");
    assert.equal(initial.favorite, "false");
    assert.equal(initial.failureText, "获取集数失败");
    assert.equal(initial.exportLabel, "导出");
    assert.equal(initial.hasLibraryEyebrow, false);
    assert.equal(initial.sortValue, "lastWatched");
    assert.deepEqual(initial.sortOptions, [
      "名称",
      "观看时间",
      "更新时间"
    ]);
    assert.deepEqual(initial.sortDirections, [
      { label: "正序", pressed: "false", value: "asc" },
      { label: "逆序", pressed: "true", value: "desc" }
    ]);
    assert.equal(initial.firstCardId, "show_tencent");
    assert.equal(initial.horizontalOverflow, false);
    await page.screenshot({
      fullPage: true,
      path: path.join(artifactsDirectory, "library-cards.png")
    });

    await page.click("#settingsButton");
    await page.waitForSelector("#settingsDialog[open]");
    await page.screenshot({
      fullPage: false,
      path: path.join(artifactsDirectory, "settings-dialog.png")
    });
    assert.equal(
      await page.inputValue("#defaultSkipIntro"),
      "75"
    );
    assert.equal(
      await page.inputValue("#defaultSkipEnding"),
      "110"
    );
    await page.fill("#defaultSkipIntro", "100");
    await page.fill("#defaultSkipEnding", "130");
    await page.click("#saveSettingsButton");
    await page.waitForFunction(
      () => !document.getElementById("settingsDialog").open
    );
    await page.waitForFunction(() =>
      document.getElementById("toast")?.textContent.includes("全局设置已保存")
    );
    await page.click("#settingsButton");
    await page.waitForSelector("#settingsDialog[open]");
    assert.equal(
      await page.inputValue("#defaultSkipIntro"),
      "100"
    );
    assert.equal(
      await page.inputValue("#defaultSkipEnding"),
      "130"
    );
    await page.click("#cancelSettingsButton");
    await page.waitForFunction(
      () => !document.getElementById("settingsDialog").open
    );

    await page.selectOption("#showSort", "updated");
    await page.waitForFunction(
      () =>
        document.querySelector(".show-card")?.dataset.showCard ===
        "show_omofun"
    );
    await page.click('[data-sort-direction="asc"]');
    await page.waitForFunction(
      () => {
        const firstCard = document.querySelector(".show-card");
        const ascButton = document.querySelector(
          '[data-sort-direction="asc"]'
        );
        return firstCard?.dataset.showCard === "show_tencent" &&
          ascButton?.getAttribute("aria-pressed") === "true";
      }
    );
    await page.selectOption("#showSort", "name");
    const firstNameOrder = await page.evaluate(() => ({
      firstName: document.querySelector(".show-card")?.dataset.showCard,
      direction: document
        .querySelector('[data-sort-direction="asc"]')
        ?.getAttribute("aria-pressed")
    }));
    assert.equal(firstNameOrder.direction, "true");
    await page.click('[data-sort-direction="desc"]');
    await page.waitForFunction(
      (previousFirst) =>
        document.querySelector(".show-card")?.dataset.showCard !==
        previousFirst,
      firstNameOrder.firstName
    );
    await page.selectOption("#showSort", "lastWatched");
    await page.waitForFunction(
      () =>
        document.querySelector(".show-card")?.dataset.showCard ===
        "show_tencent"
    );
    assert.equal(
      await page.evaluate(() => localStorage.getItem("vt.librarySort")),
      "lastWatched"
    );
    assert.equal(
      await page.evaluate(() =>
        localStorage.getItem("vt.librarySortDirection")
      ),
      "desc"
    );

    await page.click('[data-show-card="show_omofun"] .show-card-main');
    await page.waitForSelector(".detail-view");
    assert.equal(await page.locator("#libraryDashboard").isHidden(), true);
    assert.equal(await page.locator(".episode-row").count(), 2);
    assert.match(
      await page.locator('[data-stat="latest-episode"]').textContent(),
      /获取集数失败/
    );
    assert.equal(
      await page.getAttribute("#showSkipIntro", "placeholder"),
      "默认 100 秒"
    );
    assert.equal(
      await page.getAttribute("#showSkipEnding", "placeholder"),
      "默认 130 秒"
    );
    await page.screenshot({
      fullPage: true,
      path: path.join(artifactsDirectory, "library-skip-settings.png")
    });
    await page.click("[data-summarize-skip-ending]");
    await page.waitForFunction(
      () => document.getElementById("showSkipEnding")?.value === "10"
    );
    assert.doesNotMatch(
      await page.locator("#toast").textContent(),
      /总结/
    );
    await page.evaluate(() => {
      window.__emitStorageChange(
        {
          "vt.episode.refresh": {
            newValue: { updatedAt: Date.now() }
          }
        },
        "sync"
      );
    });
    await page.waitForTimeout(320);
    assert.equal(
      await page.inputValue("#showSkipEnding"),
      "10"
    );
    await page.fill("#showSkipIntro", "95");
    await page.fill("#showSkipEnding", "125");
    await page.click("[data-save-show-skip]");
    await page.waitForFunction(() =>
      document.querySelector(".show-skip-effective")?.textContent.includes(
        "开头 95 秒，结尾 125 秒"
      )
    );
    assert.equal(await page.inputValue("#showSkipIntro"), "95");
    assert.equal(await page.inputValue("#showSkipEnding"), "125");
    await page.click("[data-close-detail]");
    await page.waitForSelector(".show-card");
    assert.equal(await page.locator("#detailPanel").isHidden(), true);

    await page.click(
      '[data-show-card="show_omofun"] [data-resume-show-id]'
    );
    await page.waitForFunction(() => window.__resumeMessages.length === 1);
    assert.deepEqual(await page.evaluate(() => window.__resumeMessages[0]), {
      id: "show_omofun",
      type: "VT_RESUME_SHOW"
    });
    await page.waitForFunction(
      () =>
        document
          .querySelector(
            '[data-show-card="show_omofun"] [data-resume-show-id]'
          )
          ?.textContent.trim() === "观看"
    );

    await page
      .locator(
        '[data-show-card="show_tencent"] [data-status-action="favorite"]'
      )
      .click();
    await page.waitForFunction(
      () =>
        document
          .querySelector(
            '[data-show-card="show_tencent"] [data-status-action="favorite"]'
          )
          ?.getAttribute("aria-pressed") === "true"
    );
    await page.waitForFunction(
      () =>
        !document.querySelector(
          '[data-show-card="show_tencent"] [data-status-action="favorite"]'
        )?.disabled
    );

    await page.click('[data-category="favorite"]');
    await page.waitForFunction(
      () =>
        document.querySelectorAll(".show-card").length === 1 &&
        document.querySelector(".show-card-name")?.textContent === "庆余年"
    );
    await page.screenshot({
      fullPage: true,
      path: path.join(artifactsDirectory, "library-favorites.png")
    });
    await page.click('[data-category="watching"]');
    await page.waitForFunction(
      () => document.querySelectorAll(".show-card").length === 2
    );

    await page.click(
      '[data-show-card="show_tencent"] [data-status-action="cold"]'
    );
    await page.waitForFunction(
      () =>
        document.querySelectorAll(".show-card").length === 1 &&
        !document.querySelector('[data-show-card="show_tencent"]')
    );
    await page.waitForSelector(".toast-action");
    await page.click(".toast-action");
    await page.waitForFunction(
      () => {
        const button = document.querySelector(
          '[data-show-card="show_tencent"] [data-status-action="favorite"]'
        );
        return button && !button.disabled &&
          button.getAttribute("aria-pressed") === "true";
      }
    );
    await page.click(
      '[data-show-card="show_tencent"] [data-status-action="cold"]'
    );
    await page.waitForFunction(
      () =>
        document.querySelectorAll(".show-card").length === 1 &&
        !document.querySelector('[data-show-card="show_tencent"]')
    );
    await page.click('[data-category="favorite"]');
    await page.waitForTimeout(50);
    assert.equal(await page.locator(".show-card").count(), 0);
    assert.match(
      await page.locator("#showsList").textContent(),
      /特别关注为空/
    );

    await page.click('[data-category="cold"]');
    await page.waitForFunction(
      () => {
        const button = document.querySelector(
          '[data-show-card="show_tencent"] [data-status-action="cold"]'
        );
        return button && !button.disabled &&
          button.getAttribute("aria-pressed") === "true";
      }
    );
    assert.equal(
      await page
        .locator(
          '[data-show-card="show_tencent"] [data-status-action="favorite"]'
        )
        .getAttribute("aria-pressed"),
      "false"
    );
    assert.equal(
      await page
        .locator(
          '[data-show-card="show_tencent"] [data-status-action="cold"]'
        )
        .getAttribute("aria-pressed"),
      "true"
    );
    await page.screenshot({
      fullPage: true,
      path: path.join(artifactsDirectory, "library-cold.png")
    });
    await page.click(
      '[data-show-card="show_tencent"] [data-status-action="cold"]'
    );
    await page.waitForFunction(
      () => document.querySelectorAll(".show-card").length === 0
    );

    await page.click('[data-category="watching"]');
    await page.waitForFunction(
      () => document.querySelectorAll(".show-card").length === 2
    );
    assert.equal(
      await page
        .locator(".library-category-tab.is-active")
        .getAttribute("data-category"),
      "watching"
    );
    await page.click(
      '[data-show-card="show_tencent"] [data-status-action="completed"]'
    );
    await page.waitForFunction(
      () =>
        document.querySelectorAll(".show-card").length === 1 &&
        !document.querySelector('[data-show-card="show_tencent"]')
    );
    await page.waitForSelector(".toast-action");
    assert.equal(
      await page.locator(".toast-action").textContent(),
      "撤销"
    );
    await page.screenshot({
      fullPage: true,
      path: path.join(artifactsDirectory, "library-undo.png")
    });
    await page.click(".toast-action");
    await page.waitForFunction(
      () => {
        const button = document.querySelector(
          '[data-show-card="show_tencent"] [data-status-action="completed"]'
        );
        return button && !button.disabled &&
          button.getAttribute("aria-pressed") === "false";
      }
    );

    await page.click(
      '[data-show-card="show_tencent"] [data-status-action="completed"]'
    );
    await page.waitForFunction(
      () =>
        document.querySelectorAll(".show-card").length === 1 &&
        !document.querySelector('[data-show-card="show_tencent"]')
    );
    await page.click('[data-category="completed"]');
    await page.waitForFunction(
      () => {
        const button = document.querySelector(
          '[data-show-card="show_tencent"] [data-status-action="completed"]'
        );
        return button && !button.disabled &&
          button.getAttribute("aria-pressed") === "true";
      }
    );
    await page.click(
      '[data-show-card="show_tencent"] [data-status-action="completed"]'
    );
    await page.waitForFunction(
      () => document.querySelectorAll(".show-card").length === 0
    );
    await page.click('[data-category="watching"]');
    await page.waitForFunction(
      () => document.querySelectorAll(".show-card").length === 2
    );
    assert.equal(
      await page
        .locator(".library-category-tab.is-active")
        .getAttribute("data-category"),
      "watching"
    );

    await page.setViewportSize({ height: 844, width: 390 });
    const mobile = await page.evaluate(() => ({
      activeCategories: Array.from(
        document.querySelectorAll(".library-category-tab.is-active"),
        (button) => button.dataset.category
      ),
      cardColumns: getComputedStyle(
        document.getElementById("showsList")
      ).gridTemplateColumns,
      horizontalOverflow:
        document.documentElement.scrollWidth > window.innerWidth
    }));
    assert.deepEqual(mobile.activeCategories, ["watching"]);
    assert.equal(mobile.horizontalOverflow, false);
    assert.equal(mobile.cardColumns.split(" ").length, 1);
    await page.screenshot({
      fullPage: true,
      path: path.join(artifactsDirectory, "library-cards-mobile.png")
    });

    await page.setViewportSize({ height: 900, width: 1280 });
    await page.click(
      '[data-show-card="show_tencent"] [data-delete-show]'
    );
    await page.waitForSelector("#deleteDialog[open]");
    assert.match(
      await page.locator("#deleteMessage").textContent(),
      /庆余年/
    );
    await page.click("#confirmDeleteButton");
    await page.waitForFunction(
      () =>
        !document.getElementById("deleteDialog").open &&
        document.querySelectorAll(".show-card").length === 1 &&
        !document.querySelector('[data-show-card="show_tencent"]')
    );

    console.log(
      JSON.stringify(
        {
          initial,
          mobile,
          statusMessages: await page.evaluate(() => window.__statusMessages)
        },
        null,
        2
      )
    );
  } finally {
    if (browser) {
      await browser.close();
    }
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
