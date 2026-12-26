import { cimd } from '@better-auth/cimd';
import { fetchClientMetadataResource } from '@better-auth/cimd/node';
import { mcp } from '@better-auth/mcp';
import { jwt } from 'better-auth/plugins';

/** Better Auth issues tokens for this address only. */
export function mcpAddress(baseURL: string | undefined): string | undefined {
  return baseURL ? `${new URL(baseURL).origin}/mcp` : undefined;
}

/**
 * OAuth needs https, or http on this machine. Any other installation works
 * without it: its clients send an API token.
 */
export function oauthResource(baseURL: string | undefined): string | undefined {
  if (!baseURL) return undefined;
  const { protocol, hostname } = new URL(baseURL);
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(hostname);
  return protocol === 'https:' || (protocol === 'http:' && local)
    ? mcpAddress(baseURL)
    : undefined;
}

/** `offline_access`: the app stays connected until somebody revokes it. */
export const OAUTH_SCOPES = ['read', 'write', 'admin', 'offline_access'];

/** Login and consent for apps that connect to /mcp (Claude, ChatGPT). */
export function mcpAuthPlugins(resource: string) {
  return [
    jwt({ disableSettingJwtHeader: true }),
    mcp({
      loginPage: '/sign-in',
      consentPage: '/connect',
      resource,
      scopes: OAUTH_SCOPES,
      // Apps that publish no metadata document register themselves. That
      // grants nothing: access starts with the consent of a signed-in user.
      allowDynamicClientRegistration: true,
      allowUnauthenticatedClientRegistration: true,
      clientRegistrationDefaultApplicationType: 'infer',
    }),
    cimd({
      fetchClientMetadataResource,
      metadataProfile: 'mcp-2026-07-28',
    }),
  ];
}
