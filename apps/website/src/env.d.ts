/// <reference types="astro/client" />

interface ImportMetaEnv {
  /** Public OpenPanel client id, set at build time by astro.config.mjs. Empty without tracking. */
  readonly OPENPANEL_CLIENT_ID: string;
}
