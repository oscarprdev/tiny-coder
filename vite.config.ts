import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

const host = process.env.TAURI_DEV_HOST;

export default defineConfig({
  plugins: [react()],
  // Keep Rust compiler errors visible in the terminal
  clearScreen: false,
  server: {
    port: 1420, // must match build.devUrl in src-tauri/tauri.conf.json
    strictPort: true,
    host: host || false,
    hmr: host ? { protocol: "ws", host, port: 1421 } : undefined,
    watch: { ignored: ["**/src-tauri/**"] },
  },
  envPrefix: ["VITE_", "TAURI_ENV_"],
  build: {
    // macOS only for now: WebKit
    target: "safari15",
    // Vite 8 minifies with Oxc by default; esbuild is no longer bundled
    minify: !process.env.TAURI_ENV_DEBUG,
    sourcemap: !!process.env.TAURI_ENV_DEBUG,
    rolldownOptions: {
      output: {
        // The libraries the chat needs at launch, apart from the app's own code
        codeSplitting: {
          groups: [
            { name: "react", test: /node_modules[\\/](react|react-dom|scheduler)[\\/]/, priority: 2 },
            { name: "highlight", test: /node_modules[\\/]highlight\.js[\\/]/, priority: 2 },
            {
              name: "markdown",
              test: /node_modules[\\/](react-markdown|remark-|micromark|mdast-|hast-|unist-|unified|vfile)/,
              priority: 1,
            },
          ],
        },
      },
    },
  },
});
