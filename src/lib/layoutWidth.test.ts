import { readFileSync } from "node:fs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { clampPanelWidth, PANEL_DEFAULT, PANEL_MAX, PANEL_MIN, windowMinWidth } from "./layoutWidth.ts";

test("the side panel is never narrower than 430px", () => {
  assert.equal(PANEL_MIN, 430);
  assert.equal(clampPanelWidth(100), 430);
  assert.equal(clampPanelWidth(429), 430);
  assert.equal(clampPanelWidth(-20), 430);
});

test("a panel width within bounds is kept, a wider one is capped", () => {
  assert.equal(clampPanelWidth(430), 430);
  assert.equal(clampPanelWidth(700), 700);
  assert.equal(clampPanelWidth(5000), PANEL_MAX);
});

test("a stored width that is not a number falls back to the default", () => {
  assert.equal(clampPanelWidth(undefined), PANEL_DEFAULT);
  assert.equal(clampPanelWidth(null), PANEL_DEFAULT);
  assert.equal(clampPanelWidth(Number.NaN), PANEL_DEFAULT);
  assert.equal(clampPanelWidth("600"), PANEL_DEFAULT);
});

const layout = { sidebar: 286, overview: 230, composer: 340.4, panelShown: false, screen: 1920 };

test("the window holds the sidebar, the overview and the composer", () => {
  assert.equal(windowMinWidth(layout), 857);
});

test("a shown panel adds its minimum to the window's", () => {
  assert.equal(windowMinWidth({ ...layout, panelShown: true }), 857 + PANEL_MIN);
});

test("without a composer to measure the window keeps its fallback", () => {
  assert.equal(windowMinWidth({ ...layout, composer: null }), 960);
});

test("the window is never asked to be wider than the screen", () => {
  assert.equal(windowMinWidth({ ...layout, panelShown: true, screen: 1280 }), 1280);
  assert.equal(windowMinWidth({ ...layout, composer: null, screen: 800 }), 800);
});

test("app.css holds the panel to the same minimum", () => {
  const css = readFileSync(new URL("../styles/app.css", import.meta.url), "utf8");
  assert.equal(/--panel-min-w:\s*(\d+)px;/.exec(css)?.[1], String(PANEL_MIN));
  assert.match(css, /max\(var\(--panel-min-w\), calc\(100vw - var\(--sidebar-slot\) - var\(--chat-min-w\)\)\)/);
  assert.match(css, /\.panel-inner \{[^}]*min-width: var\(--panel-min-w\);/);
});
