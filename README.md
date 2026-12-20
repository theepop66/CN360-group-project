# 📦 CN360-group-project: VisionQC — Agile AI Quality Control HUD

An adaptive, vision-based quality inspection system that lets operators redefine what counts as a "defect" on the fly — no model retraining required. The operator watches the line through a Pico 4 VR headset, types what to look for, and confirms rejects with a controller.

**Status:** ✅ Final submission (presented 14/12/2026)

## 🎬 Demo

| Clip | What it shows |
| :--- | :--- |
| [Operator's view in VR](https://drive.google.com/file/d/1qqpyro7kuWWLdBdcy4iITzJzFRfL5UF8/view?usp=sharing) | Live camera feed, AI bounding boxes, Pass/Reject verdict and controller status in the Pico 4 headset |
| [Control unit test](https://drive.google.com/file/d/1oI4-4dBzFjuFmEEx7u8oWVEu5jAkK9-9/view?usp=sharing) | Conveyor and servo driven by the ESP32 from the controller, without the AI |

## ✨ Key Features

- **Open-vocabulary detection:** type a new target (`"scratch"`, `"hole"`, `"mold"`) and inspect it immediately — no retraining.
- **Human-in-the-Loop:** the operator sees exactly what the AI sees through the VR HUD and confirms every reject with the controller.
- **Fail-Safe:** a model error, timeout or unreadable threshold produces a Reject instead of a Pass, and the belt stops by itself if the controller goes silent.
- **Real-time:** a 1.1-second deadline per item; anything slower is rejected automatically.
- **Modular:** each component does one job and talks through n8n, so the camera or AI model can be swapped without a rebuild.
- **Monitoring:** a ThingsBoard dashboard with an offline journal that replays records after an outage.

## 📖 Overview

Traditional AI-based QC systems require retraining whenever the target defect changes. This project uses an **open-vocabulary detection model** (NVIDIA LocateAnything) driven by a live text prompt. The system combines **Vision AI**, **workflow automation** (n8n), **embedded hardware** (ESP32 + Raspberry Pi) and an **immersive interface** (Pico 4 Web HUD) into one closed-loop inspection pipeline.

---

## 🏗️ System Architecture

```mermaid
flowchart LR
    PI["Raspberry Pi + Camera<br/>MJPEG stream and /capture"]
    N8N["n8n<br/>orchestration"]
    AI["NVIDIA LocateAnything<br/>model-service"]
    HUD["Pico 4 Web HUD<br/>live feed, AI boxes, controls"]
    ESP["ESP32 control unit"]
    ACT["Stepper (conveyor belt)<br/>Servo (reject arm)"]
    TB["ThingsBoard<br/>dashboard"]
    DB[("Supabase")]

    PI -- "1. still frame" --> N8N
    N8N -- "2. image + text prompt" --> AI
    AI -- "3. bounding boxes" --> N8N
    N8N -- "4. boxes + Pass/Reject" --> HUD
    N8N -- "5. record" --> TB
    N8N -- "5. record" --> DB
    PI -. "live video" .-> HUD
    HUD -- "6. operator command over HTTP" --> ESP
    ESP --> ACT

    classDef hw fill:#fde68a,stroke:#b45309,color:#000
    classDef sw fill:#bfdbfe,stroke:#1d4ed8,color:#000
    classDef ui fill:#bbf7d0,stroke:#15803d,color:#000
    class PI,ESP,ACT hw
    class N8N,AI,TB,DB sw
    class HUD ui
```

### Execution Flow

```mermaid
sequenceDiagram
    autonumber
    participant Pi as Raspberry Pi
    participant N as n8n
    participant AI as LocateAnything
    participant H as Pico 4 HUD
    actor Op as Operator
    participant E as ESP32
    participant TB as ThingsBoard

    Pi-->>H: live MJPEG video
    N->>Pi: request still frame (manual or scheduled trigger)
    Pi-->>N: still frame
    N->>AI: frame + text prompt
    AI-->>N: bounding boxes
    N->>N: Defect Coverage gives Pass or Reject
    N-->>H: boxes + verdict
    N-)TB: record result
    Op->>H: reviews the overlay in the headset
    opt Operator agrees with a Reject
        Op->>H: press Grip
        H->>E: POST /servo (sweep)
        E-->>H: accepted, servo returns to rest
    end
    Op->>H: left stick up or down
    H->>E: POST /conveyor (direction, sequence, lease)
```

1. **Raspberry Pi** streams live video to the HUD and serves still frames on `/capture`.
2. **n8n** is triggered manually from the HUD or on a schedule, pulls a frame, adds the current prompt and calls LocateAnything.
3. **LocateAnything** returns bounding boxes `(x1, y1, x2, y2)`.
4. **n8n** decides Pass/Reject from Defect Coverage, pushes boxes and verdict to the HUD, and records the result in ThingsBoard.
5. The **operator** reviews the overlay. To reject, press **Grip**: the HUD calls the ESP32, which sweeps the servo and returns it to rest.
6. The operator drives the belt with the **left stick** (stepper motor, forward/reverse).

---

## 🧭 Design Concepts

| Concept | What it means in this project |
| :--- | :--- |
| **Human-in-the-Loop** | AI repeats the work; the human decides what to inspect and sees what the AI sees. The VR headset acts as a control room. |
| **Fail-Safe** | On error or timeout the item is rejected. Discarding one good item costs less than shipping a defective one. |
| **Real-Time** | Each item has a **1.1 s** deadline from camera to servo. A late answer counts as a reject. |
| **Modular** | Small single-purpose parts linked by n8n. One part can fail or be replaced without rebuilding the rest. |

---

## 🔧 Hardware Implementation

The control unit is built around an **ESP32 DevKit V1** with three outputs: a **stepper motor** (conveyor belt), a **servo** (reject arm) and **red/green LEDs** (signal light).
Firmware: [`360ControlUnit/src/main.cpp`](./360ControlUnit/src/main.cpp) · Schematic (KiCad 10.0): [`controlunit_schematic/`](./controlunit_schematic)

```mermaid
flowchart LR
    CTRL["Pico 4 HUD / controller<br/>HTTP over Wi-Fi"] --> ESP["ESP32 DevKit V1"]
    ESP -- "GPIO 32, 33, 25, 26" --> ULN["ULN2003 driver"]
    ULN --> STEP["Stepper motor"] --> BELT["Conveyor belt"]
    ESP -- "GPIO 18 (PWM)" --> SERVO["Servo SG90"] --> ARM["Reject arm"]
    ESP -- "GPIO 22 + 220 Ω" --> RED["Red LED<br/>Reject"]
    ESP -- "GPIO 23 + 220 Ω" --> GRN["Green LED<br/>Pass"]
    PSU["5 V DC supply"] -.-> ESP
    PSU -.-> ULN
    PSU -.-> SERVO

    classDef mcu fill:#bfdbfe,stroke:#1d4ed8,color:#000
    classDef out fill:#fde68a,stroke:#b45309,color:#000
    classDef pwr fill:#fecaca,stroke:#b91c1c,color:#000
    class ESP mcu
    class ULN,STEP,BELT,SERVO,ARM,RED,GRN out
    class PSU pwr
```

| Signal | GPIO | Direction | Notes |
| :--- | :---: | :--- | :--- |
| Servo signal | 18 | Output (PWM) | ESP32Servo library, rests at `restAngle` |
| Red LED | 22 | Output | Active-high, 220 Ω series resistor |
| Green LED | 23 | Output | Active-high, 220 Ω series resistor |
| Stepper IN1–IN4 | 32, 33, 25, 26 | Output ×4 | 8-phase half-step, 3 ms per step, direction −1 / 0 / +1 |

> **Signal LEDs:** driven only by the automatic verdict path, which is disabled by default. In manual mode they stay off.

| Component | Role |
| :--- | :--- |
| ESP32 DevKit V1 (WROOM-32) | Controller, Wi-Fi, HTTP server |
| Stepper motor + ULN2003 driver | Drives the conveyor belt forward/reverse |
| Micro servo (SG90 or equivalent, 5 V) | Pushes rejected items off the belt |
| Red / Green LED + 220 Ω resistors | Reject / Pass signal light |
| 5 V DC supply (from the Raspberry Pi) | Powers the ESP32, servo and stepper |

Wiring steps: [`controlunit_schematic/schematicbuildguide.md`](./controlunit_schematic/schematicbuildguide.md)

---

## 🧠 Code Logic Design

### Inspection Loop (n8n)

```mermaid
flowchart TD
    T["Trigger<br/>manual from HUD or scheduled<br/>(ESP32 item event: auto path only)"] --> F["Pull frame from Raspberry Pi"]
    F --> M["Call vision model with the current prompt"]
    M --> C["Compute Defect Coverage"]
    C --> D{"Coverage over threshold,<br/>or model error / timeout?"}
    D -- Yes --> R["Verdict: Reject"]
    D -- No --> P["Verdict: Pass"]
    R --> O["Record result"]
    P --> O
    O --> H["Broadcast to HUD and ThingsBoard"]
    O -.-> E["Send verdict to ESP32<br/>(auto path only)"]

    classDef rej fill:#fecaca,stroke:#b91c1c,color:#000
    classDef pas fill:#bbf7d0,stroke:#15803d,color:#000
    class R rej
    class P pas
```

### Decision rule

- The model reports `confidence: 0.0` for every detection, so confidence is **not** used.
- **Defect Coverage** = summed area of returned boxes ÷ frame area.
- Every box is shown on the HUD whatever the verdict.

### Fail-Safe rules

| Situation | Result |
| :--- | :--- |
| Model error, model unreachable, timeout or unreadable threshold | n8n returns **Reject**; the HUD shows it and the operator decides |
| No verdict within `verdictTimeoutMs` (3000 ms, auto path only) | Item rejected (`resolution_reason: verdict_timeout`); a late verdict returns `expired` |
| Verdict for the wrong item or session | Ignored (`wrong_session`, `wrong_item`) |
| Controller stops sending belt commands | Belt stops within 500 ms (lease expires after 1 s) |
| Stale or duplicated belt command | Ignored (sequence and lease must advance) |
| Servo command in auto mode or during a sweep | Refused |
| Wi-Fi drops | Control task keeps running; ESP32 retries every 5 s |
| Control task hangs | Watchdog reset after 5 s |

### Operating modes

The ESP32 boots in **auto** mode, where the belt and servo are locked. Press **X** on the controller to switch to **manual** mode (`POST /mode`). The demo and all documented tests run in manual mode.

```mermaid
stateDiagram-v2
    [*] --> Auto : power on
    Auto --> Manual : X button, POST /mode manual
    Manual --> Auto : POST /mode auto
    note right of Auto
        Belt and servo locked
    end note

    state Manual {
        [*] --> Idle
        Idle --> BeltRunning : left stick up or down
        BeltRunning --> Idle : stick released or no command for 500 ms
        Idle --> ServoOut : Grip, POST /servo sweep
        ServoOut --> ServoHold : 150 ms at 90 degrees
        ServoHold --> ServoReturn : 400 ms
        ServoReturn --> Idle : 150 ms back to 0 degrees
    }
```

| Control | Command | Behaviour |
| :--- | :--- | :--- |
| Conveyor | Left stick up/down → `POST /conveyor` | Moves while commands keep arriving; stops 500 ms after the last one. Each command needs a higher `sequence` and a valid lease. After a stop, the stick must return to neutral before the belt moves again |
| Reject arm | Grip → `POST /servo {sweep:true}` | Servo 0° → 90° (150 ms), hold 400 ms, back to 0° (150 ms). Other commands are refused during the sweep |
| Mode switch | X → `POST /mode` | Refused while a sweep is running |

An automatic path (item sensor trigger, `/verdict`, LEDs, 3 s verdict window) exists in the firmware but is **disabled by default** (`CN360_BENCH_ADMISSION_ENABLED=0`) and is not used in the demo.

### Automatic path state machine (disabled by default)

```mermaid
stateDiagram-v2
    state Decision <<choice>>
    [*] --> Idle
    Idle --> AwaitVerdict : item at station for 30 ms, admission enabled, notify n8n
    AwaitVerdict --> PassSignal : verdict pass
    AwaitVerdict --> Decision : verdict reject or 3 s timeout
    Decision --> RejectSequence : mode is auto
    Decision --> AlertHold : mode is manual
    PassSignal --> Idle : green LED 200 ms
    RejectSequence --> Idle : servo 90 degrees and red LED, about 700 ms
    AlertHold --> Idle : red LED 400 ms, no servo
```

| Parameter | Default |
| :--- | :---: |
| Verdict window (`verdictTimeoutMs`) | 3000 ms |
| Item sensor debounce | 30 ms |
| Servo rest / reject angle | 0° / 90° |
| Reject sequence (out / hold / return) | 150 / 400 / 150 ms |
| Pass signal (green LED) | 200 ms |
| Alert hold (red LED, manual mode) | 400 ms |
| Conveyor command expiry / lease | 500 ms / 1000 ms |
| Stepper step interval | 3 ms (half-step) |

### ESP32 control task

```mermaid
flowchart TD
    A(["Control task, every 1 ms"]) --> B["Reset task watchdog"]
    B --> C["Expire conveyor lease if older than 1 s"]
    C --> D["Step the state machine<br/>(timers, sensor input in auto path)"]
    D --> E["Apply actions: servo and LEDs"]
    E --> F{"Belt direction is 0?"}
    F -- Yes --> G["All stepper coil pins LOW"]
    F -- No --> H["Advance half-step every 3 ms"]
    G --> A
    H --> A
```

### Firmware techniques

- **Dedicated control task (FreeRTOS):** the state machine, stepper stepping and servo run in their own task (`item-control`, pinned to core 1, 1 ms cycle). HTTP handling runs in the main loop, so a slow request or Wi-Fi stall cannot block the belt or servo. A mutex protects the shared state.
- **Non-blocking timing:** all timing uses `millis()` timestamps (servo sweep phases, 3 ms stepper interval, command expiry). The control path never uses `delay()`.
- **Hardware watchdog:** the ESP32 task watchdog (5 s, panic on trigger) resets the board if the control task stops responding.
- **Non-blocking notify:** the n8n webhook call is a small state machine (connect → send → drain) with a timeout and a 2-slot queue. Failures are counted in `notify_failures` and never block control.
- **Item identity:** each boot generates a random 128-bit `controller_session`. A verdict must carry the session and `item_id` of the current item, so stale or duplicated verdicts are ignored.
- **Conveyor lease:** the belt moves only while the controller keeps sending commands. Each command must carry a higher `sequence` and the current `lease` token, and the token is re-randomised (`esp_random`) after every accepted command. Stale or replayed commands are ignored. The belt stops 500 ms after the last command, and the lease expires after 1 s.
- **Neutral-before-move rule:** after any stop, the stick must return to neutral before the belt can move again, which prevents the belt from restarting unexpectedly.
- **Stepper drive:** 8-phase half-step sequence on 4 GPIOs; all coil pins are driven LOW when stopped to avoid heating the motor.
- **Safe state machine:** the servo sweep runs as timed phases. While it runs, other servo commands and mode changes are refused. Servo angles are clamped to 0–180°.
- **Input validation:** every JSON request is type-checked (direction limited to −1/0/1, identity tokens limited to alphanumeric, `_` and `-`, up to 64 characters). Invalid requests get HTTP 400.
- **Separation of logic and hardware:** the state machine (`ControlUnitState`) is plain C++ with the clock passed in and returns abstract actions. `main.cpp` only maps actions to GPIO and servo, so the logic can be tested without hardware.
- **Wi-Fi resilience:** modem sleep disabled to avoid latency spikes, auto-reconnect plus a manual retry every 5 s, static IP.
- **Safe boot state:** all outputs start LOW and the servo starts at its rest angle (0°).

### Communication

The ESP32 runs an HTTP server on port 80 (static IP `172.20.10.5`). CORS is open so the HUD browser can call it directly.

| Endpoint | Method | Purpose |
| :--- | :---: | :--- |
| `/verdict` | POST | `{action: "pass"\|"reject", controller_session, item_id}`. Accepted only for the item currently awaiting a verdict |
| `/mode` | POST | `{mode: "manual"\|"auto"}` |
| `/servo` | POST | `{sweep: true}` or `{angle: n}` (manual) |
| `/conveyor` | POST | `{direction: -1\|0\|1, sequence, lease, controller_session}` |
| `/conveyor/lease` | GET | Issues a new conveyor lease |
| `/status` | GET | State, mode, pass/reject counts, resolution reason, notify failures |
| `/health` | GET | Liveness and uptime |
| `/reject` | POST | Disabled: always answers `item_identity_required` |

Outbound: when an item is detected (auto path), the ESP32 POSTs `{"event":"item_detected","controller_session","item_id","verdict_window_ms"}` to the n8n webhook (`N8N_NOTIFY_URL`).

---

## 🛠️ Tech Stack & Components

### 1. Software & Cloud Services
* **AI & Automation:** NVIDIA LocateAnything API (Vision AI), n8n (locally hosted via Docker or cloud)
* **Monitoring:** ThingsBoard (local dashboard + durable offline journal)
* **Database:** Supabase (PostgreSQL for `inspection_results`, `control_actions`, `prompt_history`, `system_logs`)
* **Languages & Frameworks:** Python (FastAPI/Flask, OpenCV), C++ (Arduino IDE), HTML5/CSS3/JavaScript (WebSockets)

### 2. Hardware Components
* **Vision & Processing:** Raspberry Pi (Model 4 or 5 recommended), Pi Camera Module or USB webcam
* **Control & Actuation:** ESP32, stepper motor + ULN2003, servo motor, signal LEDs, mini conveyor belt, lighting box
* **User Interface:** Pico 4 VR headset

---

## 🧩 Core Modules

### ThingsBoard monitoring

The local supervisor dashboard displays inspection verdicts, defect coverage, processing time, counts, service health and operational alarms. A durable local journal replays monitoring records after ThingsBoard outages. See [`thingsboard/README.md`](./thingsboard/README.md) for startup, the saved-image offline demonstration, integration settings and verification evidence.

### n8n Workflow Orchestration

The orchestration layer is implemented in [`n8n/`](./n8n) as three importable workflows:

| Workflow | Job |
| :--- | :--- |
| **Inspection Loop** | Trigger (manual / scheduled; ESP32 item event in the auto path) → pull a frame from the Pi → call the vision model → decide → record → broadcast to the HUD (and verdict to the ESP32 in the auto path) |
| **Prompt Capture** | Turn the operator's Inspection Target into a Model Instruction, commit it to the model server, and record the change |
| **Health Watchdog** | Report model-server and capture-service outages once per state change |

See [`n8n/README.md`](./n8n/README.md) for import instructions, placeholders and the assumed Supabase schema, and [`CONTEXT.md`](./CONTEXT.md) for the shared vocabulary.

### Edge & Physical Devices
* **Raspberry Pi (Video Stream):** Python + OpenCV server streaming MJPEG video. Exposes a `/capture` endpoint for high-res snapshots.
* **ESP32 (Physical Controller):** Connects via Wi-Fi. Drives the stepper motor (conveyor), the servo (reject arm) and the signal LEDs.
* **Pico 4 (Web HUD):** A `<canvas>` overlay on the live video, with red/green bounding boxes driven by WebSocket data, controller status, and a prompt input box for real-time target updates.

---

## 🧪 Test Results

| Test                             | Result                                                           |
| :------------------------------- | :--------------------------------------------------------------- |
| Model error                      | Item rejected every time (19 fail-safe test cases across n8n and ThingsBoard suites) |
| Model timeout (> 1.1 s)          | Item rejected every time (19 fail-safe test cases; budget guard verified in 253 n8n tests) |
| Average processing time per item | 2.34 s average (15 real model runs on RTX 3060; min 1.52 s, max 3.95 s) |
| ThingsBoard outage and replay    | Events retained and replayed after reconnection (8/8 ThingsBoard tests pass, including outage replay) |
| iPhone 11 USB camera test        | See [evidence](docs/evidence/iphone11-windows-usb-2026-11-23.md) |

---

## 🚀 Setup

Use **Node.js 20+**, **Git**, and **PowerShell 7.2+** on the Windows PC.
Connect the PC, ESP32, PICO and optional phone to the same Wi-Fi network.

### 1. Clone the project

```powershell
git clone https://github.com/theepop66/CN360-group-project.git
cd CN360-group-project
```

Run the following commands from this repository root. The HUD server needs no
`npm install`. If the ESP32 has not been configured yet, follow the
[ESP32 firmware and wiring steps](./docs/PICO_SETUP.md#3-prepare-the-esp32-and-wiring)
before continuing.

### 2. Find the PC address and prepare HTTPS

```powershell
ipconfig
.\pico-webapp\tools\setup-vr-https.ps1 -IpAddress 172.20.10.3
```

Replace `172.20.10.3` with the PC's Wi-Fi IPv4 address. Generate the certificate
once; reuse a matching, unexpired certificate. The script refuses to overwrite
an existing pair. Review certificate trust on each device.

### 3. Start the PICO HUD and ESP32 connection

```powershell
.\START-PICO-VR.cmd
```

The default ESP32 address is `172.20.10.5`. For another board address:

```powershell
.\START-PICO-VR.cmd http://192.168.1.50
```

Keep the terminal open. Wait for the HTTPS and ESP32 status checks to report
`[OK]`. If the terminal is already inside `pico-webapp`, use
`..\START-PICO-VR.cmd` instead. Press Ctrl+C to stop the server.

### 4. Open the correct page on each device

| Device / purpose | URL to open |
| --- | --- |
| PICO Browser: VR and controller controls | `https://***.**.**.*:****/?xrdebug=1` |
| Optional phone browser: WebRTC camera sender | `https://***.**.**.*:****/phone-webrtc.html` |
| PICO Browser: receive the phone's WebRTC video | `https://***.**.**.*:****/?camera=webrtc&xrdebug=1` |

Replace the PC IP in every URL. On PICO, review the local certificate, open the
HUD and select **VR cinema**. Press **X** and wait for Manual confirmation.
Use the **left stick up/down** for conveyor forward/reverse; release to stop.
Press either **side Grip** for a servo Sweep. On the optional phone sender,
tap **Start**, allow camera access and keep the page visible.

For the full installation, phone pairing and remote zoom, optional AI services,
all controller buttons and troubleshooting, see the
[complete English setup guide](./docs/PICO_SETUP.md).

### iPhone camera over USB (Windows)

Connect an iPhone with a data-capable Lightning or USB-C cable and enable Personal Hotspot. From a normal Windows terminal at the repository root, run `START-IPHONE-USB.cmd`. The launcher prints the current USB address, certificate setup and pairing code. Open `http://localhost:8082/usb-bench` on the PC.

See the [Windows USB camera guide](docs/testing/iphone11-windows-usb.md) and [iPhone 11 hardware test results](docs/evidence/iphone11-windows-usb-2026-11-23.md). The camera-only bench keeps actuator and AI services disconnected.

### Configuration

Create `360ControlUnit/src/secrets.h` (do not commit it; add it to `.gitignore` and commit a `secrets.h.example`):

```cpp
#define WIFI_SSID "..."
#define WIFI_PASSWORD "..."
#define N8N_NOTIFY_URL "http://<n8n-host>:5678/webhook/<path>"
#define N8N_NOTIFY_TIMEOUT_MS 2000
```

Build flag `CN360_BENCH_ADMISSION_ENABLED=1` enables automatic item admission (default `0`).

---

## 📁 Repository Structure

```text
CN360-group-project/
├── 360ControlUnit/            ESP32 firmware (HTTP server, state machine, stepper/servo control)
├── controlunit_schematic/     KiCad schematic and build guide for the control unit
├── raspberry-pi-streaming/    Raspberry Pi MJPEG stream and /capture endpoint
├── model-service/             Vision model server (NVIDIA LocateAnything)
├── n8n/                       Importable workflows: Inspection Loop, Prompt Capture, Health Watchdog
├── pico-webapp/               Pico 4 Web HUD and HTTPS server
├── thingsboard/               Monitoring dashboard and offline journal
├── supabase/                  Database migrations
├── test-assets/
│   └── product-defects/       Sample defect images for static-picture tests
├── docs/                      Setup guide, test guides and evidence
├── CN360-RUNTIME-HUD.mjs      Runtime entry script for the HUD [confirm]
├── START-PICO-VR.cmd          Launcher: HUD server + ESP32 connection check
├── START-IPHONE-USB.cmd       Launcher: iPhone USB camera bench (Windows)
├── CONTEXT.md                 Shared vocabulary
├── package.json               Node.js scripts
└── README.md
```

---

## 🩹 Troubleshooting

| Problem | What to check |
| :--- | :--- |
| ESP32 status is not `[OK]` | Same Wi-Fi network, correct ESP32 IP passed to `START-PICO-VR.cmd` |
| HUD will not open on PICO | Certificate generated for the current PC IP and trusted on the headset |
| No camera image | Raspberry Pi stream is running; for phone mode, the sender page is open and visible |
| Board resets when the servo moves | The 5 V supply cannot deliver enough current; use a separate supply or add a capacitor near the servo |

More in the [complete setup guide](./docs/PICO_SETUP.md).

## ⚠️ Limitations & Future Work

- The model returns `confidence: 0.0`, so the decision relies on Defect Coverage, which depends on the threshold being tuned per target.
- The demo runs in manual mode: the operator confirms every reject. Automatic admission (item detection, verdict window, signal LEDs) is implemented but disabled and not validated on the bench.
- The ESP32 API has open CORS and no authentication; use a trusted LAN only.
- Wi-Fi and static IP are compiled in; changing networks needs a rebuild.
- Manual sweeps are not counted by the ESP32 (`reject_count`); statistics come from n8n and ThingsBoard.

---

## 🗓️ Project Planning & Timeline (12-Week Sprint)

### Team Responsibility

| Member | Primary Responsibility | Supporting Responsibility |
| :---: | :--- | :--- |
| **Theepop Rattanasubsiri / 6710685014** | Project management, system architecture, and integration | Requirements, risk tracking, system testing, documentation, and presentation coordination |
| **Theepop Rattanasubsiri / 6710685014** | AI service and n8n workflow | LocateAnything API, routing logic, prompt management, and workflow error handling |
| **Krittin Dansai / 6610685031** | Raspberry Pi vision and streaming | Camera setup, MJPEG streaming, image capture, preprocessing, and edge-to-server communication |
| **Chutikan Keedkam / 6610625011** | ESP32 and mechanical hardware | Stepper and servo control, reject mechanism, conveyor assembly, and hardware safety |
| **Panita Chanowit / 6710525012** | Pico 4 Web HUD and data visualization | Web UI, WebSocket communication, bounding-box overlay, controls, and usability testing |
| **Ratchanon Moungwichean / 6610685304** | Detection relay, database, and n8n integration | Pi-to-n8n frame push, Supabase schema, relay token setup, contract tests, and documentation |

### 📌 Project Milestones & Documents

| Iteration | Topic | Documents & Slides | Presented |
| :---: | :--- | :--- | :---: |
| **1** | Concept Paper | [📄 Concept Paper](https://drive.google.com/file/d/1IjBoO7uXjnm1u_8YWbMDVTaaAnag4DLB/view?usp=sharing) · [📊 Slides](https://drive.google.com/file/d/1H9cFgqOz8-Zfk-Ge3Tp7ApVg4Z3ssXk0/view?usp=sharing) | 10/08/2026 |
| **2** | Progress report 2 | [📊 Slides](https://drive.google.com/file/d/1-ZjyCF88wG0FfLqqc9nYgaaWYSksHTM0/view?usp=sharing) | 23/08/2026 |
| **3** | Progress report 3 | [📊 Slides](https://canva.link/20q62wippspnf5c) | 13/09/2026 |
| **4** | Progress report 4 | [📊 Slides](https://canva.link/lnwc67bio9i9n3j) | 26/10/2026 |
| **5** | Progress report 5 | [📊 Slides](https://canva.link/77dzm3v1boi370s) | 16/11/2026 |
| **6** | Final | [📄 Guide Paper](https://drive.google.com/file/d/1mRqxwxvjMTab_JGkvGrbeKIUbltOeXCP/view?usp=sharing) · [📊 Slides](https://canva.link/d0jn07rutlvtyid) | 14/12/2026 |

---

## 📜 License & Acknowledgments

- **License:** Academic project
- Course CN360 - DIGITAL AND MICROCONTROLLER SYSTEM DEVELOPMENT - Computer Engineering, Thammasat University
- Vision model: NVIDIA LocateAnything
