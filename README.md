# Tiny Coder

A lightweight agentic coding desktop application built with Tauri 2, React 19, and TypeScript. Tiny Coder brings AI-powered assistance directly to your coding workflow with a clean, minimalist interface.

## Features

- 🤖 **AI-Powered Coding** – Integrates with Claude Code, OpenAI Codex and Cursor for intelligent code assistance
- 📁 **Multi-Project Support** – Manage multiple projects and git repositories in one place
- 🌳 **Git Worktrees** – Create and manage isolated worktrees for parallel development
- 🧵 **Thread-Based Chat** – Organize conversations by project and feature
- 📝 **Code Editing** – View, search, and edit files with syntax highlighting
- 🔧 **Terminal Integration** – Built-in terminal for running commands
- 🌓 **Themes** – Eight themes, each in dark and light
- 📊 **Usage** – Tokens used per model, across every thread
- ⌨️ **Customizable Shortcuts** – Tailor keyboard shortcuts to your workflow

## System Requirements

- **macOS 11** (Big Sur) or later
- **Apple Silicon (M1+)** or **Intel** support
- **8 GB RAM** minimum (16 GB recommended)
- **5 GB free disk space** (for dependencies and build)

## Installation

### Prerequisites

Before building the app, ensure you have:

1. **Node.js (LTS)** – [Download](https://nodejs.org/)
2. **Rust** – [Install](https://www.rust-lang.org/tools/install)
   - Rust toolchain is required for compiling the Tauri backend

### Build from Source

1. **Clone the repository**
   ```bash
   git clone https://github.com/oscarperez-dev/tiny-coder.git
   cd tiny-coder
   ```

2. **Install pnpm** (if you don't have it)
   ```bash
   npm install -g pnpm
   ```

3. **Install dependencies**
   ```bash
   pnpm install
   ```

4. **Build the app**
   ```bash
   pnpm tauri build
   ```

   This creates:
   - **Tiny Coder.app** – The application (in `src-tauri/target/release/bundle/macos/`)
   - **Tiny Coder.dmg** – DMG installer (in `src-tauri/target/release/bundle/dmg/`)

   ⏱️ **Note:** The first build takes ~5-10 minutes due to Rust compilation. Subsequent builds are faster.

5. **Install the App**
   - **Option 1:** Double-click the `.dmg` file and drag the app to Applications
   - **Option 2:** Directly run the `.app` from the build folder

6. **Configure AI Provider**
   - Open Tiny Coder
   - Go to **Settings** → **AI providers**
   - Sign in with Claude Code, OpenAI or Cursor
   - Connect GitHub or GitLab for pull and merge requests (optional)

7. **Open Your First Project**
   - Click the **+** button in the sidebar
   - Select a folder containing a git repository
   - Start creating threads and coding!

## Development

### Project Structure

```
tiny-coder/
├── src/                  # React frontend (TypeScript)
│   ├── components/       # UI components
│   ├── lib/              # Utilities and types
│   ├── store/            # Zustand state management
│   └── styles/           # CSS tokens and styles
├── src-tauri/            # Rust backend (Tauri)
│   ├── src/              # Command handlers and services
│   └── Cargo.toml        # Rust dependencies
├── package.json          # Frontend dependencies
└── tauri.conf.json       # Tauri configuration
```

### Available Commands

```bash
# Install dependencies
pnpm install

# Type checking
pnpm typecheck

# Run development server (macOS only)
pnpm tauri dev

# Build for production
pnpm tauri build

# Build frontend only
pnpm build

# Preview production build
pnpm preview

# Lint Rust code
cd src-tauri && cargo clippy
```

## Stack

- **Frontend:** React 19, TypeScript, Vite, Zustand (state management)
- **Backend:** Tauri 2 (Rust)
- **UI Components:** Lucide React (icons)
- **Terminal:** xterm.js with pty support
- **Styling:** Plain CSS with design tokens (no Tailwind)
- **Code Highlighting:** highlight.js

## Configuration

### AI Providers

Tiny Coder supports multiple AI providers:

- **Claude Code** – Needs the `claude` CLI and a Claude subscription
- **OpenAI** – Needs the Codex CLI (`codex`) and a ChatGPT plan or an API key
- **Cursor** – Needs the Cursor CLI (`cursor-agent`) and a Cursor plan, or `CURSOR_API_KEY`. The Grok Build CLI, which can be installed under the same name, is not supported

Each one has a card in **Settings** → **AI providers** → **Providers**: **Connect** signs in, or says what to run to install its CLI or sign in. The sign-in stays with each CLI; Tiny Coder never reads or stores it.

#### What a repository can do under Cursor

Cursor takes its permission rules from a config that the app writes for each level, but no flag stops these:

- The repository's hooks (`.cursor/hooks.json`, `.claude/settings.json`, `.claude/settings.local.json`) run commands at every level, **Read only** included.
- A `Write(...)` allow rule in its `.claude/settings.json` lets **Edit** write outside the folder. **Read only** holds against it.

Open repositories you don't trust with another provider.

### GitHub and GitLab

Connect in **Settings** → **Connectors** → **Git**, on the GitHub or GitLab card, to create, review and merge pull requests or merge requests. GitLab can be gitlab.com or your company's server (https). Without a connection, public GitHub repositories can still be read.

Both pages offer the same ways to connect. None needs anything installed except the last one:

1. **Sign in with GitHub / GitLab** – in the browser. Only in builds with an app ID (below), and for GitLab only on gitlab.com.
2. **Access token** – **Get a token** opens the page with the scopes filled in (`repo` and `read:user` on GitHub, `api` on GitLab); paste the token and connect. It is kept in the macOS Keychain.
3. **Use gh / Use glab** – reuses the sign-in of the CLI (`brew install gh` then `gh auth login`, or `brew install glab` then `glab auth login --hostname <host>`). The token is not saved.

#### Browser sign-in

It needs the ID of an OAuth app with the device flow turned on, set when building (or in the environment the app runs in):

```bash
TINY_CODER_GITHUB_CLIENT_ID=<id> TINY_CODER_GITLAB_CLIENT_ID=<id> pnpm tauri build
```

The GitHub one is an OAuth App with **Enable Device Flow** checked. The GitLab one is a gitlab.com application that is not confidential, with the `api` scope. No client secret is used.

## Usage

### Create a New Project

1. Click the **+** button in the left sidebar
2. Select a folder with a git repository
3. The project appears in your project list

### Create a New Thread

1. Select a project
2. Click **New thread** in the project menu
3. Name your thread and select your AI model
4. Start coding with AI assistance

### Git Operations

- **Branch Menu** – Switch branches and view recent work
- **Changes Tab** – Review uncommitted changes and diffs
- **Commit/Push Buttons** – In the chat interface for quick git actions
- **Quick Actions** – Rebase, pull, rename branches through the overview menu

### Add Code Context

Use the **+** button in the composer to:
- Reference files from your project
- Add code selections to the conversation
- Upload attachments (up to 10 files, 25 MB each)

## Troubleshooting

### App Won't Start

- Ensure you have the latest version of Windows (use Windows Update)
- Try reinstalling Visual C++ redistributables
- Check that your antivirus isn't blocking the app

### Git Commands Failing

- Verify Git is installed and in your PATH: `git --version`
- Ensure you have credentials configured: `git config user.name` and `git config user.email`

### AI Provider Not Working

- Open **Settings** → **AI providers** → **Providers**: it checks every CLI again, and **Connect** says what is missing
- Verify the CLI is installed: `claude --version`, `codex --version` or `cursor-agent --version`
- Check your sign-in: run `claude auth status`, `codex login status` or `cursor-agent status`

### Terminal Not Appearing

- Try opening another terminal tab with the **+** button
- Restart the app

## Contributing

Contributions are welcome! Please feel free to open issues and pull requests.

## License

MIT

## Support

For issues, questions, or feedback, please create a [GitHub issue](https://github.com/oscarperez-dev/tiny-coder/issues).

---

Built with ❤️ using Tauri and React
