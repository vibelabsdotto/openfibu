/** Operator switch: every sign-up gets its own company. Off by default. */
export function hostedSignUpEnabled(
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  return env.HOSTED_SIGN_UP === 'true';
}
