"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const EpisodeDiscovery = require("../episode-discovery.js");

test("extracts the latest episode from visible update text", () => {
  const result = EpisodeDiscovery.extractLatestEpisode(`
    <main>
      <h1>示例动画</h1>
      <p>已更新至第 18 集</p>
      <a>第 17 集</a>
      <a>第 18 集</a>
    </main>
  `);

  assert.equal(result.number, 18);
  assert.equal(result.label, "第 18 集");
});

test("extracts structured episode fields without treating years as episodes", () => {
  const result = EpisodeDiscovery.extractLatestEpisode(`
    <script>
      window.__SHOW__ = {
        "copyright": "2026",
        "currentEpisode": 7,
        "episodeNumber": 26
      };
    </script>
  `);

  assert.equal(result.number, 26);
  assert.equal(result.source, "structured");
});

test("extracts episode numbers from player URLs", () => {
  const result = EpisodeDiscovery.extractLatestEpisode(`
    <div data-url="/anime/01b4/play/1/108.html"></div>
    <div data-url="/anime/01b4/play/1/109.html"></div>
  `);

  assert.equal(result.number, 109);
  assert.equal(result.source, "url");
});

test("extracts preview episodes marked with 先行", () => {
  const result = EpisodeDiscovery.extractLatestEpisode(`
    <a href="/anime/01b4/play/1/104.html" data-num="104">先行104集</a>
  `);

  assert.equal(result.number, 104);
  assert.equal(result.label, "第 104 集");
});

test("prefers the tracked show playlist over recommendation update text", () => {
  const currentUrl =
    "https://cn.211dm.com/anime/01b4f32464ea949eafbcaed8/play/1/103.html";
  const result = EpisodeDiscovery.extractLatestEpisode(
    `
      <section class="recommendations">
        <a href="/anime/other.html">
          <h4>沧元图2024</h4>
          <span>更新至43集</span>
        </a>
      </section>
      <ul class="play-list">
        <li>
          <a href="/anime/01b4f32464ea949eafbcaed8/play/1/103.html"
             title="103集" data-num="103">103集</a>
        </li>
        <li>
          <a href="/anime/01b4f32464ea949eafbcaed8/play/1/104.html"
             title="先行104集" data-num="104">先行104集</a>
        </li>
      </ul>
    `,
    { currentUrl }
  );

  assert.equal(result.number, 104);
  assert.equal(result.label, "第 104 集");
  assert.equal(result.source, "url");
  assert.equal(
    result.url,
    "https://cn.211dm.com/anime/01b4f32464ea949eafbcaed8/play/1/104.html"
  );
});

test("prefers explicit update text over higher recommendation links", () => {
  const result = EpisodeDiscovery.extractLatestEpisode(
    `
      <h1>示例动画</h1>
      <p>更新至第 8 集</p>
      <a href="/recommend/other-show/episode-99.html">其他剧 第 99 集</a>
    `,
    {
      currentUrl: "https://video.example.com/show/example/episode-3.html"
    }
  );

  assert.equal(result.number, 8);
  assert.equal(result.source, "latest-range");
});

test("only compares episode links from the tracked show URL", () => {
  const result = EpisodeDiscovery.extractLatestEpisode(
    `
      <a href="/show/example/episode-12.html">第 12 集</a>
      <a href="/show/other/episode-40.html">第 40 集</a>
      <a href="/show/example/episode-13.html">第 13 集</a>
    `,
    {
      currentUrl: "https://video.example.com/show/example/episode-3.html"
    }
  );

  assert.equal(result.number, 13);
  assert.equal(result.source, "url");
  assert.equal(
    result.url,
    "https://video.example.com/show/example/episode-13.html"
  );
});

test("captures episode links when the episode number is only in the anchor text", () => {
  const result = EpisodeDiscovery.extractLatestEpisode(
    `
      <a href="/x/cover/abc123/vid123.html">第 3 集</a>
      <a href="/x/cover/abc123/vid456.html">第 13 集</a>
    `,
    {
      currentUrl: "https://v.qq.com/x/cover/abc123/vid123.html"
    }
  );

  assert.equal(result.number, 13);
  assert.equal(result.label, "第 13 集");
  assert.equal(result.source, "url");
  assert.equal(
    result.url,
    "https://v.qq.com/x/cover/abc123/vid456.html"
  );
});

test("derives common next-episode URLs without changing unrelated segments", () => {
  assert.equal(
    EpisodeDiscovery.deriveEpisodeUrl(
      "https://v.qq.com/x/cover/abc123/ep3.html",
      3,
      4
    ),
    "https://v.qq.com/x/cover/abc123/ep4.html"
  );
  assert.equal(
    EpisodeDiscovery.deriveEpisodeUrl(
      "https://cn.211dm.com/anime/show/play/1/103.html",
      103,
      104
    ),
    "https://cn.211dm.com/anime/show/play/1/104.html"
  );
  assert.equal(
    EpisodeDiscovery.deriveEpisodeUrl(
      "https://video.example.com/watch?ep=12&lang=zh",
      12,
      13
    ),
    "https://video.example.com/watch?ep=13&lang=zh"
  );
  assert.equal(
    EpisodeDiscovery.deriveEpisodeUrl(
      "https://video.example.com/x/cover/abc123/vid987.html",
      12,
      13
    ),
    ""
  );
});

test("decodes escaped unicode before extracting an episode", () => {
  const result = EpisodeDiscovery.extractLatestEpisode(
    String.raw`<p>\u66f4\u65b0\u81f3\u7b2c 32 \u96c6</p>`
  );

  assert.equal(result.number, 32);
});

test("returns null when a page has no episode information", () => {
  const result = EpisodeDiscovery.extractLatestEpisode(
    "<html><body><h1>No episode metadata</h1></body></html>"
  );

  assert.equal(result, null);
});

test("uses Bilibili season episodes instead of recommendation counts", () => {
  const episodes = Array.from({ length: 24 }, (_value, index) => ({
    ep_id: 341309 + index,
    id: 341309 + index,
    link: `https://www.bilibili.com/bangumi/play/ep${341309 + index}`,
    long_title: `标题${index + 1}`,
    show_title: `第${index + 1}话 标题${index + 1}`,
    title: String(index + 1)
  }));
  const html = `
    <script id="__NEXT_DATA__" type="application/json">${JSON.stringify({
      props: {
        pageProps: {
          dehydratedState: {
            queries: [
              {
                state: {
                  data: {
                    episodes,
                    season_id: 34430,
                    season_title: "咒术回战",
                    seasons: [
                      { season_id: 34430, season_title: "第一季" },
                      { season_id: 45574, season_title: "第二季" }
                    ],
                    title: "咒术回战"
                  }
                }
              }
            ]
          }
        }
      }
    })}</script>
    <section>相关推荐 佐佐桑比 全102话</section>
  `;

  const result = EpisodeDiscovery.extractLatestEpisode(html, {
    currentUrl: "https://www.bilibili.com/bangumi/play/ss34430"
  });
  assert.equal(result.number, 24);
  assert.equal(result.label, "第 24 集");
  assert.equal(result.source, "season");
  assert.equal(
    result.url,
    "https://www.bilibili.com/bangumi/play/ep341332"
  );
  assert.equal(
    EpisodeDiscovery.findEpisodeUrl(html, { episodeNumber: 2 }),
    "https://www.bilibili.com/bangumi/play/ep341310"
  );
  assert.equal(
    EpisodeDiscovery.findEpisodeUrl(html, { episodeNumber: 99 }),
    ""
  );
});

test("uses the Bilibili season total when episode links are not embedded", () => {
  const html = `
    <script id="__NEXT_DATA__" type="application/json">${JSON.stringify({
      props: {
        pageProps: {
          dehydratedState: {
            queries: [
              {
                state: {
                  data: {
                    new_ep: {
                      desc: "已完结, 全24话",
                      id: 395180,
                      title: "24"
                    },
                    season_id: 34430,
                    season_title: "咒术回战",
                    seasons: [
                      { season_id: 34430, season_title: "第一季" },
                      { season_id: 45574, season_title: "第二季" }
                    ],
                    title: "咒术回战",
                    total: 24
                  }
                }
              }
            ]
          }
        }
      }
    })}</script>
    <section>相关推荐 佐佐桑比 全102话</section>
  `;

  const result = EpisodeDiscovery.extractLatestEpisode(html, {
    currentUrl: "https://www.bilibili.com/bangumi/play/ss34430"
  });
  assert.equal(result.number, 24);
  assert.equal(result.label, "第 24 集");
  assert.equal(result.seasonId, "34430");
  assert.equal(result.source, "season");
  assert.equal(
    result.url,
    "https://www.bilibili.com/bangumi/play/ep395180"
  );
});
