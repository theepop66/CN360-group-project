# 📦 CN360-group-project: VisionQC — Agile AI Quality Control HUD

An adaptive, vision-based quality inspection system that lets operators redefine what counts as a "defect" on the fly — no model retraining required. The operator watches the line through a Pico 4 VR headset, types what to look for, and confirms rejects with a controller.

**Status:** ✅ Final submission (presented 14/12/2026)

## 🎬 Demo

| Clip | What it shows |
| :--- | :--- |
| [FILL: link] System overview | Conveyor → camera → n8n → AI → servo reject → ThingsBoard, running on the real line |
| [FILL: link] Operator's view in VR | Live camera feed, AI bounding boxes, Pass/Reject verdict and controller status in the Pico 4 headset |
| [FILL: link] Control unit test | Conveyor, servo and signal light driven by the ESP32 without the AI |

[FILL: add 1–2 screenshots or a GIF of the HUD and the physical conveyor here]

## ✨ Key Features

- **Open-vocabulary detection:** type a new target (`"scratch"`, `"hole"`, `"mold"`) and inspect it immediately — no retraining.
- **Human-in-the-Loop:** the operator sees exactly what the AI sees through the VR HUD and confirms rejects.
- **Fail-Safe:** a timeout, error or unreadable threshold rejects the item instead of passing it.
- **Real-time:** a 1.1-second deadline per item; anything slower is rejected automatically.
- **Modular:** each component does one job and talks through n8n, so the camera or AI model can be swapped without a rebuild.
- **Monitoring:** a ThingsBoard dashboard with an offline journal that replays records after an outage.

## 📖 Overview

Traditional AI-based QC systems require retraining whenever the target defect changes. This project uses an **open-vocabulary detection model** (NVIDIA LocateAnything) driven by a live text prompt. The system combines **Vision AI**, **workflow automation** (n8n), **embedded hardware** (ESP32 + Raspberry Pi) and an **immersive interface** (Pico 4 Web HUD) into one closed-loop inspection pipeline.

---

## 🏗️ System Architecture

> **Data Flow Diagram**
> ```text
> [ Raspberry Pi + Camera ] --(1. image/video)--> [ n8n Server ] --(2. API request)--> [ NVIDIA LocateAnything ]
>                                                         |                                      |
>                                               (4. trigger / send data)               (3. bounding box data)
>                                                         v                                      v
>                                                [ ESP32 Actuator ]                    [ Pico 4 Web HUD ]
>                                             (reject item / alert)                (live feed + AI box + controls)
>                                                         |
>                                                         v
>                                                [ ThingsBoard dashboard ]
> ```

**Execution Flow:**
1. **Raspberry Pi** streams live video to the Pico 4 Web HUD and captures a still frame, sending it to n8n on trigger (signal or timed interval).
2. **n8n** receives the image, pulls the current text prompt (set from the HUD) and forwards both to LocateAnything.
3. **NVIDIA LocateAnything** returns bounding box coordinates `(x1, y1, x2, y2)` of the detected defect.
4. **n8n routing**:
   * **Defect Found:** sends a verdict to the **ESP32** to trigger the reject mechanism.
   * **UI Update:** pushes the bounding boxes to the **Pico 4 Web HUD** to draw a live overlay.
   * **Monitoring:** records the result and sends it to **ThingsBoard**.
5. **ESP32** drives the physical response (servo, relay, signal light) and reads the controller input.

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

The control unit is built around an **ESP32 DevKit V1**. Firmware: [`360ControlUnit/src/main.cpp`](./360ControlUnit/src/main.cpp). Schematic (KiCad 10.0): [`controlunit_schematic/`](./controlunit_schematic).

### Block diagram

```text
                          +5V DC (J3, 2 A) ──► servo, buzzer, ESP32 VIN
                                                (3.3 V from the DevKit regulator)

 IR sensor (J1) ──GPIO 4──►┐
                           │
                         ESP32 ──GPIO 18──► Servo (J2)       → reject arm
                           │   ──GPIO 21──► R3 → Q1 → Buzzer → reject alert
                           │   ──GPIO 22──► R1 → Red LED     → reject
                           └─► ──GPIO 23──► R2 → Green LED   → pass
```

### Pin mapping

| Signal | GPIO | Direction | Notes |
| :--- | :---: | :--- | :--- |
| IR sensor output | 4 | Input | NPN open-collector, `INPUT_PULLUP`, active LOW |
| Servo signal | 18 | Output (PWM) | ESP32Servo library, 50 Hz |
| Buzzer | 21 | Output | Active-high, driven through NPN Q1 (BC547 / 2N2222) |
| Red LED | 22 | Output | Active-high, 220 Ω series resistor |
| Green LED | 23 | Output | Active-high, 220 Ω series resistor |

### Main components

| Ref | Component | Role |
| :--- | :--- | :--- |
| U1 | ESP32 DevKit V1 (WROOM-32) | Central controller, Wi-Fi |
| J1 | IR photoelectric sensor (e.g. E18-D80NK) | Detects an item at the inspection point |
| J2 | Micro servo (SG90 or equivalent, 5 V) | Pushes rejected items off the belt |
| D1 / D2 | Red / Green LED | Reject / Pass signal light |
| Q1 + R3 | NPN transistor + 1 kΩ | Drives the buzzer |
| J3 | 5 V DC screw terminal (2 A minimum) | Power input |
| C1 / C2 | 100 nF / 10 µF | 3.3 V decoupling / 5 V bulk |

The IR sensor can be powered from 3.3 V if it supports it. The E18-D80NK is 5 V only.

Full wiring steps and BOM: [`controlunit_schematic/schematicbuildguide.md`](./controlunit_schematic/schematicbuildguide.md)

## 🧠 Code Logic Design

### Inspection Loop (n8n)

```text
Trigger (ESP32 item event / manual / scheduled)
  → pull frame from Raspberry Pi
  → call vision model with the current prompt
  → compute Defect Coverage
  → decide Pass / Reject
  → send verdict to ESP32
  → record result
  → broadcast to HUD and ThingsBoard
```

### Decision rule

- The model reports `confidence: 0.0` for every detection, so confidence is **not** used.
- **Defect Coverage** = summed area of returned boxes ÷ frame area. Reject if coverage ≥ **[FILL: threshold]**.
- Every box is shown on the HUD whatever the verdict.

### Fail-Safe rules

| Situation | Result |
| :--- | :--- |
| No verdict within 1.1 s | Reject |
| Model error or model server unreachable | Reject |
| Threshold unreadable | Reject |
| [FILL: ESP32 loses connection] | [FILL: behaviour] |

### ESP32 firmware flow

```text
loop:
  read controller input / incoming verdict
  if an item is waiting for a decision:
      if verdict arrives within the deadline:
          Pass   → let the item continue
          Reject → servo sweep, then return to home position
      else:
          Reject (fail-safe)
  update signal light
```

**Command priority:** [FILL: manual controller vs. automatic verdict — which wins]

**Firmware techniques:** [FILL: e.g. non-blocking timing with `millis()`, debounce, connection watchdog — keep only what the code really does]

**Communication:** [FILL: HTTP / WebSocket / MQTT between n8n, HUD and ESP32]

---

## 🛠️ Tech Stack & Components

### 1. Software & Cloud Services
* **AI & Automation:** NVIDIA LocateAnything API (Vision AI), n8n (locally hosted via Docker or cloud)
* **Monitoring:** ThingsBoard (local dashboard + durable offline journal)
* **Database:** Supabase (PostgreSQL for `inspection_results`, `control_actions`, `prompt_history`, `system_logs`) — [FILL: confirm whether Supabase is used in the final build, or is optional alongside ThingsBoard]
* **Languages & Frameworks:** Python (FastAPI/Flask, OpenCV), C++ (Arduino IDE), HTML5/CSS3/JavaScript (WebSockets)

### 2. Hardware Components
* **Vision & Processing:** Raspberry Pi (Model 4 or 5 recommended), Pi Camera Module or USB webcam
* **Control & Actuation:** ESP32, servo motor, relay, signal LED, mini conveyor belt, lighting box [FILL: remove or keep IR sensor / solenoid to match the real build]
* **User Interface:** Pico 4 VR headset

---

## 🧩 Core Modules

### ThingsBoard monitoring

The local supervisor dashboard displays inspection verdicts, defect coverage, processing time, counts, service health and operational alarms. A durable local journal replays monitoring records after ThingsBoard outages. See [`thingsboard/README.md`](./thingsboard/README.md) for startup, the saved-image offline demonstration, integration settings and verification evidence.

### n8n Workflow Orchestration

The orchestration layer is implemented in [`n8n/`](./n8n) as three importable workflows:

| Workflow | Job |
| :--- | :--- |
| **Inspection Loop** | Trigger (ESP32 item event / manual / scheduled) → pull a frame from the Pi → call the vision model → decide → verdict to the ESP32 → record → broadcast to the HUD |
| **Prompt Capture** | Turn the operator's Inspection Target into a Model Instruction, commit it to the model server, and record the change |
| **Health Watchdog** | Report model-server and capture-service outages once per state change |

See [`n8n/README.md`](./n8n/README.md) for import instructions, placeholders and the assumed Supabase schema, and [`CONTEXT.md`](./CONTEXT.md) for the shared vocabulary.

### Edge & Physical Devices
* **Raspberry Pi (Video Stream):** Python + OpenCV server streaming MJPEG video. Exposes a `/capture` endpoint for high-res snapshots.
* **ESP32 (Physical Controller):** Connects via Wi-Fi. Drives the servo, relay and signal light for the reject mechanism.
* **Pico 4 (Web HUD):** A `<canvas>` overlay on the live video, with red/green bounding boxes driven by WebSocket data, controller status, and a prompt input box for real-time target updates.

---

## 🧪 Test Results

| Test | Result |
| :--- | :--- |
| Model error | Item rejected every time ([FILL: number of runs]) |
| Model timeout (> 1.1 s) | Item rejected every time ([FILL: number of runs]) |
| Average processing time per item | [FILL: seconds] |
| ThingsBoard outage and replay | [FILL: result] |
| iPhone 11 USB camera test | See [evidence](docs/evidence/iphone11-windows-usb-2026-11-23.md) |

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

Copy `.env.example` to `.env` and set: [FILL: LocateAnything API key, n8n webhook URL, ESP32 address, ThingsBoard token — list the real variable names]. Never commit real keys or tokens.

---

## 📁 Repository Structure

```text
pico-webapp/            Web HUD and server
n8n/                    Three importable workflows
thingsboard/            Dashboard and offline journal
controlunit_schematic/  Wiring and build guide
docs/                   Setup guide, test guides and evidence
```

[FILL: adjust to match the real folders]

---

## 🩹 Troubleshooting

| Problem | What to check |
| :--- | :--- |
| ESP32 status is not `[OK]` | Same Wi-Fi network, correct ESP32 IP passed to `START-PICO-VR.cmd` |
| HUD will not open on PICO | Certificate generated for the current PC IP and trusted on the headset |
| No camera image | Raspberry Pi stream is running; for phone mode, the sender page is open and visible |

More in the [complete setup guide](./docs/PICO_SETUP.md).

## ⚠️ Limitations & Future Work

- The model returns `confidence: 0.0`, so the decision relies on Defect Coverage, which depends on the threshold being tuned per target.
- [FILL: other limitations, e.g. lighting sensitivity, belt speed, single-item processing]
- [FILL: future work, e.g. multi-item tracking, calibrated confidence, more actuators]

---

## 🗓️ Project Planning & Timeline (12-Week Sprint)

### Team Responsibility

| Member | Primary Responsibility | Supporting Responsibility |
| :---: | :--- | :--- |
| **[Theepop Rattanasubsiri / 6710685014]** | Project management, system architecture, and integration | Requirements, risk tracking, system testing, documentation, and presentation coordination |
| **[FILL: name / ID]** | AI service and n8n workflow | LocateAnything API, routing logic, prompt management, and workflow error handling |
| **[FILL: name / ID]** | Raspberry Pi vision and streaming | Camera setup, MJPEG streaming, image capture, preprocessing, and edge-to-server communication |
| **[Chutikan Keedkam / 6610625011]** | ESP32 and mechanical hardware | Sensor input, actuator control, reject mechanism, conveyor assembly, and hardware safety |
| **[FILL: name / ID]** | Pico 4 Web HUD and data visualization | Web UI, WebSocket communication, bounding-box overlay, controls, and usability testing |

### 📌 Project Milestones & Documents

| Iteration | Topic | Documents & Slides | Presented |
| :---: | :--- | :--- | :---: |
| **1** | Concept Paper | [📄 Concept Paper](https://drive.google.com/file/d/1IjBoO7uXjnm1u_8YWbMDVTaaAnag4DLB/view?usp=sharing) · [📊 Slides](https://drive.google.com/file/d/1H9cFgqOz8-Zfk-Ge3Tp7ApVg4Z3ssXk0/view?usp=sharing) | 10/08/2026 |
| **2** | Progress report 2 | [📊 Slides](https://drive.google.com/file/d/1-ZjyCF88wG0FfLqqc9nYgaaWYSksHTM0/view?usp=sharing) | 23/08/2026 |
| **3** | Progress report 3 | [📊 Slides](https://canva.link/20q62wippspnf5c) | 13/09/2026 |
| **4** | Progress report 4 | [📊 Slides](https://canva.link/lnwc67bio9i9n3j) | 26/10/2026 |
| **5** | Progress report 5 | [📊 Slides](https://canva.link/77dzm3v1boi370s) | 16/11/2026 |
| **6** | Final | [📄 Guide Paper](https://drive.google.com/file/d/1GIWvfzty467WsSKTdA5Jbn_dT7B9Iw72/view?usp=sharing) · [📊 Slides](https://canva.link/d0jn07rutlvtyid) | 14/12/2026 |

---

## 📜 License & Acknowledgments

- **License:** [Academic project]
- Course CN360 - DIGITAL AND MICROCONTROLLER SYSTEM DEVELOPMENT [Computer Engineering, Thammasat University]
- Vision model: NVIDIA LocateAnything