.PHONY: install dev typecheck build clippy release clean help

help:
	@echo "Tiny Coder — macOS agentic coding app"
	@echo ""
	@echo "Usage:"
	@echo "  make install    Install dependencies"
	@echo "  make dev        Start dev server (Tauri + Vite + Rust)"
	@echo "  make typecheck  Check TypeScript types"
	@echo "  make build      Build (typecheck + Vite + Rust)"
	@echo "  make clippy     Lint Rust backend"
	@echo "  make release    Build release bundle (.app)"
	@echo "  make clean      Remove build artifacts"

install:
	pnpm install

dev:
	pnpm tauri dev

typecheck:
	pnpm typecheck

build: typecheck
	pnpm build

clippy:
	cd src-tauri && cargo clippy

release:
	pnpm tauri build

clean:
	rm -rf dist target src-tauri/target
	pnpm tauri build --debug
