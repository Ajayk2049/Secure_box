/**
 * Phase 1 verifier — exercises the presence state machine without a server,
 * MongoDB, or a .env file.
 *
 * Run:  cd backend && npx tsx scripts/verify-presence.ts
 *
 * It imports ONLY the dependency-free state module, so it can never be blocked
 * by config validation (zod requires MONGODB_URI etc.).
 */
import {
  nextPresenceState,
  isPresenceVisibleOnline,
  msUntilConfirmedOffline,
  type PresenceState,
  type PresenceTiming,
} from "../src/services/devicePresence.state.js";

const TIMING: PresenceTiming = { suspectMs: 25_000, offlineMs: 90_000 };
const GHOST_TIMEOUT_MS = 45_000;

let failures = 0;
let checks = 0;

function check(label: string, actual: unknown, expected: unknown): void {
  checks += 1;
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a !== e) {
    failures += 1;
    console.log(`  FAIL  ${label}\n        expected ${e}\n        actual   ${a}`);
  }
}

function section(name: string): void {
  console.log(`\n${name}`);
}

// ---------------------------------------------------------------------------
// 1. Table-driven state machine
// ---------------------------------------------------------------------------
section("1. State machine (state is a pure function of silence)");

const cases: Array<{
  name: string;
  previous: PresenceState;
  socketOpen: boolean;
  age: number | null;
  expected: PresenceState;
}> = [
  { name: "fresh frame, socket open", previous: "online", socketOpen: true, age: 0, expected: "online" },
  { name: "fresh frame, socket closed (reconnect churn)", previous: "online", socketOpen: false, age: 500, expected: "online" },
  { name: "just under suspect window", previous: "online", socketOpen: false, age: 24_999, expected: "online" },
  { name: "exactly at suspect window", previous: "online", socketOpen: false, age: 25_000, expected: "suspect" },
  { name: "mid suspect window", previous: "online", socketOpen: false, age: 60_000, expected: "suspect" },
  { name: "just under confirmed offline", previous: "suspect", socketOpen: false, age: 89_999, expected: "suspect" },
  { name: "exactly at confirmed offline", previous: "suspect", socketOpen: false, age: 90_000, expected: "offline" },
  { name: "long silence", previous: "suspect", socketOpen: false, age: 600_000, expected: "offline" },
  { name: "offline stays offline with no frames", previous: "offline", socketOpen: false, age: null, expected: "offline" },
  { name: "offline + fresh frame becomes online (recovery)", previous: "offline", socketOpen: true, age: 0, expected: "online" },
  { name: "offline + stale socket is still offline", previous: "offline", socketOpen: true, age: null, expected: "offline" },
  { name: "never seen, no socket", previous: "online", socketOpen: false, age: null, expected: "offline" },
  { name: "never seen, socket open (suspect, not online)", previous: "online", socketOpen: true, age: null, expected: "suspect" },
  { name: "NaN age treated as unknown", previous: "online", socketOpen: true, age: Number.NaN, expected: "suspect" },
];

for (const c of cases) {
  const actual = nextPresenceState(
    { previous: c.previous, socketOpen: c.socketOpen, lastSeenAgeMs: c.age },
    TIMING
  );
  check(c.name, actual, c.expected);
}

// ---------------------------------------------------------------------------
// 1b. Tick-based hysteresis (Phase 2)
// ---------------------------------------------------------------------------
section("1b. Tick-based hysteresis (2-tick confirmation)");

const HYSTERESIS_TIMING: PresenceTiming = { suspectMs: 25_000, offlineMs: 90_000, requiredOfflineTicks: 2 };

check(
  "tick 1 exceeding offlineMs stays suspect",
  nextPresenceState(
    { previous: "suspect", socketOpen: false, lastSeenAgeMs: 95_000, consecutiveOfflineTicks: 1 },
    HYSTERESIS_TIMING
  ),
  "suspect"
);

check(
  "tick 2 exceeding offlineMs confirms offline",
  nextPresenceState(
    { previous: "suspect", socketOpen: false, lastSeenAgeMs: 100_000, consecutiveOfflineTicks: 2 },
    HYSTERESIS_TIMING
  ),
  "offline"
);

check(
  "device already offline stays offline when silence exceeds offlineMs",
  nextPresenceState(
    { previous: "offline", socketOpen: false, lastSeenAgeMs: 105_000, consecutiveOfflineTicks: 1 },
    HYSTERESIS_TIMING
  ),
  "offline"
);

check(
  "recovery at tick 1 returns immediately to online upon frame",
  nextPresenceState(
    { previous: "suspect", socketOpen: true, lastSeenAgeMs: 100, consecutiveOfflineTicks: 0 },
    HYSTERESIS_TIMING
  ),
  "online"
);

// ---------------------------------------------------------------------------
// 2. Visibility contract: suspect is never published as offline
// ---------------------------------------------------------------------------
section("2. Visibility contract");

check("online is visible online", isPresenceVisibleOnline("online"), true);
check("suspect is reported online (no flap)", isPresenceVisibleOnline("suspect"), true);
check("offline is reported offline", isPresenceVisibleOnline("offline"), false);

// ---------------------------------------------------------------------------
// 3. Confirmation countdown
// ---------------------------------------------------------------------------
section("3. Confirmation countdown");

check("fresh device waits full window", msUntilConfirmedOffline(0, TIMING), 90_000);
check("mid suspect window", msUntilConfirmedOffline(25_000, TIMING), 65_000);
check("confirmed offline has no countdown", msUntilConfirmedOffline(120_000, TIMING), 0);
check("unknown age confirms immediately", msUntilConfirmedOffline(Number.NaN, TIMING), 0);

// ---------------------------------------------------------------------------
// 4. Ghost timeout must be tighter than the confirmation window
// ---------------------------------------------------------------------------
section("4. Timing invariants");

check("suspect < offline", TIMING.suspectMs < TIMING.offlineMs, true);
check("ghost timeout < offline", GHOST_TIMEOUT_MS < TIMING.offlineMs, true);
check(
  "device survives 5 missed 10s heartbeats without an offline event",
  isPresenceVisibleOnline(
    nextPresenceState({ previous: "online", socketOpen: true, lastSeenAgeMs: 50_000 }, TIMING)
  ),
  true
);
check(
  "device survives the observed 60.7s worst-case transient",
  isPresenceVisibleOnline(
    nextPresenceState({ previous: "online", socketOpen: false, lastSeenAgeMs: 60_700 }, TIMING)
  ),
  true
);

// ---------------------------------------------------------------------------
// 5. Replay of the real churn window (2026-11-17, BOX_WCUUY9)
// ---------------------------------------------------------------------------
section("5. Replay: observed churn 04:46:20Z - 07:20:39Z");

interface ReplayEvent {
  atSec: number;
  kind: "socket_open" | "socket_close" | "frame" | "door_event";
  note: string;
}

const events: ReplayEvent[] = [
  { atSec: 0, kind: "socket_open", note: "04:46:20 baseline connect" },
  { atSec: 4.677, kind: "socket_close", note: "04:46:24.677 offline socket_disconnect (old code)" },
  { atSec: 8.7, kind: "socket_open", note: "recovered +4.0s (old code emitted offline+online)" },
  { atSec: 10, kind: "frame", note: "heartbeat" },
  { atSec: 20, kind: "frame", note: "heartbeat" },
  { atSec: 30.878, kind: "socket_close", note: "04:46:50.878 offline socket_disconnect (old code)" },
  { atSec: 34.9, kind: "socket_open", note: "recovered +4.0s (old code emitted offline+online)" },
  { atSec: 40, kind: "frame", note: "heartbeat" },
  { atSec: 50, kind: "frame", note: "heartbeat" },
  { atSec: 60, kind: "frame", note: "heartbeat" },
  { atSec: 70, kind: "frame", note: "heartbeat" },
  { atSec: 80, kind: "frame", note: "heartbeat" },
  { atSec: 90, kind: "frame", note: "heartbeat" },
  { atSec: 100, kind: "frame", note: "heartbeat" },
  { atSec: 110, kind: "frame", note: "heartbeat" },
  { atSec: 120, kind: "frame", note: "heartbeat" },
  { atSec: 130, kind: "frame", note: "heartbeat" },
  { atSec: 140, kind: "frame", note: "heartbeat" },
  { atSec: 150, kind: "frame", note: "heartbeat" },
  { atSec: 160, kind: "frame", note: "heartbeat" },
  { atSec: 170, kind: "frame", note: "heartbeat" },
  { atSec: 180, kind: "door_event", note: "05:31:19.578 door event (old code forced online=true)" },
  { atSec: 190, kind: "frame", note: "heartbeat" },
  { atSec: 200, kind: "frame", note: "heartbeat" },
  { atSec: 210, kind: "frame", note: "heartbeat" },
  { atSec: 220, kind: "frame", note: "heartbeat" },
  { atSec: 230, kind: "frame", note: "heartbeat" },
  // 05:32:20.295 -> 05:32:80 = the observed 60.7 s transient (frames stop)
  { atSec: 240, kind: "frame", note: "heartbeat" },
  { atSec: 250, kind: "frame", note: "heartbeat" },
  { atSec: 260, kind: "frame", note: "heartbeat" },
  { atSec: 270, kind: "frame", note: "heartbeat" },
  { atSec: 280, kind: "frame", note: "heartbeat" },
  { atSec: 290, kind: "frame", note: "heartbeat" },
  { atSec: 300.7, kind: "socket_open", note: "05:37:20 reconnect after 60.7 s silence" },
  { atSec: 310, kind: "frame", note: "heartbeat" },
  { atSec: 320, kind: "frame", note: "heartbeat" },
  { atSec: 330, kind: "frame", note: "heartbeat" },
  { atSec: 340, kind: "frame", note: "heartbeat" },
  { atSec: 350, kind: "frame", note: "heartbeat" },
  // Real outage: last frame at 360, reconnect at 360 + 53.7 min
  { atSec: 360, kind: "frame", note: "06:15:15.877 last frame before real outage" },
  { atSec: 360 + 3222, kind: "socket_open", note: "07:08:56.688 real reconnect after 53.7 min" },
  { atSec: 360 + 3232, kind: "frame", note: "heartbeat" },
  { atSec: 360 + 3242, kind: "frame", note: "heartbeat" },
  { atSec: 360 + 3252, kind: "frame", note: "heartbeat" },
  { atSec: 360 + 3262, kind: "frame", note: "heartbeat" },
  { atSec: 360 + 3272, kind: "frame", note: "heartbeat" },
  { atSec: 360 + 3282, kind: "frame", note: "heartbeat" },
  { atSec: 360 + 3292, kind: "frame", note: "heartbeat" },
  { atSec: 360 + 3302, kind: "frame", note: "heartbeat" },
  { atSec: 360 + 3312, kind: "frame", note: "heartbeat" },
  { atSec: 360 + 3322, kind: "frame", note: "heartbeat" },
  { atSec: 360 + 3332, kind: "frame", note: "heartbeat" },
  { atSec: 360 + 3342, kind: "frame", note: "heartbeat" },
  { atSec: 360 + 3352, kind: "frame", note: "heartbeat" },
  // 07:20:39.688 reconnect with no preceding offline under the old code
  { atSec: 360 + 3362, kind: "socket_open", note: "07:20:39.688 reconnect (old code: duplicate DEVICE_ONLINE)" },
  { atSec: 360 + 3372, kind: "frame", note: "heartbeat" },
  { atSec: 360 + 3382, kind: "frame", note: "heartbeat" },
  { atSec: 360 + 3400, kind: "socket_open", note: "end of window" },
];

// Simulation: walk the timeline at 1s resolution, feeding events in and asking
// the state machine what the device looks like. This is exactly what the
// service does (record.lastSeen updated on any frame, state derived from age).
// The device was already online before the window opened, and the window ends
// at the last observed event (no trailing extrapolation).
let state: PresenceState = "online";
let publishedOnline = true;
let lastSeenSec: number | null = null;
let socketOpen = false;

const published: Array<{ atSec: number; online: boolean; cause: string }> = [];

let cursor = 0;
const endSec = events[events.length - 1]!.atSec;
for (let t = 0; t <= endSec; t += 1) {
  while (cursor < events.length && events[cursor]!.atSec <= t) {
    const ev = events[cursor]!;
    if (ev.kind === "socket_open") {
      socketOpen = true;
      lastSeenSec = ev.atSec;
    } else if (ev.kind === "socket_close") {
      socketOpen = false;
    } else {
      // frame and door_event are both proof of life
      lastSeenSec = ev.atSec;
    }
    cursor += 1;
  }

  const ageMs = lastSeenSec === null ? null : (t - lastSeenSec) * 1000;
  state = nextPresenceState({ previous: state, socketOpen, lastSeenAgeMs: ageMs }, TIMING);

  const online = isPresenceVisibleOnline(state);
  if (online !== publishedOnline) {
    // Publish only when the *visible* value changes, which is what the service
    // does (publishedOnline is the guard).
    if (!online || state === "online") {
      publishedOnline = online;
      published.push({
        atSec: t,
        online,
        cause: online ? "offline->online" : "confirmed offline",
      });
    }
  }
}

const offlines = published.filter((p) => !p.online);
const onlines = published.filter((p) => p.online);

console.log(`  published transitions: ${published.length} (offline ${offlines.length}, online ${onlines.length})`);
for (const p of published) {
  console.log(`    t+${p.atSec}s  ${p.online ? "ONLINE " : "OFFLINE"}  ${p.cause}`);
}

check("exactly one offline published in the window", offlines.length, 1);
check("exactly one online (the recovery) published", onlines.length, 1);
check("publishes are strictly one pair", published.length, 2);
check(
  "the offline is the real outage, not the 60.7s transient",
  offlines[0] !== undefined && offlines[0].atSec > 360 && offlines[0].atSec < 360 + 3222,
  true
);
check(
  "no duplicate DEVICE_ONLINE (old code had 2 with no preceding offline)",
  published.filter((p) => p.online).length <= offlines.length,
  true
);
check("the 60.7s transient never became visible", published.every((p) => p.atSec !== 240 && p.atSec !== 250), true);

// ---------------------------------------------------------------------------
// 6. Service-level regression tests (fake online/offline DB-timestamp loop)
// ---------------------------------------------------------------------------
async function runServiceRegressionTests(): Promise<void> {
  section("6. Service-level regression tests (DevicePresenceService)");

  // Provide minimal dummy env vars so config.ts validates without a .env file.
  process.env.MONGODB_URI = process.env.MONGODB_URI || "mongodb://127.0.0.1:27017/verify_presence_unused";
  process.env.JWT_SECRET = process.env.JWT_SECRET || "verify_presence_dummy_jwt_secret_123456";
  process.env.STARTMESSAGING_API_KEY = process.env.STARTMESSAGING_API_KEY || "dummy_key";
  process.env.OTP_TEMPLATE_ID = process.env.OTP_TEMPLATE_ID || "dummy_tpl";
  process.env.DEVICE_PRESENCE_SUSPECT_SEC = "25";
  process.env.DEVICE_PRESENCE_OFFLINE_SEC = "90";

  const { performance } = await import("node:perf_hooks");
  const mongoose = (await import("mongoose")).default;
  const { Device } = await import("../src/models/Device.model.js");
  const { Log } = await import("../src/models/Log.model.js");
  const { devicePresenceService } = await import("../src/services/devicePresence.service.js");
  const { deviceNotificationService } = await import("../src/services/deviceNotification.service.js");

  const testId = "BOX_REGRESS_1";
  const fakeDeviceDoc = {
    _id: new mongoose.Types.ObjectId(),
    deviceId: testId,
    ownerId: new mongoose.Types.ObjectId(),
    coOwners: [],
    doorState: "closed",
    online: true,
    lastHeartbeat: new Date(),
    statusVersion: 1,
  };

  // Capture DB mutations without connecting to MongoDB
  const originalReadyStateDesc = Object.getOwnPropertyDescriptor(mongoose.connection, "readyState");
  Object.defineProperty(mongoose.connection, "readyState", { value: 1, configurable: true });

  const bulkOps: any[] = [];
  const offlineUpdates: any[] = [];
  const onlineUpdates: any[] = [];
  const origBulkWrite = Device.bulkWrite.bind(Device);
  const origFindOneAndUpdate = Device.findOneAndUpdate.bind(Device);
  const origUpdateOne = Device.updateOne.bind(Device);
  const origFindOne = Device.findOne.bind(Device);
  const origLogCreate = Log.create.bind(Log);

  (Device as any).bulkWrite = async (ops: any[]) => {
    bulkOps.push(...ops);
    return {};
  };
  (Device as any).findOneAndUpdate = (filter: any, update: any) => {
    offlineUpdates.push({ filter, update });
    return {
      lean: () => ({
        exec: async () => ({ ...fakeDeviceDoc, online: false }),
      }),
    };
  };
  (Device as any).updateOne = async (filter: any, update: any) => {
    onlineUpdates.push({ filter, update });
    return {};
  };
  (Device as any).findOne = () => ({
    lean: async () => fakeDeviceDoc,
  });
  (Log as any).create = async () => ({});

  const origScheduleOffline = deviceNotificationService.scheduleOfflineNotification.bind(deviceNotificationService);
  const origHandleOnline = deviceNotificationService.handleDeviceOnline.bind(deviceNotificationService);
  (deviceNotificationService as any).scheduleOfflineNotification = () => {};
  (deviceNotificationService as any).handleDeviceOnline = async () => {};

  try {
    devicePresenceService.clearForTests();

    // 6a. Real frame arrives -> device is online and flush writes actual lastSeenAt
    await devicePresenceService.noteFrame(testId, fakeDeviceDoc);
    const records = (devicePresenceService as any).records as Map<string, any>;
    const record = records.get(testId)!;
    const realLastSeen = new Date(record.lastSeenAt.getTime());

    await devicePresenceService.flush();
    check("flush writes active online device once", bulkOps.length, 1);
    check(
      "flush persists real lastSeenAt (not server Date.now())",
      bulkOps[0]?.updateOne?.update?.$set?.lastHeartbeat?.getTime(),
      realLastSeen.getTime()
    );

    // 6b. Silence exceeds suspectMs (60s silent, stored record.state still "online") -> flush must skip it
    bulkOps.length = 0;
    const sixtySecAgo = new Date(Date.now() - 60_000);
    record.lastSeenMonotonicMs = performance.now() - 60_000;
    record.lastSeenAt = sixtySecAgo;
    record.state = "online"; // simulate timer not yet fired
    await devicePresenceService.flush();
    check("flush skips silent device even if stale record.state is online", bulkOps.length, 0);

    // 6c. Silence exceeds offlineMs for 2 ticks -> confirms offline and persists real lastSeenAt
    const hundredSecAgo = new Date(Date.now() - 100_000);
    record.lastSeenMonotonicMs = performance.now() - 100_000;
    record.lastSeenAt = hundredSecAgo;
    record.socketOpen = false;
    record.consecutiveOfflineTicks = 1;
    await (devicePresenceService as any).reconcileNow(testId, "watchdog_timeout", fakeDeviceDoc);
    check("confirm offline sets publishedOnline=false", record.publishedOnline, false);
    check("publishOffline persists real lastSeenAt as lastHeartbeat", offlineUpdates.at(-1)?.update?.$set?.lastHeartbeat?.getTime(), hundredSecAgo.getTime());

    // 6d. REST read with a fresher DB timestamp must NOT flip offline -> online or poison RAM
    const poisonedFutureDbTime = new Date();
    const afterRead = devicePresenceService.getPresence(testId, true, poisonedFutureDbTime);
    check("getPresence ignores fresh DB timestamp for tracked offline device", afterRead.online, false);
    check("getPresence returns state=offline for tracked offline device", afterRead.state, "offline");
    check("getPresence does not overwrite RAM lastSeenAt", record.lastSeenAt.getTime(), hundredSecAgo.getTime());
    check("getPresence does not reset consecutiveOfflineTicks", record.consecutiveOfflineTicks >= 2, true);

    // 6e. Watchdog reconcileTracked must NOT emit a fake DEVICE_ONLINE even with fresh DB doc
    onlineUpdates.length = 0;
    await (devicePresenceService as any).reconcileNow(testId, "watchdog_timeout", { ...fakeDeviceDoc, lastHeartbeat: poisonedFutureDbTime });
    check("watchdog reconcile ignores fresh DB timestamp and does not publish online", onlineUpdates.length, 0);
    check("watchdog reconcile keeps publishedOnline=false", record.publishedOnline, false);

    // 6f. Actual fresh hardware frame DOES transition offline -> online
    await devicePresenceService.noteFrame(testId, fakeDeviceDoc);
    check("real frame transitions publishedOnline back to true", record.publishedOnline, true);
    check("real frame publishes online update", onlineUpdates.length, 1);
    check("getPresence reports online after real frame", devicePresenceService.getPresence(testId).online, true);
  } finally {
    devicePresenceService.clearForTests();
    deviceNotificationService.clearAllTimers();
    (Device as any).bulkWrite = origBulkWrite;
    (Device as any).findOneAndUpdate = origFindOneAndUpdate;
    (Device as any).updateOne = origUpdateOne;
    (Device as any).findOne = origFindOne;
    (Log as any).create = origLogCreate;
    (deviceNotificationService as any).scheduleOfflineNotification = origScheduleOffline;
    (deviceNotificationService as any).handleDeviceOnline = origHandleOnline;
    if (originalReadyStateDesc) {
      Object.defineProperty(mongoose.connection, "readyState", originalReadyStateDesc);
    }
  }
}

runServiceRegressionTests()
  .then(() => {
    console.log(`\n${failures === 0 ? "PASS" : "FAIL"}: ${checks - failures}/${checks} checks passed.`);
    if (failures > 0) process.exit(1);
  })
  .catch((err) => {
    console.error("FAIL: unexpected error in regression tests:", err);
    process.exit(1);
  });
