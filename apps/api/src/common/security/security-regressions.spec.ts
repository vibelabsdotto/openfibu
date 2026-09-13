import { redactMessage, redactStackTrace, redactText } from '../log-redaction';

describe('log redaction boundaries', () => {
  it('redacts credential values in URL path segments and encoded emails', () => {
    const token = 'va_' + 'a'.repeat(48);
    const message = redactMessage(
      'GET',
      '/v1/tokens/' + token + '/alice%40example.test',
    );
    expect(message).not.toContain(token);
    expect(message).not.toContain('alice');
  });
  it('redacts JSON credential keys, DB connection passwords and standalone access tokens', () => {
    const token = 'va_' + 'a'.repeat(48);
    const message = redactText(
      'postgres://db:dbpass@host/db {"password":"jsonpass", "cookie":"sessionvalue"} ' +
        token,
    );
    for (const secret of ['dbpass', 'jsonpass', 'sessionvalue', token])
      expect(message).not.toContain(secret);
  });
  it('redacts standalone invitation redemption credentials', () => {
    const invite = 'vai_' + 'b'.repeat(64);
    expect(redactText(`redemption ${invite}`)).not.toContain(invite);
  });
  it('drops arbitrary exception payloads and only retains stack frames', () => {
    const out = redactStackTrace(
      'Error: failed query INSERT values (unstructured-secret)\nparams: private-person\n    at handler (/app/auth.ts:1:2)',
      'failed query INSERT values (unstructured-secret)\nparams: private-person',
    );
    expect(out).not.toContain('unstructured-secret');
    expect(out).not.toContain('private-person');
    expect(out).toContain('at handler');
  });
});
