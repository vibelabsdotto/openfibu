import { execFile } from 'node:child_process';
import {
  mkdtemp,
  readFile,
  readdir,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises';
import { dirname, join, relative } from 'node:path';
import { tmpdir } from 'node:os';
import { promisify, TextDecoder } from 'node:util';
import { sha256Hex } from './upload-rules';

const run = promisify(execFile);
const reportNamespace = 'http://www.xoev.de/de/validator/varl/1';
const limit = 12 * 1024 * 1024;

export interface ValidationEvidence {
  status: 'valid' | 'invalid' | 'not_validated' | 'error';
  validator: 'kosit' | null;
  source_sha256: string;
  reason?: string;
  report_xml?: string;
  report_sha256?: string;
  validator_sha256?: string;
  validator_version?: string;
  configuration_name?: string;
  configuration_date?: string;
  configuration_sha256?: string;
  validated_at?: string;
}

/** Fingerprint the complete deployed ruleset, not merely its filename. */
export async function configurationHash(directory: string): Promise<string> {
  const entries: string[] = [];
  const walk = async (path: string): Promise<void> => {
    for (const entry of (await readdir(path, { withFileTypes: true })).sort(
      (a, b) => Buffer.compare(Buffer.from(a.name), Buffer.from(b.name)),
    )) {
      const name = join(path, entry.name);
      if (entry.isSymbolicLink())
        throw new Error('Ruleset symlinks are unsupported');
      if (entry.isDirectory()) await walk(name);
      else if (entry.isFile())
        entries.push(
          `${relative(directory, name)}:${sha256Hex(await readFile(name))}`,
        );
    }
  };
  await walk(directory);
  return sha256Hex(Buffer.from(entries.join('\n')));
}

/** Uses the real KoSIT XSD/Schematron engine. XML hints are not validation. */
export async function validateInvoiceXml(
  bytes: Buffer,
): Promise<ValidationEvidence> {
  const source_sha256 = sha256Hex(bytes);
  const jar = process.env.KOSIT_VALIDATOR_JAR;
  const scenarios = process.env.KOSIT_SCENARIOS;
  if (!jar || !scenarios)
    return {
      status: 'not_validated',
      validator: null,
      source_sha256,
      reason: 'KoSIT-Validator und Regeln sind nicht konfiguriert.',
    };
  let directory: string | undefined;
  try {
    // Reviewed official standalone 1.6.3 release. In particular, do not execute
    // 1.6.0 on untrusted XML (GHSA-hg2c-p2m3-q29m). New binaries require review.
    const validatorHash = sha256Hex(await readFile(jar));
    if (
      validatorHash !==
      '799e64befca97d4080e03608c80b85dd5a5ecc5f4ae4f35d1116ec2855b9a7c9'
    )
      return {
        status: 'error',
        validator: null,
        source_sha256,
        reason:
          'KoSIT-Binärdatei ist nicht für untrusted XML freigegeben. Unterstützt: offizielle Standalone-Version 1.6.3.',
      };
    // Restrict this execution path to UTF-8 and prohibit any document DTD/entity.
    // No uploaded document can authorize network/file access through XML entities.
    const xml = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    if (
      /<!\s*(?:DOCTYPE|ENTITY)\b/i.test(xml) ||
      /<\?xml-stylesheet\b/i.test(xml) ||
      xml.includes('\0')
    )
      return {
        status: 'invalid',
        validator: null,
        source_sha256,
        reason: 'DTD/Entities und nicht-UTF-8-XML sind nicht zugelassen.',
      };
    directory = await mkdtemp(join(tmpdir(), 'va-kosit-'));
    const input = join(directory, 'invoice.xml');
    await writeFile(input, bytes, { mode: 0o600, flag: 'wx' });
    let executionFailed = false;
    await run(
      process.env.JAVA_BIN ?? 'java',
      [
        '-Xmx256m',
        '-Djavax.xml.accessExternalDTD=',
        '-Djavax.xml.accessExternalSchema=file',
        '-Djavax.xml.accessExternalStylesheet=file',
        '-jar',
        jar,
        '-s',
        scenarios,
        '-r',
        dirname(scenarios),
        '-o',
        directory,
        input,
      ],
      { timeout: 45000, maxBuffer: limit },
    ).catch(() => {
      executionFailed = true;
    });
    const reportPath = join(directory, 'invoice-report.xml');
    const report = await readFile(reportPath);
    if (report.length > limit) throw new Error('Report limit');
    const accepted = await run(
      process.env.XMLLINT_BIN ?? 'xmllint',
      [
        '--nonet',
        '--xpath',
        `boolean(/*[local-name()='report' and namespace-uri()='${reportNamespace}'][@valid='true']/*[local-name()='assessment']/*[local-name()='accept'])`,
        reportPath,
      ],
      { timeout: 5000, maxBuffer: 4096 },
    );
    const root = await run(
      process.env.XMLLINT_BIN ?? 'xmllint',
      [
        '--nonet',
        '--xpath',
        `boolean(/*[local-name()='report' and namespace-uri()='${reportNamespace}']/*[local-name()='assessment'])`,
        reportPath,
      ],
      { timeout: 5000, maxBuffer: 4096 },
    );
    if (root.stdout.trim() !== 'true') throw new Error('Unknown report format');
    const xmlString = async (path: string, expression: string) =>
      (
        await run(
          process.env.XMLLINT_BIN ?? 'xmllint',
          ['--nonet', '--xpath', expression, path],
          { timeout: 5000, maxBuffer: 4096 },
        )
      ).stdout.trim();
    const engine = await xmlString(
      reportPath,
      "string(/*[local-name()='report']/*[local-name()='engine']/*[local-name()='name'])",
    );
    if (engine !== 'KoSIT Validator 1.6.3')
      throw new Error('Unexpected engine version');
    const configurationName = await xmlString(
      scenarios,
      "string(/*/*[local-name()='name'])",
    );
    const configurationDate = await xmlString(
      scenarios,
      "string(/*/*[local-name()='date'])",
    );
    return {
      status:
        accepted.stdout.trim() === 'true' && !executionFailed
          ? 'valid'
          : 'invalid',
      validator: 'kosit',
      source_sha256,
      report_xml: report.toString('utf8'),
      report_sha256: sha256Hex(report),
      validator_version: '1.6.3',
      validator_sha256: validatorHash,
      configuration_name: configurationName,
      configuration_date: configurationDate,
      configuration_sha256: await configurationHash(dirname(scenarios)),
      validated_at: new Date().toISOString(),
    };
  } catch {
    return {
      status: 'error',
      validator: 'kosit',
      source_sha256,
      reason:
        'KoSIT konnte kein verlässliches Prüfergebnis erzeugen. Original bleibt erhalten.',
    };
  } finally {
    if (directory) await rm(directory, { recursive: true, force: true });
  }
}

export interface EmbeddedXmlEvidence {
  filename: string;
  base64: string;
  bytes: number;
  sha256: string;
  source_sha256: string;
  extractor: string;
}

/** Extract only an identified attachment by index to an own path, never its name. */
export async function extractPdfInvoiceXml(
  path: string,
  original: Buffer,
): Promise<{ embedded_xml?: EmbeddedXmlEvidence; reason?: string }> {
  const bin = process.env.PDFDETACH_BIN;
  if (!bin) return { reason: 'PDF-XML-Extraktion nicht konfiguriert.' };
  let directory: string | undefined;
  try {
    // External tools consume a private, short-lived copy of verified bytes,
    // never a durable storage identifier or a mutable legacy original path.
    directory = await mkdtemp(join(tmpdir(), 'va-pdf-original-'));
    path = join(directory, 'original.pdf');
    await writeFile(path, original, { flag: 'wx', mode: 0o600 });
    const listing = await run(bin, ['-list', '-enc', 'UTF-8', path], {
      timeout: 15000,
      maxBuffer: 65536,
    });
    const attachments = listing.stdout
      .split('\n')
      .map((line) => /^(\d+): (.+)$/.exec(line.trim()))
      .filter((match): match is RegExpExecArray => Boolean(match));
    const invoices = attachments.filter((entry) =>
      /^(factur-x|zugferd-invoice|xrechnung|invoice)\.xml$/i.test(entry[2]),
    );
    if (invoices.length !== 1)
      return {
        reason: invoices.length
          ? 'Mehrdeutige XML-Anhänge; manuelle Prüfung erforderlich.'
          : 'Kein eindeutig benannter Rechnungs-XML-Anhang.',
      };
    // Child output is a socket on Linux, /dev/stdout cannot be opened there.
    // The file size limit (512-byte blocks) stops oversized attachments early.
    const attachment = join(directory, 'attachment.xml');
    await run(
      '/bin/sh',
      [
        '-c',
        'ulimit -f 20480 && exec "$@"',
        'sh',
        bin,
        '-save',
        invoices[0][1],
        '-o',
        attachment,
        path,
      ],
      { timeout: 15000, maxBuffer: 65536 },
    );
    const { size } = await stat(attachment);
    if (!size || size > 10 * 1024 * 1024) throw new Error('Attachment limit');
    // Poppler's version-only invocation deliberately exits 99.
    const version = await run(bin, ['-v'], {
      timeout: 5000,
      maxBuffer: 4096,
    }).catch((error: unknown) => {
      const result = error as {
        code?: number;
        stdout?: string;
        stderr?: string;
      };
      if (
        result.code !== 99 ||
        !result.stderr?.startsWith('pdfdetach version ')
      )
        throw error;
      return { stdout: result.stdout ?? '', stderr: result.stderr };
    });
    const bytes = await readFile(attachment);
    return {
      embedded_xml: {
        filename: invoices[0][2],
        base64: bytes.toString('base64'),
        bytes: bytes.length,
        sha256: sha256Hex(bytes),
        source_sha256: sha256Hex(original),
        extractor: `${version.stdout}${version.stderr}`.split('\n')[0],
      },
    };
  } catch {
    return {
      reason:
        'PDF-XML-Extraktion fehlgeschlagen oder Dateigrenze überschritten.',
    };
  } finally {
    if (directory) await rm(directory, { recursive: true, force: true });
  }
}
