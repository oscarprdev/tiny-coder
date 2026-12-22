import { lazy, useState, type ComponentType, type JSX } from "react";

/**
 * A component loaded on demand that, once `preload` ran, renders at once. `React.lazy` alone still
 * suspends on its first render, and React holds back what follows a fallback for a moment, so keys
 * typed meanwhile would miss it. Render it inside `Suspense`, for when it is asked for sooner.
 */
export function preloadable<P extends object>(load: () => Promise<ComponentType<P>>) {
  let loaded: ComponentType<P> | null = null;
  const preload = () => load().then((component) => (loaded = component));
  const Lazy = lazy(() => preload().then((component) => ({ default: component })));

  function Preloadable(props: P) {
    // Chosen once per mount: switching later would mount it again and lose its state.
    const [Component] = useState<ComponentType<P>>(() => loaded ?? (Lazy as unknown as ComponentType<P>));
    return <Component {...(props as P & JSX.IntrinsicAttributes)} />;
  }

  return Object.assign(Preloadable, { preload });
}
