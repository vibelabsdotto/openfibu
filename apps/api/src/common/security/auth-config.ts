export function assertAuthSecret(secret: string | undefined): void {
  // The error text of compose.selfhost.yaml, which Coolify takes for the value.
  if (secret && /SELF-HOSTING\.md/.test(secret)) {
    throw new Error(
      'In BETTER_AUTH_SECRET steht ein Hinweistext statt eines Geheimnisses. Mit Coolify nimm compose.coolify.yaml, siehe https://openfibu.io/docs/coolify. Sonst erzeugt der Befehl mit „setup“ die Datei .env, siehe https://openfibu.io/docs/installieren.',
    );
  }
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
