/** Optional services of an own installation and the settings they need. */
const SETUP_GUIDE_URL = "https://github.com/vibelabsdotto/openfibu/blob/main/docs/SELF-HOSTING.md#was-ohne-zusatzdienste-geht"

export function SetupGuideLink() {
  return <a href={SETUP_GUIDE_URL} target="_blank" rel="noopener noreferrer" className="underline underline-offset-4">So richtest du es ein</a>
}
