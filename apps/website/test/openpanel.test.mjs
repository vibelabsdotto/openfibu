import assert from "node:assert/strict";
import test from "node:test";
import { openPanelInit } from "../src/lib/openpanel.ts";

test("queues one init with the shared website options and nothing that strips data", () => {
  const window = {};
  const script = openPanelInit("mock</script>");
  assert.doesNotMatch(script, /<\/script>/i);
  new Function("window", script)(window);
  assert.deepEqual(window.op.q, [["init", {
    apiUrl: "https://openpanel.vibelabs.to/api",
    clientId: "mock</script>",
    trackScreenViews: true,
    trackOutgoingLinks: true,
    trackAttributes: true,
  }]]);
});
