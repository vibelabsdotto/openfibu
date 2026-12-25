/** Runs one order with ERiC (ELSTER Rich Client) and ends. Started by eric.ts
 * as a process of its own: a crash of the library never touches the API, and
 * certificate and PIN live only as long as this process. The order comes in
 * through stdin, so the PIN never appears in a list of processes.
 *
 * Only built-in modules, because the tests start the source file directly.
 *
 * Calls and structures follow the public description of ERiC and
 * nullkommanix (MIT, Copyright (c) 2026 Maximilian Köhlenbeck, see
 * annual-accounts/xbrl/LICENSE.nullkommanix). From version 44 on
 * EricBearbeiteVorgang takes seven arguments. */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

export interface EricOrder {
  action: 'version' | 'validate' | 'send';
  library: string;
  /** Folder for the log of ERiC. */
  log_dir: string;
  /** e.g. Bilanz_6.10 */
  data_kind: string;
  xml: string;
  /** Only to send: path of the certificate, PIN, path for the protocol. */
  certificate?: string;
  pin?: string;
  pdf?: string;
}

export interface EricRaw {
  code: number;
  /** Text of ERiC for the code, empty if everything is fine. */
  text: string;
  version: string;
  /** Results of the check, XML. */
  result: string;
  /** Answer of the ELSTER server, XML. */
  response: string;
}

type Fn = (...args: unknown[]) => unknown;
interface Ffi {
  dlopen(
    path: string | null,
    definitions: Record<string, { arguments: string[]; return: string }>,
  ): { functions: Record<string, Fn> };
  toString(pointer: bigint): string | null;
  getRawPointer(source: Buffer): bigint;
}

const VALIDATE = 2;
const SEND = 4;
const PRINT = 32;
const CHECK_HINTS = 128;
const MINIMUM_VERSION = 44;
/** The library may print something itself; only the part between is valid. */
export const MARK = '===OPENFIBU-ERIC===';

const SYMBOLS: Record<string, { arguments: string[]; return: string }> = {
  EricInitialisiere: { arguments: ['string', 'string'], return: 'int32' },
  EricBeende: { arguments: [], return: 'int32' },
  EricVersion: { arguments: ['pointer'], return: 'int32' },
  EricRueckgabepufferErzeugen: { arguments: [], return: 'pointer' },
  EricRueckgabepufferInhalt: { arguments: ['pointer'], return: 'pointer' },
  EricRueckgabepufferFreigeben: { arguments: ['pointer'], return: 'int32' },
  EricHoleFehlerText: { arguments: ['int32', 'pointer'], return: 'int32' },
  EricGetHandleToCertificate: {
    arguments: ['pointer', 'pointer', 'string'],
    return: 'int32',
  },
  EricCloseHandleToCertificate: { arguments: ['uint32'], return: 'int32' },
  EricBearbeiteVorgang: {
    arguments: [
      'string',
      'string',
      'uint32',
      'pointer',
      'pointer',
      'pointer',
      'pointer',
    ],
    return: 'int32',
  },
};

/** No memory image of this process on disk after a crash: it holds the PIN. */
function withoutCoreDump(ffi: Ffi) {
  const PR_SET_DUMPABLE = 4;
  const { functions } = ffi.dlopen(null, {
    prctl: {
      arguments: ['int32', 'uint64', 'uint64', 'uint64', 'uint64'],
      return: 'int32',
    },
  });
  functions.prctl(PR_SET_DUMPABLE, 0n, 0n, 0n, 0n);
}

/** ERiC took over the order: from here on a failure leaves open whether
 * something was sent. */
let handedOver = false;

function run(order: EricOrder): EricRaw {
  const ffi = process.getBuiltinModule('node:ffi' as never) as unknown as
    Ffi | undefined;
  if (!ffi) throw new Error('node:ffi');
  withoutCoreDump(ffi);
  const { functions: eric } = ffi.dlopen(order.library, SYMBOLS);
  const buffers: unknown[] = [];
  const buffer = () => {
    const handle = eric.EricRueckgabepufferErzeugen();
    buffers.push(handle);
    return handle;
  };
  const content = (handle: unknown) => {
    const at = eric.EricRueckgabepufferInhalt(handle) as bigint;
    return at ? (ffi.toString(at) ?? '') : '';
  };
  const errorText = (code: number) => {
    const text = buffer();
    return eric.EricHoleFehlerText(code, text) === 0
      ? content(text)
      : `ERiC-Fehler ${code}`;
  };
  const started = eric.EricInitialisiere(
    join(dirname(order.library), 'plugins'),
    order.log_dir,
  ) as number;
  if (started !== 0) throw new Error(`EricInitialisiere ${started}`);
  let certificate = 0;
  try {
    const about = buffer();
    eric.EricVersion(about);
    const version =
      /ericapi[\s\S]*?<Produktversion>([^<]*)</i
        .exec(content(about))?.[1]
        .match(/\d+/g)
        ?.join('.') ?? '';
    const answer = (code: number, result = '', response = ''): EricRaw => ({
      code,
      text: code === 0 ? '' : errorText(code),
      version,
      result,
      response,
    });
    if (version && Number(version.split('.')[0]) < MINIMUM_VERSION)
      throw new Error(`version ${version}`);
    if (order.action === 'version') return answer(0);

    // Structures of the ERiC API for 64 bit; pointers start at multiples of 8.
    let print: Buffer | null = null;
    let encryption: Buffer | null = null;
    const texts: Buffer[] = [];
    const pointer = (value: string) => {
      const text = Buffer.from(`${value}\0`, 'utf8');
      texts.push(text);
      return ffi.getRawPointer(text);
    };
    if (order.action === 'send') {
      const handle = Buffer.alloc(4);
      const code = eric.EricGetHandleToCertificate(
        handle,
        null,
        order.certificate,
      ) as number;
      if (code !== 0) return answer(code);
      certificate = handle.readUInt32LE();
      // eric_verschluesselungs_parameter_t: version, certificate, pin
      encryption = Buffer.alloc(16);
      encryption.writeUInt32LE(3, 0);
      encryption.writeUInt32LE(certificate, 4);
      encryption.writeBigUInt64LE(pointer(order.pin ?? ''), 8);
      // eric_druck_parameter_t: version, preview, duplex, file name, footer,
      // callback, data of the callback
      print = Buffer.alloc(48);
      print.writeUInt32LE(4, 0);
      print.writeBigUInt64LE(pointer(order.pdf ?? ''), 16);
    }
    const result = buffer();
    const response = buffer();
    handedOver = true;
    const code = eric.EricBearbeiteVorgang(
      order.xml,
      order.data_kind,
      order.action === 'send'
        ? VALIDATE | SEND | PRINT
        : VALIDATE | CHECK_HINTS,
      print,
      encryption,
      result,
      response,
    ) as number;
    for (const text of texts) text.fill(0);
    return answer(code, content(result), content(response));
  } finally {
    if (certificate) eric.EricCloseHandleToCertificate(certificate);
    for (const handle of buffers) eric.EricRueckgabepufferFreigeben(handle);
    eric.EricBeende();
  }
}

if (process.argv.includes('--eric')) {
  let output: { raw: EricRaw } | { failure: string; handed_over: boolean };
  try {
    output = {
      raw: run(JSON.parse(readFileSync(0, 'utf8')) as EricOrder),
    };
  } catch (error) {
    output = {
      failure: error instanceof Error ? error.message : 'unknown',
      handed_over: handedOver,
    };
  }
  process.stdout.write(MARK + JSON.stringify(output) + MARK);
}
