import type { BankAccount, BankingInformation, Segment } from 'lib-fints' with {
  'resolution-mode': 'import',
};
import type { Library } from './engine';
import { buildSync } from 'esbuild';
import { Module } from 'node:module';
import { resolve } from 'node:path';

let testingLibrary: Library | undefined;
export const libraryLogCalls: string[] = [];
/** Jest 29's CJS runtime needs a local format conversion, not global VM flags
 * that break the existing Better Auth tests. This bundles the INSTALLED package
 * unchanged in memory. Native ESM import is separately verified after tsc. */
export function loadLibraryTesting(): Library {
  if (testingLibrary) return testingLibrary;
  const result = buildSync({
    stdin: {
      contents: "export * from 'lib-fints';",
      resolveDir: resolve(__dirname, '../../../..'),
    },
    bundle: true,
    platform: 'node',
    format: 'cjs',
    write: false,
    logLevel: 'silent',
  });
  const compiled = new Module(__filename, module);
  Object.assign(compiled, {
    fixtureConsole: Object.fromEntries(
      ['log', 'warn', 'error'].map((method) => [
        method,
        () => {
          libraryLogCalls.push(method);
        },
      ]),
    ),
  });
  (
    compiled as unknown as { _compile(code: string, filename: string): void }
  )._compile(
    "const console = module.fixtureConsole; const fetch = () => { throw new Error('Offline fixture attempted native HTTP'); };\n" +
      result.outputFiles[0].text,
    __filename,
  );
  testingLibrary = compiled.exports as Library;
  return testingLibrary;
}

export const BANK = '10020030';
export const IBAN = 'DE89370400440532013000';
export const NUMBER = '12345678';
export const CAMT_FORMAT = 'urn:iso:std:iso:20022:tech:xsd:camt.052.001.08';
export function bankInfo(decoupled = false): BankingInformation {
  return {
    systemId: 'SYSTEM01',
    bankMessages: [],
    bpd: {
      version: 1,
      countryCode: 280,
      bankId: BANK,
      bankName: 'Fixture',
      url: 'https://bank.example.com/fints',
      maxTransactionsPerMessage: 1,
      supportedLanguages: [1],
      supportedHbciVersions: [300],
      availableTanMethodIds: [900],
      supportedTanMethods: [
        {
          id: 900,
          name: 'Fixture TAN',
          version: 7,
          isDecoupled: decoupled,
          activeTanMediaCount: 0,
          activeTanMedia: [],
          tanMediaRequirement: 0,
          decoupled: decoupled
            ? {
                maxStatusRequests: 2,
                waitingSecondsBeforeFirstStatusRequest: 1,
                waitingSecondsBetweenStatusRequests: 2,
                manualConfirmationAllowed: true,
                autoConfirmationAllowed: true,
              }
            : undefined,
        },
      ],
      allowedTransactions: [
        { transId: 'HKSAL', versions: [7], tanRequired: true },
        {
          transId: 'HKCAZ',
          versions: [1],
          tanRequired: true,
          params: { supportedCamtFormats: [CAMT_FORMAT] },
        },
        { transId: 'HKKAZ', versions: [6], tanRequired: true },
      ],
    },
    upd: {
      version: 1,
      usage: 0,
      bankAccounts: [
        {
          accountNumber: NUMBER,
          bank: { country: 280, bankId: BANK },
          iban: IBAN,
          bic: 'TESTDEFFXXX',
          customerId: 'fixture',
          accountType: 'CheckingAccount' as BankAccount['accountType'],
          isSepaAccount: true,
          currency: 'EUR',
          holder1: 'Fixture',
          allowedTransactions: [
            { transId: 'HKSAL', numSignatures: 1 },
            { transId: 'HKCAZ', numSignatures: 1 },
            { transId: 'HKKAZ', numSignatures: 1 },
          ],
        },
      ],
    },
  };
}
export function encodeSegment(
  lib: Library,
  id: string,
  version: number,
  fields: Record<string, unknown>,
): string {
  return lib.encode({
    header: { segId: id, segNr: 5, version },
    ...fields,
  });
}
export function response(
  lib: Library,
  request: Buffer,
  payload = '',
  codes: number[] = [20],
  params?: string[],
): Buffer {
  const requestMessage = lib.Message.decode(
    Buffer.from(request.toString('ascii'), 'base64').toString('latin1'),
  );
  const nr = requestMessage.findSegment<Segment & { msgNr: number }>(
    'HNHBK',
  )!.msgNr;
  const message = `HNHBK:1:3+000000000000+300+DIALOG01+${nr}'${encodeSegment(lib, 'HIRMG', 2, { answers: codes.map((code) => ({ code, reference: '', text: 'Fixture', params: code === 3040 ? params : undefined })) })}${payload}HNHBS:99:1+${nr}'`;
  const framed = message.replace(
    '000000000000',
    String(message.length).padStart(12, '0'),
  );
  return Buffer.from(Buffer.from(framed, 'latin1').toString('base64'), 'ascii');
}
export function camtPayload(lib: Library, xml: string): string {
  return encodeSegment(lib, 'HICAZ', 1, {
    account: bankInfo().upd!.bankAccounts[0],
    camtDescriptor: CAMT_FORMAT,
    bookedTransactions: [Buffer.from(xml, 'utf8').toString('latin1')],
  });
}
export function tanPayload(lib: Library, optical = false): string {
  return encodeSegment(lib, 'HITAN', 7, {
    tanProcess: '4',
    orderReference: 'REF-TAN',
    challenge: optical ? 'CHLGUC 1234' : 'Bitte freigeben',
  });
}
export function minimalCamt(amount = '0.10005', iban = IBAN): string {
  return `<?xml version="1.0" encoding="UTF-8"?><Document><BkToCstmrAcctRpt><Rpt><Id>Fixture</Id><Acct><Id><IBAN>${iban}</IBAN></Id><Ccy>EUR</Ccy></Acct><Ntry><Amt Ccy="EUR">${amount}</Amt><CdtDbtInd>DBIT</CdtDbtInd><Sts>BOOK</Sts><BookgDt><Dt>2026-09-01</Dt></BookgDt></Ntry></Rpt></BkToCstmrAcctRpt></Document>`;
}
export function initialParameters(
  lib: Library,
  decoupled = false,
  media = false,
  secondAccount = false,
): string {
  const encode = (
    id: string,
    version: number,
    fields: Record<string, unknown>,
  ) => encodeSegment(lib, id, version, fields);
  const tan = {
    secFunc: 900,
    tanProcess: 2,
    methodId: 'FIXTURE',
    zkaMethod: decoupled ? 'Decoupled' : 'TAN',
    zkaVersion: '1.0',
    methodName: 'Fixture TAN',
    tanMaxLen: 10,
    format: 1,
    challengeText: 'Freigabe',
    maxChallengeLen: 2048,
    multipleTans: false,
    tanDialogOptions: 0,
    cancellation: false,
    smsAccountRequired: 0,
    customerAccountRequired: 0,
    challengeClass: false,
    challengeStructured: false,
    initMode: '00',
    tanMediaRequired: media ? 2 : 0,
    hdducRequired: false,
    activeTanMedia: media ? 2 : 0,
    ...(decoupled
      ? {
          decoupledMaxStatusRequests: 2,
          decoupledWaitBeforeFirstStatusRequest: 1,
          decoupledWaitBetweenStatusRequests: 2,
          decoupledManualConfirmationAllowed: true,
          decoupledAutoConfirmationAllowed: true,
        }
      : {}),
  };
  const upd = (number: string, iban: string) =>
    encode('HIUPD', 6, {
      account: { accountNumber: number, bank: { country: 280, bankId: BANK } },
      iban,
      customerId: 'fixture',
      accountType: 1,
      currency: 'EUR',
      accountHolder1: 'Fixture',
      accountProduct: 'Giro',
      allowedTransactions: [
        { transId: 'HKSAL', numSignatures: 1 },
        { transId: 'HKCAZ', numSignatures: 1 },
      ],
    });
  return (
    encode('HIBPA', 3, {
      bpdVersion: 1,
      bank: { country: 280, bankId: BANK },
      bankName: 'Fixture',
      maxNumTransactions: 1,
      supportedLanguages: [1],
      supportedHbciVersions: [300],
    }) +
    encode('HIPINS', 1, {
      maxTrans: 1,
      minSigs: 1,
      secClass: 1,
      params: {
        minPinLen: 1,
        maxPinLen: 99,
        maxTanLen: 99,
        textUserId: 'Login',
        textCustomerId: 'Login',
        transactions: [
          { transId: 'HKSAL', tanRequired: true },
          { transId: 'HKCAZ', tanRequired: true },
          ...(media ? [{ transId: 'HKTAB', tanRequired: false }] : []),
        ],
      },
    }) +
    encode('HITANS', 7, {
      maxTrans: 1,
      minSigs: 1,
      secClass: 1,
      params: {
        oneStepAllowed: false,
        multipleTansactions: false,
        hashMethod: 1,
        tanMethods: [tan],
      },
    }) +
    "HISALS:8:7+1+1+1+0'" +
    encode('HICAZS', 1, {
      maxTrans: 1,
      minSigs: 1,
      secClass: 1,
      params: {
        maxDays: 366,
        maxEntryCountAllowed: false,
        allAccountsAllowed: false,
        supportedCamtFormats: [CAMT_FORMAT],
      },
    }) +
    (media ? "HITABS:9:5+1+1+1+0'" : '') +
    encode('HIRMS', 2, {
      answers: [
        { code: 3920, reference: '', text: 'Verfahren', params: ['900'] },
      ],
    }) +
    encode('HIUPA', 4, {
      internalUserId: 'fixture',
      updVersion: 1,
      updUsage: 0,
    }) +
    upd(NUMBER, IBAN) +
    (secondAccount ? upd('98765432', 'DE89370400440532013001') : '') +
    encode('HISYN', 4, { systemId: 'SYSTEM01' })
  );
}
