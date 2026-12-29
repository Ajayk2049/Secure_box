/**
 * Verifies ACK-gated unlock behavior in DeviceSocketService & DeviceStatusService
 * without requiring a running server, MongoDB, or .env file.
 *
 * Run: cd backend && npx tsx scripts/verify-unlock.ts
 */
process.env.MONGODB_URI = process.env.MONGODB_URI || "mongodb://127.0.0.1:27017/verify_unlock_unused";
process.env.JWT_SECRET = process.env.JWT_SECRET || "verify_unlock_dummy_jwt_secret_123456";
process.env.STARTMESSAGING_API_KEY = process.env.STARTMESSAGING_API_KEY || "dummy_key";
process.env.OTP_TEMPLATE_ID = process.env.OTP_TEMPLATE_ID || "dummy_tpl";

let checks = 0;
let failures = 0;

function check(label: string, actual: unknown, expected: unknown): void {
  checks += 1;
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a !== e) {
    failures += 1;
    console.log(`  FAIL  ${label}\n        expected ${e}\n        actual   ${a}`);
  }
}

async function run(): Promise<void> {
  // Keep Node event loop alive while unref'd ACK timeout timers are under test
  const keepAlive = setInterval(() => {}, 1000);
  try {
  const { WebSocket } = await import("ws");
  const { deviceSocketService } = await import("../src/services/deviceSocket.service.js");
  const { commandQueueService } = await import("../src/services/commandQueue.service.js");

  const deviceId = "BOX_ACK_TEST";
  const devicesMap = (deviceSocketService as any).devices as Map<string, any>;

  console.log("\n1. Missing socket -> unlock rejected immediately (no queued fake success)");
  const noSockRes = await deviceSocketService.sendUnlockCommandAndWaitAck(deviceId, "cmd_none", 200, 300);
  check("no socket acked=false", noSockRes.acked, false);
  check("no socket leaves no recentUnlock window", commandQueueService.hasRecentUnlock(deviceId), false);

  console.log("\n2. Stale socket (>25s silent) -> unlock rejected as stale");
  const sentFrames: string[] = [];
  const fakeSocket = {
    readyState: WebSocket.OPEN,
    send: (msg: string) => {
      sentFrames.push(msg);
    },
    close: () => {},
    terminate: () => {},
    ping: () => {},
  };
  devicesMap.set(deviceId, {
    ws: fakeSocket,
    deviceId,
    connectedAt: new Date(Date.now() - 60_000),
    lastHeartbeat: new Date(Date.now() - 30_000),
    missedPings: 3,
  });
  check("isSocketFreshForUnlock false when 30s silent", deviceSocketService.isSocketFreshForUnlock(deviceId), false);
  const staleRes = await deviceSocketService.sendUnlockCommandAndWaitAck(deviceId, "cmd_stale", 200, 300);
  check("stale socket acked=false", staleRes.acked, false);
  check("stale socket sends zero frames", sentFrames.length, 0);

  console.log("\n3. Fresh socket + matching UNLOCK_ACK(SUCCESS) -> succeeds");
  devicesMap.get(deviceId).lastHeartbeat = new Date();
  check("isSocketFreshForUnlock true when fresh", deviceSocketService.isSocketFreshForUnlock(deviceId), true);
  const okPromise = deviceSocketService.sendUnlockCommandAndWaitAck(deviceId, "cmd_ok", 200, 1000);
  check("wrong commandId does not resolve pending ACK", deviceSocketService.resolveUnlockAck(deviceId, "cmd_other", "SUCCESS"), false);
  check("matching commandId resolves pending ACK", deviceSocketService.resolveUnlockAck(deviceId, "cmd_ok", "SUCCESS"), true);
  const okRes = await okPromise;
  check("matching ACK returns acked=true", okRes.acked, true);
  check("matching ACK status=SUCCESS", okRes.status, "SUCCESS");

  console.log("\n4. Fresh socket + non-SUCCESS UNLOCK_ACK -> fails");
  const rejPromise = deviceSocketService.sendUnlockCommandAndWaitAck(deviceId, "cmd_rej", 200, 1000);
  deviceSocketService.resolveUnlockAck(deviceId, "cmd_rej", "IGNORED");
  const rejRes = await rejPromise;
  check("IGNORED ACK returns acked=false", rejRes.acked, false);

  console.log("\n5. Fresh socket + no ACK -> times out cleanly");
  const timeoutRes = await deviceSocketService.sendUnlockCommandAndWaitAck(deviceId, "cmd_timeout", 200, 150);
  check("timeout returns acked=false", timeoutRes.acked, false);

  console.log("\n6. Disconnect during pending ACK -> fails immediately");
  const discPromise = deviceSocketService.sendUnlockCommandAndWaitAck(deviceId, "cmd_disc", 200, 5000);
  const start = Date.now();
  await deviceSocketService.handleDisconnect(deviceId, fakeSocket as any);
  const discRes = await discPromise;
  const elapsedMs = Date.now() - start;
  check("disconnect returns acked=false", discRes.acked, false);
  check("disconnect fails fast (<1000ms)", elapsedMs < 1000, true);

  console.log(`\n${failures === 0 ? "PASS" : "FAIL"}: ${checks - failures}/${checks} checks passed.`);
  if (failures > 0) process.exit(1);
  } finally {
    clearInterval(keepAlive);
  }
}

run().catch((err) => {
  console.error("FAIL: unexpected error:", err);
  process.exit(1);
});
