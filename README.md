# SSH Deck

SSH Deck is a local Windows desktop console built with Electron, `ssh2`, and `xterm.js` for operating and monitoring multiple remote Linux cloud nodes simultaneously.

Each configured host opens inside its own workspace window with an interactive SSH terminal, an SFTP file explorer, and a live hardware/storage telemetry inspector. Version `1.1.0` adds an integrated Chameleon Cloud Lease Guard (Keystone, Blazar, and Nova APIs) with a visual Host Calendar, native Windows expiry notifications, 1-click/automatic lease extension, instance synchronization, and pre-expiry `tar`-over-SSH local backup automation.

All SSH connections, private key reads, SFTP transfers, OpenStack API calls, and backup archives remain strictly on the local Windows machine over Electron IPC without opening local listening ports or routing credentials through external servers.

## Screenshots

### Fixed Grid View

Non-overlapping multi-node monitoring grid showing live interactive shells (`lsblk`, `free -h`), live hardware/NVMe telemetry, SFTP file browsing with file preview, and per-node lease countdown badges in the sidebar.

![Fixed Grid View](docs/screenshots/01-fixed-grid-light.png)

### Device Telemetry and Session Activity Log

Maximized single-node hardware inspector showing CPU/memory sparklines, block devices (`lsblk` with SSD/NVMe classification), mounted filesystems (`df`), top processes, and the session log drawer.

![Device Telemetry and Session Activity Log](docs/screenshots/02-device-telemetry-light.png)

### Floating Windows and Broadcast Command Bar

Draggable and resizable floating desktop windows with cascade/tile controls and a multi-node broadcast strip to run a single command or `Ctrl+C` across all connected terminals.

![Floating Windows and Broadcast Bar](docs/screenshots/03-floating-light.png)

### Chameleon Cloud Lease Guard and Host Calendar

Integrated CHI@UC Blazar Host Calendar (`storage_nvme` `P3-SSD-001` through `P3-SSD-010`) distinguishing your active/pending leases from other reservations, paired with queue-behind conflict detection, lease extension, Nova instance sync, and local backup settings.

![Chameleon Cloud Host Calendar](docs/screenshots/04-chameleon-host-calendar-light.png)

## Features

- **Dual Workspace Modes (`Fixed Grid` and `Floating`):** Switch between a structured non-overlapping grid (`Auto`, `1C`, `2C`, `3C` columns) and freeform draggable/resizable floating windows (`Tile`, `Cascade`, minimize to bottom dock, maximize/restore).
- **Interactive SSH Terminal (`xterm.js`):** Persistent PTY shell per node via `ssh2` with automatic `ResizeObserver` fitting, quick inspection snippets (`lsblk`, `df -h`, `free -h`, `ip -br a`, `lscpu`), and copy/paste (`Ctrl+Shift+C`, `Ctrl+Shift+V`, or right-click).
- **Multi-Node Broadcast Command:** Send one shell command or `Ctrl+C` interrupt simultaneously to all connected node terminals.
- **SFTP File Explorer:** Browse remote directories (including virtual files under `/proc`), preview text/log files up to 256 KB with binary detection, and download files through the native Windows save dialog.
- **Live Device Telemetry:** Polls connected nodes every 3 seconds over the existing multiplexed SSH connection with zero remote agent installation, reporting RTT latency, CPU utilization, RAM/swap usage, network RX/TX rate, block devices (`lsblk`), mounted filesystems (`df`), and top processes (`ps`).
- **Chameleon Cloud Lease Guard (`v1.1.0`):**
  - Live lease countdown badges on sidebar node cards and a dedicated `Leases` table with queue-behind conflict detection (`QUEUED BEHIND`).
  - Built-in Gantt **Host Calendar** across `storage_nvme` and other node types.
  - Native Windows desktop notifications at 48h, 12h, 3h, and 1h before lease expiry, plus error-state alerts.
  - 1-click lease extension and optional automatic extension inside the 48-hour window when no reservation is queued behind.
  - 1-click Nova instance sync to import active baremetal hostnames and floating IPs into `hosts.json`.
- **Pre-Expiry Auto-Backup (`v1.1.0`):** Streams compressed `.tar.gz` archives of configured remote paths directly over SSH to a local Windows directory on demand (`Backup` / `Backup All Now`) or automatically 2 hours before lease expiry, with `.meta.json` manifests.
- **Dual Theme Support:** Switch between Light Precision and Dark Industrial themes, updating the workspace chrome, `xterm.js` ANSI palette, and Windows native titlebar overlay together.

## Download Prebuilt Releases

Prebuilt standalone Windows executables (`SSH-Deck-<version>-portable.exe`) and SHA256 checksums are published per version on GitHub Releases:

- Latest release: https://github.com/codenameyizzz/ssh-deck/releases/latest
- All versions: https://github.com/codenameyizzz/ssh-deck/releases

Download `SSH-Deck-<version>-portable.exe` and run it directly. No installation step is required.

## Chameleon Cloud API Setup (CHI@UC)

To enable Lease Guard, Host Calendar, Instance Sync, and Pre-Expiry Auto-Backup without storing your account password:

1. Sign in to Chameleon Cloud (`https://chi.uc.chameleoncloud.org`) and select your active project (for example `CHI-231080`).
2. Open **Identity > Application Credentials > Create Application Credential**, assign the **`member`** role, and copy the generated **ID** and **Secret**.
3. In SSH Deck, click **Chameleon > Backup & Settings**, paste the **Application Credential ID** and **Secret**, configure your remote backup paths (for example `/home/cc`) and local backup folder, then click **Test API** and **Save Settings**.

Credentials are stored locally in `chameleon-config.json` (excluded from Git).

## Architecture

| Layer | File | Responsibility |
| :--- | :--- | :--- |
| Main Process | `src/main/main.js` | Window lifecycle, `hosts.json` persistence, native notifications, lease guard scheduler, IPC handlers |
| SSH Engine | `src/main/sshManager.js` | Persistent `ssh2` connections, PTY shell multiplexing, SFTP client, telemetry parser |
| Chameleon Client | `src/main/chameleonClient.js` | OpenStack Keystone v3 auth, Blazar lease and host calendar queries, lease extension, Nova instance sync |
| Backup Manager | `src/main/backupManager.js` | Remote `tar -czf -` streaming over SSH into local `.tar.gz` archives and `.meta.json` manifests |
| Preload Bridge | `src/main/preload.js` | `contextBridge` API surface (`window.sshDeck`) with `contextIsolation: true` |
| Renderer UI | `src/renderer/index.html`, `styles.css`, `app.js` | Workspace window manager (Fixed Grid / Floating), `xterm.js`, SFTP UI, telemetry renderer, Lease Guard panel |

## Running from Source

### Prerequisites

- Windows 10 or Windows 11 (x64)
- Node.js 20 or newer (tested on Node.js 22)

### Setup

1. Clone the repository and install dependencies:

```powershell
git clone https://github.com/codenameyizzz/ssh-deck.git
cd ssh-deck
npm install
```

2. Create your local host inventory from the template (or configure nodes inside the app UI):

```powershell
Copy-Item hosts.example.json hosts.json
```

3. Launch the desktop application:

```powershell
npm start
```

4. Build a standalone portable Windows `.exe` locally:

```powershell
npm run build
```

The executable is written to `dist/SSH-Deck-<version>-portable.exe`.

## Publishing a New Versioned Release

Automated Windows builds are defined in `.github/workflows/release.yml`. To publish a new downloadable version after adding features or fixes:

1. Bump `"version"` in `package.json` (for example `1.2.0`).
2. Commit your changes to `main`.
3. Create and push a matching tag:

```powershell
git tag v1.2.0
git push origin main
git push origin v1.2.0
```

GitHub Actions builds `SSH-Deck-<version>-portable.exe`, generates `SHA256SUMS.txt`, and publishes both assets under the corresponding GitHub Release tag.

## Security Notes

- `hosts.json`, `chameleon-config.json`, `guard-state.json`, `backups/`, `*.log`, `*.pem`, `*.key`, `node_modules/`, and `dist/` are excluded via `.gitignore`.
- SSH authentication, SFTP operations, OpenStack API requests, and local backup writes execute exclusively inside the Electron main process on the local machine.
