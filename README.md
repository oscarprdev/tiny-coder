# Tiny Coder

A lightweight agentic coding desktop application built with Tauri 2, React 19, and TypeScript. Tiny Coder brings AI-powered assistance directly to your coding workflow with a clean, minimalist interface.

## Features

- 🤖 **AI-Powered Coding** – Integrates with Claude Code and Grok for intelligent code assistance
- 📁 **Multi-Project Support** – Manage multiple projects and git repositories in one place
- 🌳 **Git Worktrees** – Create and manage isolated worktrees for parallel development
- 🧵 **Thread-Based Chat** – Organize conversations by project and feature
- 📝 **Code Editing** – View, search, and edit files with syntax highlighting
- 🔧 **Terminal Integration** – Built-in terminal for running commands
- 🌓 **Dark/Light Theme** – Choose your preferred appearance
- ⌨️ **Customizable Shortcuts** – Tailor keyboard shortcuts to your workflow

## System Requirements

### Windows (PC)

- **Windows 10** (1909 or later) or **Windows 11**
- **8 GB RAM** minimum (16 GB recommended)
- **2 GB free disk space**
- **[Git](https://git-scm.com/download/win)** (for version control)
- **[Claude Code](https://docs.anthropic.com/en/docs/build-a-chatbot#claude-code)** or **Grok** CLI installed (for AI features)

### macOS

- **macOS 11** (Big Sur) or later
- **Apple Silicon (M1+)** or **Intel** support

## Installation (Windows)

### Quick Start

1. **Download the Latest Release**
   - Go to the [Releases](https://github.com/oscarperez-dev/tiny-coder/releases) page
   - Download the `.msi` installer for Windows
   - Run the installer and follow the on-screen instructions

2. **Configure AI Provider**
   - Open Tiny Coder
   - Go to **Settings** → **Integrations** → **AI Providers**
   - Sign in with your preferred provider (Claude Code or Grok)
   - Authorize GitHub integration for PR management

3. **Open Your First Project**
   - Click the **+** button in the sidebar
   - Select a local folder containing a git repository
   - Start creating threads and coding!

### From Source (Development)

If you want to build and run from source on Windows:

#### Prerequisites

1. **Node.js and pnpm**
   ```bash
   # Download Node.js from https://nodejs.org/ (LTS version)
   # Install pnpm globally
   npm install -g pnpm
   ```

2. **Rust**
   ```bash
   # Download and run from https://www.rust-lang.org/tools/install
   # This installs rustup, which manages Rust versions
   rustup default stable
   ```

3. **Git**
   - Download from https://git-scm.com/download/win
   - Or use `winget`: `winget install git.git`

4. **Visual Studio Build Tools** (required by Tauri on Windows)
   - Download from https://visualstudio.microsoft.com/visual-cpp-build-tools/
   - Run the installer and select **Desktop development with C++**

#### Build Instructions

```bash
# Clone the repository
git clone https://github.com/oscarperez-dev/tiny-coder.git
cd tiny-coder

# Install dependencies
pnpm install

# Run in development mode
pnpm tauri dev

# Build the production app
pnpm tauri build
```

The built application will be in `src-tauri/target/release/bundle/msi/`.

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

- **Claude Code** – Full code editing capabilities with reasoning
- **Grok** – Alternative AI provider for coding assistance

Accounts are managed through **Settings** → **Integrations** → **AI providers**. Credentials are securely stored in your system keychain.

### GitHub Integration

Connect your GitHub account to:
- View and manage pull requests
- Commit and push changes
- Link issues and PRs to your work

Configure in **Settings** → **Integrations** → **Git connector** (GitHub).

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

- Verify Claude Code or Grok CLI is installed: `claude --version` or `grok --version`
- Check your authentication: Run `claude auth status` or check Grok's auth file
- Restart the app after updating your credentials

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
