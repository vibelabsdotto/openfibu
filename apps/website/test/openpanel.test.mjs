import assert from "node:assert/strict";
import test from "node:test";
import { sendPageView } from "../src/lib/openpanel.ts";

const pages = ["/", "/blog", "/blog/public-post"];
const browser = { doNotTrack: null };

test("only sends the public canonical page and public client ID", async (t) => {
  const request = t.mock.method(globalThis, "fetch", async () => new Response(null, { status: 202 }));
  for (const path of pages) await sendPageView("mock", path, pages, browser);
  assert.equal(request.mock.callCount(), pages.length);
  for (const [index, call] of request.mock.calls.entries()) {
    const [url, options] = call.arguments;
    assert.equal(url, "https://openpanel.vibelabs.to/api/track");
    assert.deepEqual(options, {
      method: "POST",
      credentials: "omit",
      referrerPolicy: "no-referrer",
      redirect: "error",
      keepalive: true,
      headers: { "Content-Type": "application/json", "openpanel-client-id": "mock", "openpanel-sdk-name": "web" },
      body: JSON.stringify({
        type: "track",
        payload: { name: "screen_view", properties: { __path: "https://openfibu.org" + pages[index] } },
      }),
    });
  }
});

test("skips missing IDs, private routes, drafts and browser opt-outs", async (t) => {
  const request = t.mock.method(globalThis, "fetch", async () => {});
  for (const id of ["", "  "]) await sendPageView(id, "/", pages, browser);
  for (const path of ["/sign-in", "/blog/draft", "/blog/a%40example.org", "/?token=test", "/#private"]) {
    await sendPageView("mock", path, pages, browser);
  }
  await sendPageView("mock", "/", pages, { doNotTrack: "1" });
  await sendPageView("mock", "/", pages, { ...browser, globalPrivacyControl: true });
  assert.equal(request.mock.callCount(), 0);
});

test("blocked analytics never breaks navigation", async (t) => {
  t.mock.method(globalThis, "fetch", async () => { throw new TypeError("blocked"); });
  await sendPageView("mock", "/", pages, browser);
});
