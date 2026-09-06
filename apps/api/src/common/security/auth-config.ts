export function assertAuthSecret(secret: string | undefined): void {
  if (
    !secret ||
    Buffer.byteLength(secret) < 32 ||
    /^(replace-me|change-me|changeme)/i.test(secret)
  ) {
    throw new Error(
      'BETTER_AUTH_SECRET must be a non-placeholder secret of at least 32 bytes',
    );
  }
}
