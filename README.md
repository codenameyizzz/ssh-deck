# SSH Deck

SSH Deck is a local Windows desktop console built with Electron, `ssh2`, and `xterm.js` for monitoring and operating multiple remote Linux cloud nodes simultaneously.

Each configured host opens inside its own workspace window containing an interactive SSH terminal, an SFTP file browser, and a live hardware/storage telemetry inspector. All SSH connections, private key reads, SFTP transfers, and PTY streams stay strictly on the local machine over Electron IPC without opening local network ports or routing credentials through external servers.

## Screenshots

### Fixed Grid View (Dark Industrial Theme)

Non-overlapping multi-node grid showing live interactive shells (`lsblk`, `free -h`), hardware/storage telemetry, and SFTP file browsing side by side.

![Fixed Grid Dark View](docs/screenshots/01-fixed-grid-dark.png)

### Device Telemetry and Session Activity Log

Expanded single-node inspector displaying CPU/memory sparklines, block devices (`lsblk` with SSD/NVMe classification), mounted filesystems (`df`), top processes, and the session log drawer.

![Device Telemetry and Session Log](docs/screenshots/02-device-telemetry-dark.png)

### Floating Windows and Broadcast Bar (Light Theme)

Freeform draggable and resizable floating windows with cascade/tile controls, multi-node broadcast command strip, and high-contrast light theme.

![Floating Windows Light Theme](docs/screenshots/03-floating-light.png)

## Features

- **Dual Workspace Modes (`Fixed Grid` and `Floating`):** Switch between a structured non-overlapping grid (`Auto`, `1C`, `2C`, `3C` columns) and freeform draggable/resizable floating windows (`Tile`, `Cascade`, minimize to bottom dock, maximize/restore).
- **Interactive SSH Terminal (`xterm.js`):** Persistent PTY shell per node via `ssh2` with automatic `ResizeObserver` terminal fitting, quick inspection snippets (`lsblk`, `df -h`, `free -h`, `ip -br a`, `lscpu`), and copy/paste (`Ctrl+Shift+C`, `Ctrl+Shift+V`, or right-click).
- **Multi-Node Broadcast Command:** Send a single shell command or `Ctrl+C` interrupt simultaneously to all currently connected node terminals.
- **SFTP File Explorer:** Navigate remote directories (including virtual files under `/proc`), preview text and log files up to 256 KB with binary detection, and download files through the native Windows save dialog.
- **Live Device Telemetry:** Polls connected nodes over the existing multiplexed SSH connection every 3 seconds without extra remote agents, reporting latency (RTT), CPU utilization, RAM/swap usage, network RX/TX rate, block devices (`lsblk`), mounted filesystems (`df`), and top processes (`ps`).
- **Dual Theme Support:** Switch between Dark Industrial and Light Precision themes, updating the UI, `xterm.js` ANSI palette, and Windows native titlebar overlay together.
- **Local Inventory and Logging:** Manage hosts via the `+ Node` and `Edit` dialogs (persisted to `hosts.json`) and review timestamped connection events in the session log drawer and `ssh-login-history.log`.

## Download Prebuilt Releases

Prebuilt standalone Windows executables (`SSH-Deck-<version>-portable.exe`) and SHA256 checksums are published per version on GitHub Releases:

- Latest release: https://github.com/codenameyizzz/ssh-deck/releases/latest
- All versions: https://github.com/codenameyizzz/ssh-deck/releases

Download `SSH-Deck-<version>-portable.exe` and run it directly. No installation step is required.

## Architecture

| Layer | File | Responsibility |
| :--- | :--- | :--- |
| Main Process | `src/main/main.js` | Window lifecycle, `hosts.json` persistence, native file dialogs, IPC handlers |
| SSH Engine | `src/main/sshManager.js` | Persistent `ssh2` connections, PTY shell multiplexing, SFTP client, telemetry parser |
| Preload Bridge | `src/main/preload.js` | `contextBridge` API surface (`window.sshDeck`) with `contextIsolation: true` |
| Renderer UI | `src/renderer/index.html`, `styles.css`, `app.js` | Workspace window manager (Fixed Grid / Floating), `xterm.js`, SFTP UI, telemetry renderer |

## Running from Source

### Prerequisites

- Windows 10 or Windows 11 (x64)
- Node.js 20 or newer (tested on Node.js 22)

### Setup

1. Clone the repository:

```powershell
git clone https://github.com/codenameyizzz/ssh-deck.git
cd ssh-deck
```

2. Install dependencies:

```powershell
npm install
```

3. Create your local host inventory from the example template:

```powershell
Copy-Item hosts.example.json hosts.json
```

Edit `hosts.json` with your node hostnames, IP addresses, usernames, and local private key paths (or add/edit nodes directly inside the application UI):

```json
[
  {
    "id": "node-001",
    "name": "node-001-example",
    "host": "203.0.113.11",
    "port": 22,
    "username": "cc",
    "privateKeyPath": "C:\\path\\to\\your-key.pem",
    "group": "cluster"
  }
]
```

4. Launch the desktop application:

```powershell
npm start
```

5. Build a standalone portable Windows `.exe` locally:

```powershell
npm run build
```

The executable is written to `dist/SSH-Deck-<version>-portable.exe`.

## Publishing a New Versioned Release

Automated release builds are configured in `.github/workflows/release.yml`. To publish a new downloadable executable after adding features or fixes:

1. Bump `"version"` in `package.json` (for example `1.1.0`).
2. Commit the changes to `main`.
3. Create and push a matching version tag:

```powershell
git tag v1.1.0
git push origin main
git push origin v1.1.0
```

GitHub Actions builds the Windows portable `.exe`, generates `SHA256SUMS.txt`, and publishes both assets under the corresponding GitHub Release tag.

## Security Notes

- `hosts.json`, `*.log`, `*.pem`, `*.key`, `node_modules/`, and `dist/` are excluded via `.gitignore` so private keys, local inventories, and session logs are not committed to Git.
- SSH authentication and SFTP operations run exclusively inside the Electron main process on the local computer.
