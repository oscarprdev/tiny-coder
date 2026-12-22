import assert from "node:assert/strict";
import { test } from "node:test";
import { leaveHost } from "./leaveHost.ts";

const body = { isConnected: true };
const attached = { isConnected: true };
const detached = { isConnected: false };

test("goes back into its parent, so what is placed against it stays put", () => {
  assert.equal(leaveHost(attached, false, body), attached);
});

test("goes back into its parent even when fixed, keeping the styles it inherits", () => {
  assert.equal(leaveHost(attached, true, body), attached);
});

test("goes to the body when its parent went too and it is fixed", () => {
  assert.equal(leaveHost(detached, true, body), body);
  assert.equal(leaveHost(null, true, body), body);
});

test("is not put back when its parent went too and it was placed against it", () => {
  assert.equal(leaveHost(detached, false, body), null);
  assert.equal(leaveHost(null, false, body), null);
});
