const origin = "https://openpanel.vibelabs.to";

export const openPanelScript = `${origin}/op1.js`;

// op1.js creates its single instance from this queue once it has loaded.
export function openPanelInit(clientId: string) {
  const options = {
    apiUrl: `${origin}/api`,
    clientId,
    trackScreenViews: true,
    trackOutgoingLinks: true,
    trackAttributes: true,
  };
  return `window.op={q:[["init",${JSON.stringify(options).replaceAll("<", "\\u003c")}]]}`;
}
