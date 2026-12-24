import { Logger } from '@nestjs/common';
import { XMLParser } from 'fast-xml-parser';
import { spawn } from 'node:child_process';
import { existsSync, readdirSync, statSync } from 'node:fs';
import {
  mkdtemp,
  open,
  readdir,
  readFile,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { extname, join } from 'node:path';
import type { EricOrder, EricRaw } from './eric-process';

/** Access to ERiC, the library of the tax authorities. It is not part of this
 * repository: whoever runs OpenFibu downloads it, accepts its licence and
 * names the folder in ERIC_HOME. */

const LIBRARY = 'libericapi.so';
const MARK = '===OPENFIBU-ERIC===';
const CHECK_FAILED = 610001002;
const UNKNOWN = 610001001;
const HINTS = 610001003;
const SECONDS = { version: 30, validate: 120, send: 300 } as const;
const MAX_OUTPUT = 20 * 1024 * 1024;

export interface EricMessage {
  level: 'error' | 'warning';
  text: string;
  field: string;
  id: string;
}

/** refused: the server did not accept it. unclear: nobody knows whether it
 * arrived, so it must never be sent again on its own. */
export type EricStatus =
  'accepted' | 'hints' | 'failed' | 'refused' | 'unclear';

export interface EricResult {
  status: EricStatus;
  code: number;
  text: string;
  messages: EricMessage[];
  ticket: string;
  version: string;
  response: string;
  /** Protocol of the transmission. */
  pdf: Buffer | null;
}

/** The library below a folder. Its plugins lie next to it. */
export function findLibrary(home: string | undefined): string | null {
  if (!home) return null;
  const search = (folder: string, depth: number): string | null => {
    if (
      existsSync(join(folder, LIBRARY)) &&
      existsSync(join(folder, 'plugins'))
    )
      return join(folder, LIBRARY);
    if (depth === 0) return null;
    for (const entry of readdirSync(folder, { withFileTypes: true })) {
      const found =
        entry.isDirectory() && entry.name !== 'plugins'
          ? search(join(folder, entry.name), depth - 1)
          : null;
      if (found) return found;
    }
    return null;
  };
  try {
    return statSync(home).isDirectory() ? search(home, 4) : null;
  } catch {
    return null;
  }
}

export interface EricSetup {
  library: string | null;
  manufacturer_id: string;
  /** What is missing, in words. Empty: ready. */
  missing: string[];
}

export function ericSetup(
  env: Record<string, string | undefined> = process.env,
): EricSetup {
  const library = findLibrary(env.ERIC_HOME);
  const manufacturer_id = env.ELSTER_MANUFACTURER_ID?.trim() ?? '';
  const missing: string[] = [];
  if (process.platform !== 'linux' || process.arch !== 'x64')
    missing.push('Der Versand geht nur auf einem Linux-Server (x86-64).');
  if (!process.getBuiltinModule('node:ffi' as never))
    missing.push('Der Server braucht Node 26.');
  if (!library)
    missing.push(
      env.ERIC_HOME
        ? 'Im Ordner ERIC_HOME liegt kein ERiC.'
        : 'ERiC ist nicht eingerichtet (ERIC_HOME).',
    );
  if (!/^\d{5}$/.test(manufacturer_id))
    missing.push('Die Hersteller-ID fehlt (ELSTER_MANUFACTURER_ID).');
  return { library, manufacturer_id, missing };
}

export class EricBusyError extends Error {}

/** ERiC runs once at a time, also across companies. */
let running = false;

export interface EricCall {
  action: 'version' | 'validate' | 'send';
  library: string;
  data_kind?: string;
  xml?: string;
  certificate?: Buffer;
  pin?: string;
}

export async function callEric(
  call: EricCall,
  seconds: number = SECONDS[call.action],
): Promise<EricResult> {
  if (running) throw new EricBusyError();
  running = true;
  let folder: string | undefined;
  try {
    // Memory instead of disk where there is one; only this user may read it.
    folder = await mkdtemp(
      join(existsSync('/dev/shm') ? '/dev/shm' : tmpdir(), 'openfibu-eric-'),
    );
    const order: EricOrder = {
      action: call.action,
      library: call.library,
      log_dir: folder,
      data_kind: call.data_kind ?? '',
      xml: call.xml ?? '',
    };
    if (call.action === 'send') {
      order.certificate = join(folder, 'certificate.pfx');
      order.pin = call.pin;
      order.pdf = join(folder, 'protocol.pdf');
      await writeFile(order.certificate, call.certificate ?? '', {
        mode: 0o600,
      });
    }
    const output = await start(order, folder, seconds);
    const sending = call.action === 'send';
    if ('failure' in output)
      return {
        status: sending && output.handed_over ? 'unclear' : 'failed',
        code: -1,
        text: output.failure,
        messages: [],
        ticket: '',
        version: '',
        response: '',
        pdf: null,
      };
    const pdf = order.pdf ? await readFile(order.pdf).catch(() => null) : null;
    return { ...evaluate(output.raw, sending), pdf };
  } finally {
    running = false;
    if (folder) await wipe(folder);
  }
}

type Output = { raw: EricRaw } | { failure: string; handed_over: boolean };

function start(
  order: EricOrder,
  cwd: string,
  seconds: number,
): Promise<Output> {
  return new Promise((resolve) => {
    const child = spawn(
      process.execPath,
      [
        '--no-warnings',
        join(__dirname, `eric-process${extname(__filename)}`),
        '--eric',
      ],
      {
        cwd,
        // Nothing of the server's own secrets.
        env: {
          PATH: process.env.PATH,
          HOME: cwd,
          TMPDIR: cwd,
          LANG: 'C.UTF-8',
        },
        stdio: ['pipe', 'pipe', 'ignore'],
      },
    );
    const chunks: Buffer[] = [];
    let size = 0;
    let late = false;
    const timer = setTimeout(() => {
      late = true;
      child.kill('SIGKILL');
    }, seconds * 1000);
    child.stdout.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_OUTPUT) child.kill('SIGKILL');
      else chunks.push(chunk);
    });
    child.stdin.on('error', () => undefined);
    child.on('error', () => {
      clearTimeout(timer);
      resolve({ failure: 'ERiC ließ sich nicht starten.', handed_over: false });
    });
    child.on('close', () => {
      clearTimeout(timer);
      const part = Buffer.concat(chunks).toString('utf8').split(MARK);
      if (part.length !== 3) {
        // It never answered, so nobody knows how far it got.
        resolve({
          failure: late
            ? `ERiC hat nach ${seconds} Sekunden nicht geantwortet.`
            : 'ERiC ist abgestürzt.',
          handed_over: true,
        });
        return;
      }
      const output = JSON.parse(part[1]) as
        { raw: EricRaw } | { failure: string; handed_over: boolean };
      resolve(
        'raw' in output
          ? output
          : { ...output, failure: startProblem(output.failure) },
      );
    });
    child.stdin.end(JSON.stringify(order));
  });
}

/** The process names only the step, never its input. */
const startProblem = (failure: string): string => {
  const version = /^version ([\d.]+)$/.exec(failure)?.[1];
  if (version)
    return `ERiC ${version} ist zu alt. Gebraucht wird mindestens Version 44.`;
  if (failure === 'node:ffi') return 'Der Server braucht Node 26.';
  const code = /^EricInitialisiere (\d+)$/.exec(failure)?.[1];
  return code
    ? `ERiC ließ sich nicht starten (Fehler ${code}).`
    : 'Die ERiC-Bibliothek ließ sich nicht laden.';
};

/** Overwrites every file before it is deleted. */
async function wipe(folder: string): Promise<void> {
  const overwrite = async (path: string) => {
    const { size } = await stat(path);
    const file = await open(path, 'r+');
    await file.write(Buffer.alloc(size)).finally(() => file.close());
  };
  const names = await readdir(folder).catch(() => []);
  await Promise.allSettled(names.map((name) => overwrite(join(folder, name))));
  await rm(folder, { recursive: true, force: true }).catch(() =>
    // Must not hide the result of a transmission.
    new Logger('Eric').error(`Ordner nicht gelöscht: ${folder}`),
  );
}

interface XmlNode {
  name: string;
  text: string;
  children: XmlNode[];
}
/** Every element without prefix. Unreadable XML counts as no answer. */
function elements(xml: string): XmlNode[] {
  if (!xml.trim() || xml.includes('<!DOCTYPE')) return [];
  let raw: unknown;
  try {
    raw = new XMLParser({
      preserveOrder: true,
      removeNSPrefix: true,
      parseTagValue: false,
      processEntities: true,
    }).parse(xml);
  } catch {
    return [];
  }
  const all: XmlNode[] = [];
  const walk = (list: unknown): XmlNode[] =>
    (Array.isArray(list) ? list : []).flatMap((entry: object) =>
      Object.entries(entry)
        .filter(([key]) => key !== ':@' && key !== '#text')
        .map(([name, inner]) => {
          const text = (Array.isArray(inner) ? inner : [])
            .map((x: Record<string, unknown>) => x['#text'])
            .filter((t) => typeof t === 'string' || typeof t === 'number')
            .join(' ');
          const node: XmlNode = {
            name,
            text: String(text).replace(/\s+/g, ' ').trim(),
            children: [],
          };
          all.push(node);
          node.children = walk(inner);
          return node;
        }),
    );
  walk(raw);
  return all;
}
const child = (node: XmlNode, ...names: string[]) =>
  node.children.find((c) => names.includes(c.name) && c.text)?.text ?? '';

export function evaluate(
  raw: EricRaw,
  sending: boolean,
): Omit<EricResult, 'pdf'> {
  const { code } = raw;
  const checked = elements(raw.result);
  const answered = elements(raw.response);
  const messages = checked
    .filter((e) => e.name === 'FehlerRegelpruefung' || e.name === 'Hinweis')
    .map((e): EricMessage => ({
      level: e.name === 'Hinweis' ? 'warning' : 'error',
      text:
        child(e, 'Text') ||
        e.children
          .map((c) => c.text)
          .filter(Boolean)
          .join(' '),
      field: child(e, 'Feldidentifikator'),
      id: child(e, 'FachlicheFehlerId', 'FachlicheHinweisId'),
    }));
  const ticket =
    [...answered, ...checked].find(
      (e) => e.name.toLowerCase() === 'transferticket' && e.text,
    )?.text ?? '';
  let status: EricStatus;
  let { text } = raw;
  if (!sending)
    status = code === 0 ? 'accepted' : code === HINTS ? 'hints' : 'failed';
  else {
    const server = answered
      .filter((e) => e.name === 'Rueckgabe')
      .map((e) => ({ code: child(e, 'Code'), text: child(e, 'Text') }));
    const refused = server.filter((s) => s.code !== '' && s.code !== '0');
    if (refused.length) {
      status = 'refused';
      text = [...new Set(refused.map((s) => s.text))].join('; ') || text;
    } else if (server.some((s) => s.code === '0') || (server.length && !code))
      // The receipt of the server counts, even if printing fails afterwards.
      status = 'accepted';
    else if (
      code === CHECK_FAILED ||
      // Check, certificate or reading failed: nothing was sent. Without the
      // general "unknown error", which says nothing about the step.
      (code !== UNKNOWN &&
        [610001, 610201, 610301].includes(Math.floor(code / 1000)))
    )
      status = 'failed';
    else status = 'unclear';
  }
  return {
    status,
    code,
    text,
    messages,
    ticket,
    version: raw.version,
    response: raw.response,
  };
}
