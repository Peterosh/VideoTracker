"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

function createHarness(initialStore) {
  const store = JSON.parse(JSON.stringify(initialStore || {}));
  let writeCount = 0;
  const context = {
    AbortController,
    Date,
    Promise,
    String,
    URL,
    clearTimeout,
    console,
    crypto: {
      randomUUID() {
        return "device-test-id";
      }
    },
    navigator: {
      platform: "Win32",
      userAgent: "Mozilla/5.0 Edg/140.0.0.0"
    },
    queueMicrotask,
    setTimeout,
    chrome: {
      storage: {
        local: {
          get(keys, callback) {
            queueMicrotask(() => {
              if (typeof keys === "string") {
                callback(
                  keys in store ? { [keys]: JSON.parse(JSON.stringify(store[keys])) } : {}
                );
                return;
              }
              callback(JSON.parse(JSON.stringify(store)));
            });
          },
          set(values, callback) {
            writeCount += 1;
            Object.assign(store, JSON.parse(JSON.stringify(values)));
            queueMicrotask(() => callback());
          }
        }
      }
    }
  };
  context.globalThis = context;
  context.VideoTrackerI18n = { t: (value) => value };
  vm.createContext(context);
  const source = fs.readFileSync(
    path.join(__dirname, "..", "device-profile.js"),
    "utf8"
  );
  vm.runInContext(source, context, { filename: "device-profile.js" });
  return {
    api: context.VideoTrackerDeviceProfile,
    get store() {
      return store;
    },
    get writeCount() {
      return writeCount;
    }
  };
}

test("device profile ensure does not rewrite an unchanged profile", async () => {
  const harness = createHarness();
  const first = await harness.api.ensure();
  assert.equal(harness.writeCount, 1);
  assert.equal(first.id, "device-test-id");

  const second = await harness.api.ensure();
  assert.equal(harness.writeCount, 1);
  assert.deepEqual(
    JSON.parse(JSON.stringify(second)),
    JSON.parse(JSON.stringify(first))
  );
  assert.equal(harness.store["vt.deviceProfile.v1"].updatedAt, first.updatedAt);
});

test("device profile ensure reuses a matching stored profile without writing", async () => {
  const harness = createHarness({
    "vt.deviceProfile.v1": {
      browser: "Microsoft Edge",
      customName: false,
      id: "device-test-id",
      localIp: "",
      name: "Microsoft Edge · Windows",
      nameUpdatedAt: 0,
      networkUpdatedAt: 0,
      platform: "Windows",
      publicIp: "",
      publicIpProvider: "",
      publicIpUpdatedAt: 0,
      updatedAt: 10
    }
  });

  const profile = await harness.api.ensure();
  assert.equal(harness.writeCount, 0);
  assert.equal(profile.updatedAt, 10);
});
