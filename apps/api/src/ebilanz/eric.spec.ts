import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { callEric, ericSetup, EricBusyError, type EricCall } from './eric';

/** The real library is not available here. A small C library with the same
 * functions shows that calls, structures and results arrive unchanged; what
 * the tax authorities accept only the real one can say. */
const possible =
  process.platform === 'linux' &&
  process.arch === 'x64' &&
  !!process.getBuiltinModule('node:ffi' as never);

(possible ? describe : describe.skip)('ERiC in a process of its own', () => {
  let home: string;
  let library: string;
  const compile = (folder: string, ...flags: string[]) => {
    mkdirSync(join(home, folder, 'plugins'), { recursive: true });
    const path = join(home, folder, 'libericapi.so');
    execFileSync('cc', [
      ...['-shared', '-fPIC', ...flags, '-o', path],
      join(__dirname, 'testing/fake-eric.c'),
    ]);
    return path;
  };
  beforeAll(() => {
    home = mkdtempSync(join(tmpdir(), 'fake-eric-'));
    library = compile('Linux-x86_64/lib');
  });
  afterAll(() => rmSync(home, { recursive: true, force: true }));

  const order = (outcome: string, xml = '<Elster x="ä">'): EricCall => ({
    action: 'send',
    library,
    data_kind: 'Bilanz_6.10',
    xml,
    certificate: Buffer.from(`0${outcome}`),
    pin: 'geheim-ä',
  });

  it('finds the library and names what is missing', () => {
    expect(
      ericSetup({ ERIC_HOME: home, ELSTER_MANUFACTURER_ID: '12345' }),
    ).toEqual({ library, manufacturer_id: '12345', missing: [] });
    expect(ericSetup({}).missing).toEqual([
      'ERiC ist nicht eingerichtet (ERIC_HOME).',
      'Die Hersteller-ID fehlt (ELSTER_MANUFACTURER_ID).',
    ]);
  });

  it('checks without certificate and returns the messages', async () => {
    const check = (xml: string) =>
      callEric({ action: 'validate', library, data_kind: 'Bilanz_6.9', xml });
    expect(await check('<Elster >')).toMatchObject({
      status: 'accepted',
      version: '45.2.6.0',
    });
    expect(await check('<Elster >FEHLER')).toMatchObject({
      status: 'failed',
      code: 610001002,
      text: 'Text zu 610001002: Prüfung',
      messages: [
        {
          level: 'error',
          text: 'Das Feld ist falsch.',
          field: 'de-gaap-ci:bs.ass',
          id: '4711',
        },
        { level: 'warning', text: 'Bitte ansehen.', field: '', id: '' },
      ],
    });
  });

  it('sends with certificate and PIN and returns ticket and protocol', async () => {
    const result = await callEric(order('ok'));
    expect(result).toMatchObject({
      status: 'accepted',
      ticket: 'es1234567890',
    });
    expect(result.pdf?.toString()).toContain('%PDF');
    expect(await callEric(order('noprint'))).toMatchObject({
      status: 'accepted',
      pdf: null,
    });
  });

  it('separates refused, not sent and unclear', async () => {
    expect(await callEric(order('refused'))).toMatchObject({
      status: 'refused',
      text: 'Nicht angenommen',
    });
    expect(await callEric({ ...order('ok'), pin: 'falsch' })).toMatchObject({
      status: 'failed',
      code: 610201208,
    });
    expect((await callEric(order('timeout'))).status).toBe('unclear');
    expect(await callEric(order('crash'))).toMatchObject({
      status: 'unclear',
      text: 'ERiC ist abgestürzt.',
    });
    expect(await callEric(order('hang'), 1)).toMatchObject({
      status: 'unclear',
      text: 'ERiC hat nach 1 Sekunden nicht geantwortet.',
    });
    // The library was never asked, so nothing can have been sent.
    expect(
      await callEric({
        ...order('ok'),
        library: compile('old', '-DVERSION="43, 1"'),
      }),
    ).toMatchObject({
      status: 'failed',
      text: 'ERiC 43.1 ist zu alt. Gebraucht wird mindestens Version 44.',
    });
  });

  it('runs once at a time and leaves no certificate behind', async () => {
    const first = callEric(order('ok'));
    await expect(callEric(order('ok'))).rejects.toBeInstanceOf(EricBusyError);
    await first;
    for (const folder of ['/dev/shm', tmpdir()])
      expect(
        readdirSync(folder).filter((n) => n.startsWith('openfibu-eric-')),
      ).toEqual([]);
  });
});
