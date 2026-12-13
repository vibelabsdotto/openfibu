type PrivacySignals = Pick<Navigator, "doNotTrack"> & { globalPrivacyControl?: boolean };

export async function sendPageView(
  clientId: string,
  pathname: string,
  pages: string[],
  signals: PrivacySignals,
) {
  if (!clientId.trim() || signals.doNotTrack === "1" || signals.globalPrivacyControl) return;

  if (!pages.includes(pathname)) return;

  // Send only the Web SDK's screen_view fields we allow, without its automatic browser context.
  try {
    await fetch("https://openpanel.vibelabs.to/api/track", {
      method: "POST",
      credentials: "omit",
      referrerPolicy: "no-referrer",
      redirect: "error",
      keepalive: true,
      headers: {
        "Content-Type": "application/json",
        "openpanel-client-id": clientId,
        "openpanel-sdk-name": "web",
      },
      body: JSON.stringify({
        type: "track",
        payload: { name: "screen_view", properties: { __path: `https://openfibu.org${pathname}` } },
      }),
    });
  } catch {
    // Network failures and tracking blockers must not affect navigation.
  }
}
