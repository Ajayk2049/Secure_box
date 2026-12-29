import { FastifyInstance } from "fastify";
import { deviceSocketService } from "../services/deviceSocket.service.js";

export async function deviceWsRoute(fastify: FastifyInstance) {
  // Support both singular and plural, with or without /api prefix
  const wsPaths = ["/ws/device", "/ws/devices", "/api/ws/device", "/api/ws/devices"];

  for (const path of wsPaths) {
    fastify.get(path, { websocket: true }, async (socket, request) => {
      const query = request.query as { deviceId?: string; deviceKey?: string } | undefined;
      const headerKey = (request.headers["x-device-key"] || request.headers["x-api-key"]) as string | undefined;
      const remoteIp =
        (request.headers["x-forwarded-for"] as string | undefined)?.split(",")[0]?.trim() ||
        request.ip ||
        "unknown";

      let deviceId = (query?.deviceId || "").trim().toUpperCase();
      let deviceKey = (headerKey || query?.deviceKey || "").trim();

      let authenticated = false;
      let authInProgress = Boolean(deviceId && deviceKey);
      let closedEarly = false;
      const earlyMessages: Buffer[] = [];
      const MAX_EARLY_MESSAGES = 10;

      // Per-socket message rate limiting (Availability Hardening: max 30 msg/5s)
      let messageCount = 0;
      let totalMessages = 0;
      let windowStart = Date.now();

      const processMessage = async (rawMessage: Buffer | ArrayBuffer | Buffer[] | string) => {
        try {
          const now = Date.now();
          if (now - windowStart > 5000) {
            messageCount = 0;
            windowStart = now;
          }
          messageCount++;
          totalMessages++;
          if (messageCount > 30) {
            fastify.log.warn(
              { deviceId, ip: remoteIp, messageCount },
              "[DEVICE-WS] Message flood detected from device socket. Disconnecting."
            );
            socket.close(4429, "Too Many Messages");
            return;
          }

          const data = JSON.parse(rawMessage.toString());

          // Handle late auth handshake if not provided in URL
          if (!authenticated && data.type === "AUTH") {
            deviceId = (data.deviceId || "").trim().toUpperCase();
            deviceKey = (data.deviceKey || "").trim();
            const authResult = await deviceSocketService.authenticateDevice(deviceId, deviceKey);
            if (authResult.authorized) {
              if (closedEarly) {
                fastify.log.info(
                  { deviceId, ip: remoteIp },
                  "[DEVICE-WS] Client closed during late AUTH handshake."
                );
                return;
              }
              authenticated = true;
              await deviceSocketService.registerDevice(deviceId, socket, authResult.device);
              if (closedEarly) {
                deviceSocketService.handleDisconnect(deviceId, socket).catch(() => {});
                return;
              }
              socket.send(JSON.stringify({ type: "AUTH_OK", deviceId, doorState: authResult.device.doorState }));
              return;
            } else {
              socket.close(4401, authResult.reason || "Unauthorized device");
              return;
            }
          }

          if (!authenticated) {
            socket.close(4401, "Authentication required");
            return;
          }

          // Unconditionally refresh RAM keepalive & reset missed ping counter on any message
          deviceSocketService.touchActivity(deviceId);

          switch (data.type) {
            case "PING":
              socket.send(JSON.stringify({ type: "PONG" }));
              break;

            case "HEARTBEAT":
              await deviceSocketService.handleHeartbeat(deviceId, {
                rssi: data.rssi,
                battery: data.battery,
                uptime: data.uptime,
              });
              break;

            case "TELEMETRY":
            case "DOOR_EVENT": {
              const rawStatus = (data.doorState || data.doorStatus || data.state || "").toString().toLowerCase();
              let state: "open" | "closed" = "closed";
              if (["open", "opened", "unlock", "unlocked", "ajar"].includes(rawStatus)) {
                state = "open";
              }
              await deviceSocketService.handleDoorEvent(deviceId, state);
              break;
            }

            case "UNLOCK_ACK": {
              const matched = deviceSocketService.resolveUnlockAck(deviceId, data.commandId, data.status);
              fastify.log.info(
                { deviceId, commandId: data.commandId, status: data.status, matched },
                "[DEVICE-WS] Unlock executed by hardware"
              );
              break;
            }

            default:
              break;
          }
        } catch (err) {
          fastify.log.error(err, "[DEVICE-WS] Error processing incoming device frame");
        }
      };

      // Attach listeners synchronously BEFORE async auth so early TELEMETRY frames
      // sent inside ESP32 WStype_CONNECTED and early disconnects are never missed.
      socket.on("message", async (rawMessage) => {
        if (authInProgress) {
          if (earlyMessages.length < MAX_EARLY_MESSAGES) {
            earlyMessages.push(Buffer.isBuffer(rawMessage) ? rawMessage : Buffer.from(rawMessage.toString()));
          }
          return;
        }
        await processMessage(rawMessage);
      });

      socket.on("ping", () => {
        if (authenticated && deviceId) {
          deviceSocketService.recordPong(deviceId);
        }
      });

      socket.on("pong", () => {
        if (authenticated && deviceId) {
          deviceSocketService.recordPong(deviceId);
        }
      });

      socket.on("close", (code: number, reason: Buffer) => {
        closedEarly = true;
        const reasonText = reason ? reason.toString("utf8") : "";
        fastify.log.info(
          {
            deviceId: deviceId || "unauthenticated",
            ip: remoteIp,
            code,
            reason: reasonText,
            msgCount: totalMessages,
            authenticated,
          },
          `[DEVICE-WS] Socket closed (${code}${reasonText ? `: ${reasonText}` : ""}) device=${deviceId || "unauthenticated"} ip=${remoteIp} msgs=${totalMessages}`
        );
        if (authenticated && deviceId) {
          deviceSocketService.handleDisconnect(deviceId, socket).catch(() => {});
        }
      });

      socket.on("error", (err) => {
        fastify.log.warn({ err, deviceId, ip: remoteIp }, "[DEVICE-WS] Socket error occurred on device connection");
      });

      // 1. Initial authentication check (via header or query param)
      if (deviceId && deviceKey) {
        try {
          const authResult = await deviceSocketService.authenticateDevice(deviceId, deviceKey);
          if (!authResult.authorized) {
            authInProgress = false;
            earlyMessages.length = 0;
            socket.close(4401, authResult.reason || "Unauthorized device");
            return;
          }
          if (closedEarly) {
            authInProgress = false;
            earlyMessages.length = 0;
            fastify.log.info(
              { deviceId, ip: remoteIp },
              "[DEVICE-WS] Client closed during initial auth before registration."
            );
            return;
          }

          authenticated = true;
          await deviceSocketService.registerDevice(deviceId, socket, authResult.device);

          if (closedEarly) {
            authInProgress = false;
            earlyMessages.length = 0;
            deviceSocketService.handleDisconnect(deviceId, socket).catch(() => {});
            return;
          }

          socket.send(JSON.stringify({ type: "AUTH_OK", deviceId, doorState: authResult.device.doorState }));
          authInProgress = false;

          // Replay any frames received while authentication was in flight (e.g. initial TELEMETRY)
          const buffered = earlyMessages.splice(0, earlyMessages.length);
          for (const frame of buffered) {
            await processMessage(frame);
          }
        } catch (err) {
          authInProgress = false;
          earlyMessages.length = 0;
          fastify.log.error({ err, deviceId, ip: remoteIp }, "[DEVICE-WS] Error during device handshake auth");
          try { socket.close(1011, "Internal auth error"); } catch {}
        }
      }
    });
  }
}
