# Framework integration

The framework runs only in the webview. Its sole link to Rust is `invoke` (request/response) and events (push). Import from `@tauri-apps/api/core` and `@tauri-apps/api/event`.

## Typed command wrapper

Keep command names and shapes in one module; components never repeat string names.

```typescript
// src/lib/commands.ts
import { invoke } from "@tauri-apps/api/core";

export const readFile = (path: string) => invoke<string>("read_file", { path });
export const listUsers = (page: number) => invoke<User[]>("list_users", { page });
```

Rust errors arrive as the rejected value. Serialize them as a string or a tagged object in Rust and narrow in the catch; `String(e)` only for display.

## React

```tsx
import { useEffect, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { readFile } from "../lib/commands";

function FileViewer({ path }: { path: string }) {
  const [content, setContent] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    readFile(path)
      .then((text) => !cancelled && setContent(text))
      .catch((e) => !cancelled && setError(String(e)))
      .finally(() => !cancelled && setLoading(false));
    return () => {
      cancelled = true;
    };
  }, [path]);

  useEffect(() => {
    // listen() returns Promise<UnlistenFn>; always unsubscribe
    const unlisten = listen<string>("file-changed", (event) => setContent(event.payload));
    return () => {
      unlisten.then((fn) => fn());
    };
  }, []);

  return (
    <div>
      {loading && <p>Loading...</p>}
      {error && <p className="error">{error}</p>}
      <pre>{content}</pre>
    </div>
  );
}
```

The cancel flag matters twice: StrictMode mounts effects twice in dev, and a fast path change must not let an old response overwrite a new one. With `listen` the same applies: if the component unmounts before the promise resolves, `unlisten.then(fn => fn())` still cleans up.

### Command hook

```tsx
import { useState, useCallback } from "react";
import { invoke } from "@tauri-apps/api/core";

function useCommand<TArgs extends Record<string, unknown>, TResult>(command: string) {
  const [data, setData] = useState<TResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const execute = useCallback(
    async (args?: TArgs) => {
      setLoading(true);
      setError(null);
      try {
        const result = await invoke<TResult>(command, args);
        setData(result);
        return result;
      } catch (e) {
        setError(String(e));
        throw e;
      } finally {
        setLoading(false);
      }
    },
    [command],
  );

  return { data, error, loading, execute };
}

// Usage: fetch on mount, not on every render
function UserList() {
  const { data: users, loading, execute: fetchUsers } = useCommand<{ page: number }, User[]>("list_users");

  useEffect(() => {
    fetchUsers({ page: 1 }).catch(() => {}); // error is already in state
  }, [fetchUsers]);

  if (loading) return <Spinner />;
  return <ul>{users?.map((u) => <li key={u.id}>{u.name}</li>)}</ul>;
}
```

For data shared across screens, use TanStack Query with `queryFn: () => listUsers(page)` instead of a hand-rolled hook: it dedupes, caches and avoids repeated IPC.

## Vue

```vue
<script setup lang="ts">
import { ref, onMounted, onUnmounted } from "vue";
import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";

const items = ref<string[]>([]);
const loading = ref(false);
let unlisten: UnlistenFn | undefined;

async function fetchItems() {
  loading.value = true;
  try {
    items.value = await invoke<string[]>("get_items");
  } finally {
    loading.value = false;
  }
}

onMounted(async () => {
  await fetchItems();
  unlisten = await listen<string>("item-added", (event) => {
    items.value.push(event.payload);
  });
});

onUnmounted(() => unlisten?.());
</script>

<template>
  <div v-if="loading">Loading...</div>
  <ul v-else>
    <li v-for="item in items" :key="item">{{ item }}</li>
  </ul>
</template>
```

If the component can unmount while `await listen` is pending, set a `disposed` flag and call the returned function immediately.

## Svelte

```svelte
<script lang="ts">
  import { onMount } from "svelte";
  import { invoke } from "@tauri-apps/api/core";
  import { listen } from "@tauri-apps/api/event";

  let count = $state(0);

  async function increment() {
    count = await invoke<number>("increment");
  }

  onMount(() => {
    let unlisten: (() => void) | undefined;
    (async () => {
      count = await invoke<number>("get_count");
      unlisten = await listen<number>("count-changed", (e) => (count = e.payload));
    })();
    return () => unlisten?.(); // onMount's returned function runs on destroy
  });
</script>

<button onclick={increment}>Count: {count}</button>
```

Svelte 5 syntax shown (`$state`, `onclick`). On Svelte 4 use `let count = 0`, `on:click` and `onDestroy`.

## Events

| Need | API |
|------|-----|
| Backend to all windows | Rust `app.emit("name", payload)?` and `listen` anywhere |
| Backend to one window | Rust `app.emit_to("label", "name", payload)?` |
| One-shot | `once("name", handler)` |
| Frontend to backend | `emit("name", payload)` with a Rust `app.listen` |
| Request/response | `invoke`, not events |

Payloads are JSON: no functions, dates as ISO strings. For high-volume streams use a Rust `Channel` passed to `invoke` rather than thousands of events.
