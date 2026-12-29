<div align="center">

<table>
  <tr>
    <td><img src="./mobile-app/assets/icon/icon_512.png" alt="Secure Box App Icon" width="56" /></td>
    <td><h1>Secure Box</h1></td>
  </tr>
</table>

**Smart IoT Parcel Locker Ecosystem — Real-Time WebSocket Control, Push-to-Lock Solenoid Hardware & Cross-Platform Apps**

<p>
  <img src="https://img.shields.io/badge/Android-APK-3DDC84?style=for-the-badge&logo=android&logoColor=white" alt="Android APK" />
  <img src="https://img.shields.io/badge/Flutter-App-02569B?style=for-the-badge&logo=flutter&logoColor=white" alt="Flutter" />
  <img src="https://img.shields.io/badge/Dart-3.2+-0175C2?style=for-the-badge&logo=dart&logoColor=white" alt="Dart" />
  <img src="https://img.shields.io/badge/Node.js-Backend-339933?style=for-the-badge&logo=nodedotjs&logoColor=white" alt="Node.js" />
  <img src="https://img.shields.io/badge/TypeScript-5-3178C6?style=for-the-badge&logo=typescript&logoColor=white" alt="TypeScript" />
  <img src="https://img.shields.io/badge/Fastify-5-000000?style=for-the-badge&logo=fastify&logoColor=white" alt="Fastify" />
  <img src="https://img.shields.io/badge/MongoDB-Mongoose-47A248?style=for-the-badge&logo=mongodb&logoColor=white" alt="MongoDB" />
  <img src="https://img.shields.io/badge/Next.js-16-000000?style=for-the-badge&logo=nextdotjs&logoColor=white" alt="Next.js" />
  <img src="https://img.shields.io/badge/React-19-61DAFB?style=for-the-badge&logo=react&logoColor=black" alt="React" />
  <img src="https://img.shields.io/badge/Tailwind_CSS-v4-06B6D4?style=for-the-badge&logo=tailwindcss&logoColor=white" alt="Tailwind CSS" />
  <img src="https://img.shields.io/badge/Redux_Toolkit-Admin-764ABC?style=for-the-badge&logo=redux&logoColor=white" alt="Redux Toolkit" />
  <img src="https://img.shields.io/badge/Firebase-FCM-FFCA28?style=for-the-badge&logo=firebase&logoColor=black" alt="Firebase" />
  <img src="https://img.shields.io/badge/ESP32-IoT-E7352C?style=for-the-badge&logo=espressif&logoColor=white" alt="ESP32" />
  <img src="https://img.shields.io/badge/Arduino-PlatformIO-00878F?style=for-the-badge&logo=arduino&logoColor=white" alt="Arduino" />
  <img src="https://img.shields.io/badge/C++-Firmware-00599C?style=for-the-badge&logo=cplusplus&logoColor=white" alt="C++" />
  <img src="https://img.shields.io/badge/Architecture-MVVM%20%2B%20REST%20%2B%20WS-1D4ED8?style=for-the-badge" alt="Architecture" />
</p>

</div>

---

## Overview

**Secure Box** is a full-stack smart parcel locker system designed to keep doorstep deliveries safe. Users unlock their locker directly from the mobile app over a real-time WebSocket connection (protected by Biometrics or a 4-Digit PIN), couriers drop the parcel inside and push the spring-loaded door shut, and the ESP32 door sensor immediately logs and broadcasts the locked status.

---

## Architecture

```mermaid
flowchart TD
    subgraph Web["Web Frontends (Next.js 16)"]
        Landing["Landing Page<br/>(Marketing & Orders)"]
        Admin["Admin Dashboard<br/>(Fleet & Requests)"]
    end

    subgraph Mobile["Mobile Client"]
        Flutter["Flutter MVVM App<br/>(Android APK)"]
    end

    subgraph Backend["Backend Server (Fastify + Node.js)"]
        API["REST API<br/>(Zod + JWT + Argon2id)"]
        WS["Client & Device<br/>WebSocket Hub"]
        Presence["RAM-Authoritative<br/>Presence Service"]
        FCM["Firebase Cloud<br/>Messaging (Push)"]
        DB[("MongoDB<br/>Users / Devices / Logs")]
    end

    subgraph Hardware["Locker Hardware (Customer Premise)"]
        ESP32["ESP32 Controller<br/>(WebSocket + Heartbeat)"]
        Relay["Solenoid Push-to-Lock<br/>(450ms Timed Pulse)"]
        Sensor["Door Reed Sensor<br/>(Open / Closed)"]
        LED["Status LED"]
    end

    Landing -- "HTTPS REST" --> API
    Admin -- "HTTPS REST + WS" --> API
    Flutter -- "HTTPS REST" --> API
    Flutter -- "Bidirectional WS" --> WS

    API --> DB
    WS <--> Presence
    API --> Presence
    Presence --> FCM
    WS <--> ESP32

    ESP32 -- "Timed Pulse + UNLOCK_ACK" --> Relay
    Sensor -- "State Telemetry" --> ESP32
    ESP32 --> LED
```

### Real-Time Unlock & Delivery Flow

1. User completes security check (Biometrics or 4-Digit PIN, if enabled) and slides to unlock in the app.
2. Backend verifies an **active, fresh ESP32 WebSocket socket**, dispatches `UNLOCK`, and waits for the hardware's correlated `UNLOCK_ACK`.
3. ESP32 fires a bounded solenoid pulse (with hardware fail-safe cutoff and cooldown protection) and replies with `UNLOCK_ACK`.
4. Backend logs the unlock, broadcasts confirmation to all stakeholders, and the app displays **`Unlock confirmed.`**
5. Physical door state switches to **`Door is open`** only when the ESP32 reed sensor reports `open` telemetry.
6. Courier places the parcel inside and pushes the door shut (spring-loaded latch); sensor telemetry updates the app to **`Door is closed`** and logs the event.
7. Unexpected physical openings without a preceding authorized unlock are logged and alerted as **`Emergency Unlock`**.

---

## App Screenshots

| Sign In | Sign Up | Lockers Dashboard | Add Locker |
| :---: | :---: | :---: | :---: |
| <img src="./mobile-app/Screenshots/login.jpg" width="200" alt="Sign In" /> | <img src="./mobile-app/Screenshots/signup.jpg" width="200" alt="Sign Up" /> | <img src="./mobile-app/Screenshots/lockers.jpg" width="200" alt="Lockers Dashboard" /> | <img src="./mobile-app/Screenshots/addlocker.jpg" width="200" alt="Add Locker" /> |

| Activity History | Security Settings | Notifications | Edit Profile |
| :---: | :---: | :---: | :---: |
| <img src="./mobile-app/Screenshots/history.jpg" width="200" alt="Activity History" /> | <img src="./mobile-app/Screenshots/Security.jpg" width="200" alt="Security Settings" /> | <img src="./mobile-app/Screenshots/notifications.jpg" width="200" alt="Notifications" /> | <img src="./mobile-app/Screenshots/edit%20profile.jpg" width="200" alt="Edit Profile" /> |

---

## Key Features

### Mobile App (Flutter MVVM)
- **OTP & Password Authentication** — Mobile OTP signup, forgot-password OTP reset, single-flight JWT refresh, and in-app password change.
- **Instant Sub-Second Startup** — Cached Frame-0 dashboard with safe `CONNECTING...` syncing state and resume lifecycle handling.
- **Real-Time Locker Control** — Slide-to-unlock over WebSocket (with HTTP fallback) gated on live hardware `UNLOCK_ACK`.
- **Mutually Exclusive Unlock Security** — Optional **Fingerprint / Face ID** or **4-Digit PIN** (stored in hardware-backed secure storage).
- **Family & Co-Owner Sharing** — Invite-code sharing, role badges (`PRIMARY OWNER` / `CO-OWNER`), slot management, and member revocation.
- **Activity History** — Cursor-paginated logs with full Today view, emergency latch unlock alerts, and lock/unlock deduplication.
- **Push Notifications** — Configurable Firebase Cloud Messaging (FCM) alerts for locker opens and confirmed offline/online events.
- **Profile & Customization** — Custom locker renaming, emoji avatars, profile editing, and interactive About/support links.

### Backend & IoT Fleet
- **RAM-Authoritative Presence Engine** — Single source of truth preventing false online/offline flaps, 2-tick hysteresis, and batched DB projection.
- **ACK-Gated Unlock Safety** — Rejects commands on offline/stale sockets instead of queuing dead requests, with close-code/IP diagnostics.
- **Zero-Trust Security** — Argon2id password hashing, SHA-256 hashed device provisioning keys, Helmet, CORS, rate limiting, and Mongo sanitization.
- **Admin Fleet Management** — Real-time WebSocket status table, device provisioning/key rotation, customer orders, and slot upgrade approvals.

---

## Tech Stack

| Layer | Technologies |
| :--- | :--- |
| **Backend (`backend/`)** | Node.js, TypeScript 5, Fastify 5, MongoDB, Mongoose 8, @fastify/websocket, JWT, Argon2id, Zod, Firebase Admin (FCM), Resend, Pino, Helmet, CORS, Rate Limit |
| **Frontend — Admin (`admin/`)** | Next.js 16, React 19, TypeScript 5, Tailwind CSS v4, Redux Toolkit, Axios, Lucide Icons |
| **Frontend — Landing (`landing/`)** | Next.js 16, React 19, TypeScript 5, Tailwind CSS v4, Lucide Icons |
| **Mobile App (`mobile-app/`)** | Flutter, Dart 3.2+, Provider (MVVM), Dio, web_socket_channel, Firebase Messaging (FCM), flutter_secure_storage, local_auth (Biometrics), Geolocator, Google Fonts, url_launcher |
| **IoT / Firmware (`firmware/`)** | ESP32, Arduino Framework, PlatformIO, C++, ArduinoJson v7, links2004/WebSockets |

---

## Project Structure

```text
Secure_box/
├── backend/                 # Fastify REST API, WebSocket hub & presence engine
│   ├── src/
│   │   ├── controllers/     # Auth, device, slot, admin & IoT controllers
│   │   ├── models/          # Mongoose schemas (User, Device, Log, Orders)
│   │   ├── routes/          # HTTP & WebSocket route definitions
│   │   ├── services/        # Presence authority, WS router, FCM & unlock queue
│   │   ├── middlewares/     # Auth, admin & Zod validation guards
│   │   ├── plugins/         # CORS, Helmet, JWT, rate-limit & cookie plugins
│   │   └── app.ts           # Server bootstrap & WebSocket handlers
│   └── scripts/             # Presence & unlock verification scripts
├── mobile-app/              # Flutter MVVM Android/iOS client
│   ├── lib/
│   │   ├── models/          # Data models (Device, User, Log)
│   │   ├── services/        # API, WebSocket, biometrics, cache & secure storage
│   │   ├── view_models/     # ChangeNotifier state & business logic
│   │   └── views/           # Auth, Home, History, Settings & Glass UI widgets
│   ├── assets/icon/         # App icon assets
│   └── Screenshots/         # Mobile app screenshots
├── admin/                   # Next.js 16 Admin Fleet Dashboard
│   ├── app/                 # App Router pages & layout
│   ├── components/          # Tables, modals & dashboard views
│   ├── hooks/               # Dashboard state & real-time WS hooks
│   └── lib/                 # API & WebSocket clients
├── landing/                 # Next.js 16 Landing Page & Customer Orders
│   ├── app/                 # App Router pages & layout
│   ├── components/          # Hero, waybill auth & order flow UI
│   └── lib/                 # API client helpers
├── firmware/                # ESP32 firmware (PlatformIO)
│   ├── src/                 # WebSocket, HTTP & circuit test sketches
│   └── platformio.ini       # Build environments & library deps
├── Icon/                    # Master SVG brand icon
└── README.md
```

---

## Development Setup

Each Node.js service uses `env-cmd` for strict environment segregation (`.env.dev` for development, `.env.prod` for production).

### Backend
```bash
cd backend
npm install
npm run dev        # Runs with .env.dev
npm run typecheck  # TypeScript check
npm run build      # Builds with .env.prod
```

### Verification Scripts (Backend)
```bash
cd backend
npx tsx scripts/verify-presence.ts   # Presence state machine & feedback-loop tests
npx tsx scripts/verify-unlock.ts     # ACK-gated unlock tests
```

### Admin Dashboard
```bash
cd admin
npm install
npm run dev        # Runs on port 3002 with .env.dev
```

### Landing Page
```bash
cd landing
npm install
npm run dev        # Runs on port 4000 with .env.dev
```

### Mobile App (Flutter)
```bash
cd mobile-app
flutter pub get
flutter run

# Build Release APKs (split per ABI)
flutter build apk --release --split-per-abi
```

---
