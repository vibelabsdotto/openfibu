/** Shown everywhere in this order. `login` is the command that signs the agent in, or how it asks for it. */
export const HARNESSES = [
  {
    id: "claude",
    name: "Claude Code",
    icon: "/harnesses/claude-ai-icon.svg",
    login: "claude auth login",
  },
  { id: "codex", name: "Codex CLI", icon: "/harnesses/openai_dark.svg", login: "codex login" },
  {
    id: "opencode",
    name: "OpenCode",
    icon: "/harnesses/opencode-dark.svg",
    login: "opencode auth login",
  },
  {
    id: "grok",
    name: "Grok Build",
    icon: "/harnesses/grok-build-light.svg",
    login: "Login im Browser",
  },
  { id: "muse", name: "Muse Code", icon: "/harnesses/meta.svg", login: "muse login" },
  // An image, because Safari can paint the blurred colors of the SVG before it applies the mask.
  {
    id: "antigravity",
    name: "Antigravity",
    icon: "/harnesses/antigravity.webp",
    login: "Login mit Google",
  },
] as const;

export const harnessIcon = (id: (typeof HARNESSES)[number]["id"]) =>
  HARNESSES.find((harness) => harness.id === id)!.icon;
