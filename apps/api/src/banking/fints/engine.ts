import type {
  ClientResponse,
  CustomerMessage,
  Dialog,
  FinTSClient,
  FinTSConfig,
  Message,
  Segment,
} from 'lib-fints' with { 'resolution-mode': 'import' };
import { diagnose, diagnoseAsync, fail, rejectBank } from './errors';
import { dateOnly, decimal } from './statements';
import type { FintsBalance } from './types';

import type * as Fints from 'lib-fints' with { 'resolution-mode': 'import' };
export type Library = typeof Fints;
export type WireTransport = {
  send(body: Buffer): Promise<Buffer>;
  close(): void;
};
export interface RawStatement {
  format: 'camt' | 'mt940';
  bytes: Buffer;
}
export interface Response extends ClientResponse {
  rawStatements?: RawStatement[];
  exactBalance?: Omit<FintsBalance, 'account_key'>;
}
type Interaction = Dialog['currentInteraction'];
type Order = Interaction & { responseSegId: string };
type DialogHooks = {
  handlePartedMessages(
    message: CustomerMessage,
    response: Message,
    interaction: Interaction,
  ): Promise<void>;
  createCurrentCustomerMessage(): CustomerMessage;
};
type ClientHooks = {
  startCustomerOrderInteraction(interaction: Interaction): Promise<Response>;
};
type Payload = Segment & {
  account?: { accountNumber?: string; subAccountId?: string; iban?: string };
  bookedTransactions?: string | string[];
  vaRawBalance?: string;
  vaRawMt940?: Buffer;
  continuationMark?: string;
};
export const MAX_PAGES = 100;
const READ_ORDERS = new Set(['HKSPA', 'HKTAB', 'HKSAL', 'HKCAZ', 'HKKAZ']);
function hooks(dialog: Dialog): DialogHooks {
  return dialog as unknown as DialogHooks;
}
function challenge(message: Message): boolean {
  return [30, 3955, 3956, 3957].some((code) => message.hasReturnCode(code));
}
function check(message: Message, requestSegments: readonly string[]): void {
  const answers = message.getBankAnswers();
  if (
    !answers.length ||
    answers.some((a) => !Number.isInteger(a.code) || a.code < 0)
  )
    fail('fints_protocol_error', 'bank_answers_invalid');
  if (answers.some((a) => a.code >= 9000))
    rejectBank(
      answers.map((answer) => answer.code),
      requestSegments,
    );
  if (!message.findSegment('HNHBK') || !message.findSegment('HNHBS'))
    fail('fints_protocol_error', 'message_envelope_missing');
  if (message.findAllUnknownSegments('HITAN').length)
    fail('fints_protocol_error', 'unsupported_tan_segment');
  if (message.findAllUnknownSegments('HICAZ').length)
    fail('fints_protocol_error', 'unsupported_camt_segment');
  if (message.findAllUnknownSegments('HIKAZ').length)
    fail('fints_protocol_error', 'unsupported_mt940_segment');
  if (message.findAllUnknownSegments('HISAL').length)
    fail('fints_protocol_error', 'unsupported_balance_segment');
}
function binaryRange(
  bytes: Buffer,
  offset: number,
): { start: number; end: number } {
  if (bytes[offset] !== 64)
    fail('fints_protocol_error', 'binary_prefix_invalid'); // @length@data
  let cursor = offset + 1;
  let length = 0;
  while (cursor < bytes.length && bytes[cursor] >= 48 && bytes[cursor] <= 57) {
    length = length * 10 + bytes[cursor++] - 48;
    if (!Number.isSafeInteger(length) || length > bytes.length)
      fail('fints_protocol_error', 'binary_length_limit');
  }
  if (cursor === offset + 1 || bytes[cursor] !== 64)
    fail('fints_protocol_error', 'binary_length_invalid');
  const start = cursor + 1;
  const end = start + length;
  if (end > bytes.length)
    fail('fints_protocol_error', 'binary_payload_truncated');
  return { start, end };
}
/** Split the wire bytes before upstream decoding. Binary bytes never escape a
 * following separator, and a payload apostrophe is never a segment terminator. */
function splitWire(bytes: Buffer, separator: number): Buffer[] {
  const parts: Buffer[] = [];
  let start = 0;
  for (let i = 0; i < bytes.length; i++) {
    if (bytes[i] === 63) {
      // ? escapes only outside binary values
      if (++i >= bytes.length)
        fail('fints_protocol_error', 'wire_escape_truncated');
    } else if (bytes[i] === 64) {
      if (i > 0 && bytes[i - 1] !== 43 && bytes[i - 1] !== 58)
        fail('fints_protocol_error', 'binary_position_invalid');
      const range = binaryRange(bytes, i);
      if (range.end < bytes.length && ![39, 43, 58].includes(bytes[range.end]))
        fail('fints_protocol_error', 'binary_separator_invalid');
      i = range.end - 1;
    } else if (bytes[i] === separator) {
      parts.push(bytes.subarray(start, i));
      start = i + 1;
    }
  }
  parts.push(bytes.subarray(start));
  return parts;
}
function binaryField(field: Buffer): Buffer {
  const { start, end } = binaryRange(field, 0);
  if (end !== field.length)
    fail('fints_protocol_error', 'binary_trailing_bytes');
  return field.subarray(start, end);
}
function decodeWire(lib: Library, bytes: Buffer, wrapped = false): Segment[] {
  const rawSegments = splitWire(bytes, 39);
  // Every segment, including the last one, must have a real wire terminator.
  if (rawSegments.pop()!.length)
    fail('fints_protocol_error', 'segment_terminator_missing');
  const segments: Segment[] = [];
  for (let i = 0; i < rawSegments.length; i++) {
    const raw = rawSegments[i];
    const text = raw.toString('latin1');
    if (!/^[A-Z]{5,6}:\d+:\d+(?::\d+)?\+/.test(text))
      fail('fints_protocol_error', 'segment_header_invalid');
    if (text.startsWith('HNVSK:')) {
      const envelope = rawSegments[i + 1]?.toString('latin1');
      if (
        wrapped ||
        diagnose('segment_decode', () => lib.decode(`${text}'`)).header
          .segId !== 'HNVSK' ||
        !envelope?.startsWith('HNVSD:') ||
        diagnose('segment_decode', () => lib.decode(`${envelope}'`)).header
          .segId !== 'HNVSD'
      )
        fail('fints_protocol_error', 'encryption_envelope_invalid');
      const fields = splitWire(rawSegments[++i], 43);
      if (fields.length !== 2)
        fail('fints_protocol_error', 'encryption_fields_invalid');
      segments.push(...decodeWire(lib, binaryField(fields[1]), true));
      continue;
    }
    if (text.startsWith('HNVSD:'))
      fail('fints_protocol_error', 'encryption_header_missing');
    // Extract booked bytes before upstream decoding. Never reconstruct them from
    // decoded bookedTransactions, which can lose terminal apostrophes and merge
    // fields after a binary value ending in '?'.
    let booked: Buffer | undefined;
    if (text.startsWith('HIKAZ:')) {
      const fields = splitWire(raw, 43);
      if (fields.length < 2 || fields.length > 3)
        fail('fints_protocol_error', 'mt940_fields_invalid');
      booked = Buffer.from(
        fields[1].length ? binaryField(fields[1]) : Buffer.alloc(0),
      );
      if (fields[2]?.length) binaryField(fields[2]); // validate, never import pending
    }
    // Pass the actual terminator, not an unterminated segment whose final binary
    // apostrophe lib-fints 1.5.0's segment.decode would remove unconditionally.
    const decoded = diagnose('segment_decode', () =>
      lib.decode(`${text}'`),
    ) as Payload;
    if (booked !== undefined) {
      if (decoded.header.segId !== 'HIKAZ')
        fail('fints_protocol_error', 'mt940_segment_invalid');
      segments.push({ header: decoded.header, vaRawMt940: booked } as Payload);
    } else if (text.startsWith('HISAL:')) {
      segments.push({ ...decoded, vaRawBalance: text } as Payload);
    } else {
      segments.push(decoded);
    }
  }
  return segments;
}
function splitBalanceFields(raw: string): string[] {
  const fields: string[] = [];
  let start = 0;
  for (let i = 0; i < raw.length; i++) {
    if (raw[i] === '?') {
      i++;
      continue;
    }
    if (raw[i] === '+') {
      fields.push(raw.slice(start, i));
      start = i + 1;
    }
  }
  fields.push(raw.slice(start).replace(/'$/, ''));
  return fields;
}
function readBalance(segment: Payload): Omit<FintsBalance, 'account_key'> {
  if (!segment.vaRawBalance) fail('fints_protocol_error');
  const fields = splitBalanceFields(segment.vaRawBalance);
  const balance = /^([CD]):(\d+,\d*):([A-Z]{3}):(\d{8})(?::\d{6})?$/.exec(
    fields[4] || '',
  );
  if (!balance || fields[3] !== balance[3]) fail('fints_parse_error');
  const day = `${balance[4].slice(0, 4)}-${balance[4].slice(4, 6)}-${balance[4].slice(6, 8)}`;
  return {
    amount_eur: decimal(balance[2], balance[1] === 'D'),
    currency: balance[3],
    as_of: dateOnly(day),
  };
}

/**
 * lib-fints 1.5.0 exposes mutable per-instance Dialog/interaction objects.
 * Install hooks before start(), never on prototypes or global console/fetch.
 * Its native transport and lossy statement handlers are consequently unreachable.
 * Message framing and original binary extraction are validated locally. Segment
 * decoding, encoding, dialogs, TAN, BPD/UPD and request selection remain upstream
 * code. A dependency update must pass these caller-level regressions.
 */
export class FintsEngine {
  readonly config: FinTSConfig;
  private readonly client: FinTSClient;
  private dialog?: Dialog;
  private preferred = 'HKIDN';
  private messages = 0;
  private inFlight = false;
  private wireBytes = 0;
  private readonly paging = new WeakMap<
    Interaction,
    { segments: Segment[]; marks: Set<string>; pages: number }
  >();
  constructor(
    private readonly lib: Library,
    config: FinTSConfig,
    private readonly transport: WireTransport,
  ) {
    this.config = config;
    this.client = new lib.FinTSClient(config);
    (this.client as unknown as ClientHooks).startCustomerOrderInteraction =
      async (interaction) => {
        if (!READ_ORDERS.has(interaction.segId)) fail('fints_protocol_error');
        this.preferred = interaction.segId;
        const dialog = this.newDialog(false);
        dialog.addCustomerInteraction(interaction);
        await diagnoseAsync('dialog_start', () => dialog.start());
        return this.response();
      };
  }
  private newDialog(sync: boolean): Dialog {
    if (this.dialog && !this.dialog.hasEnded) fail('fints_invalid_state');
    const dialog = diagnose(
      'dialog_create',
      () => new this.lib.Dialog(this.config, sync),
    );
    this.dialog = dialog;
    dialog.httpClient = {
      sendMessage: (message: CustomerMessage) => this.send(message),
    } as Dialog['httpClient'];
    hooks(dialog).handlePartedMessages = (_message, response, interaction) =>
      this.collectPages(dialog, response, interaction);
    const add = dialog.addCustomerInteraction.bind(dialog);
    dialog.addCustomerInteraction = (interaction, afterCurrent = false) => {
      if (!READ_ORDERS.has(interaction.segId)) fail('fints_protocol_error');
      this.prepare(interaction);
      add(interaction, afterCurrent);
    };
    return dialog;
  }
  private prepare(interaction: Interaction): void {
    const handler = interaction as unknown as {
      handleResponse(message: Message, response: Response): void;
    };
    if (['HKCAZ', 'HKKAZ'].includes(interaction.segId)) {
      handler.handleResponse = (message, response) => {
        const camt = interaction.segId === 'HKCAZ';
        const segments = message.findAllSegments<Payload>(
          camt ? 'HICAZ' : 'HIKAZ',
        );
        if (!segments.length && !message.hasReturnCode(3010))
          fail('fints_protocol_error');
        if (camt) {
          const docs = segments.flatMap((s) => {
            if (s.bookedTransactions === undefined) return [];
            if (
              !Array.isArray(s.bookedTransactions) ||
              s.bookedTransactions.some((v) => typeof v !== 'string' || !v)
            )
              fail('fints_protocol_error');
            return s.bookedTransactions;
          });
          response.rawStatements = docs.map((v) => ({
            format: 'camt',
            bytes: Buffer.from(v, 'latin1'),
          }));
        } else {
          const portions = segments.map((s) => {
            if (!Buffer.isBuffer(s.vaRawMt940)) fail('fints_protocol_error');
            return s.vaRawMt940;
          });
          // HIKAZ pages form a continuous stream. This byte-concatenation does not
          // change line endings, encoding or bytes at the page boundaries.
          const bytes = Buffer.concat(portions);
          response.rawStatements = bytes.length
            ? [{ format: 'mt940', bytes }]
            : [];
        }
      };
    } else if (interaction.segId === 'HKSAL') {
      handler.handleResponse = (message, response) => {
        const balances = message.findAllSegments('HISAL');
        if (balances.length !== 1) fail('fints_protocol_error');
        const balance = balances[0] as Payload;
        const expected = this.config.getBankAccount(
          (interaction as Interaction & { accountNumber: string })
            .accountNumber,
        );
        if (
          !balance.account ||
          (balance.account.iban && balance.account.iban !== expected.iban) ||
          (balance.account.accountNumber &&
            balance.account.accountNumber !== expected.accountNumber) ||
          (!balance.account.iban && !balance.account.accountNumber)
        )
          fail('fints_protocol_error');
        response.exactBalance = readBalance(balance);
      };
    }
  }
  private async send(message: CustomerMessage): Promise<Message> {
    if (++this.messages > 300) fail('fints_limit_exceeded');
    const encoded = diagnose('message_encode', () => message.encode());
    let raw: Buffer;
    this.inFlight = true;
    try {
      raw = await diagnoseAsync('transport_send', () =>
        this.transport.send(
          Buffer.from(
            Buffer.from(encoded, 'latin1').toString('base64'),
            'ascii',
          ),
        ),
      );
    } finally {
      this.inFlight = false;
    }
    this.wireBytes += raw.length;
    if (this.wireBytes > 64 * 1024 * 1024) fail('fints_limit_exceeded');
    const body = raw.toString('latin1').replace(/[\r\n\t ]/g, '');
    if (
      !body ||
      !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(
        body,
      )
    )
      fail('fints_protocol_error', 'response_base64_invalid');
    const bytes = Buffer.from(body, 'base64');
    if (bytes.toString('base64') !== body)
      fail('fints_protocol_error', 'response_base64_noncanonical');
    const response = diagnose(
      'message_decode',
      () => new this.lib.Message(decodeWire(this.lib, bytes)),
    );
    diagnose('response_validate', () =>
      check(
        response,
        message.segments.map((segment) => segment.header.segId),
      ),
    );
    const header = response.findSegment<
      Segment & { messageLength: number; msgNr: number; dialogId: string }
    >('HNHBK')!;
    const sent = message.findSegment<
      Segment & { msgNr: number; dialogId: string }
    >('HNHBK')!;
    const trailer = response.findSegment<Segment & { msgNr: number }>('HNHBS')!;
    if (header.messageLength !== bytes.length)
      fail('fints_protocol_error', 'message_length_mismatch');
    if (header.msgNr !== sent.msgNr)
      fail('fints_protocol_error', 'header_number_mismatch');
    if (trailer.msgNr !== sent.msgNr)
      fail('fints_protocol_error', 'trailer_number_mismatch');
    if (sent.dialogId !== '0' && header.dialogId !== sent.dialogId)
      fail('fints_protocol_error', 'dialog_id_mismatch');
    return response;
  }
  private async collectPages(
    dialog: Dialog,
    original: Message,
    interaction: Interaction,
  ): Promise<void> {
    const order = interaction as Order;
    if (!order.responseSegId) return;
    let page = original;
    const state = this.paging.get(interaction) ?? {
      segments: [],
      marks: new Set<string>(),
      pages: 0,
    };
    this.paging.set(interaction, state);
    while (true) {
      check(page, [order.segId]);
      if (challenge(page)) {
        // Data and an unresolved authorization in one response are ambiguous.
        if (page.findAllSegments(order.responseSegId).length)
          fail('fints_protocol_error');
        original.segments = page.segments;
        return;
      }
      const parts = page.findAllSegments(order.responseSegId);
      if (state.segments.length && !parts.length && !page.hasReturnCode(3010))
        fail('fints_protocol_error');
      if (++state.pages > MAX_PAGES) fail('fints_limit_exceeded');
      state.segments.push(...parts);
      const more = page.getBankAnswers().filter((a) => a.code === 3040);
      if (!more.length) {
        original.segments = [
          ...page.segments.filter(
            (s) => s.header.segId !== order.responseSegId,
          ),
          ...state.segments,
        ];
        this.paging.delete(interaction);
        return;
      }
      if (
        more.length !== 1 ||
        !parts.length ||
        more[0].params?.length !== 1 ||
        !more[0].params[0]
      )
        fail('fints_protocol_error');
      const mark = more[0].params[0];
      if (state.pages >= MAX_PAGES) fail('fints_limit_exceeded');
      if (state.marks.has(mark)) fail('fints_protocol_error');
      state.marks.add(mark);
      // A new upstream message updates header, trailer and signature numbers;
      // never resend a previous TAN or reuse the first page's signed message.
      const next = hooks(dialog).createCurrentCustomerMessage();
      const request = next.findSegment<Payload>(interaction.segId);
      if (!request) fail('fints_protocol_error');
      request.continuationMark = mark;
      page = await dialog.httpClient.sendMessage(next);
    }
  }
  private response(): Response {
    return diagnose('dialog_response', () => this.readResponse());
  }
  private readResponse(): Response {
    const dialog = this.dialog;
    if (!dialog) fail('fints_invalid_state');
    const rejected = [...dialog.responses.entries()].filter(
      ([, r]) => !r.success || r.bankAnswers.some((a) => a.code >= 9000),
    );
    if (rejected.length)
      rejectBank(
        rejected.flatMap(([, r]) => r.bankAnswers.map((answer) => answer.code)),
        rejected.map(([segment]) => segment),
        'dialog_response',
      );
    if (!dialog.hasEnded) {
      const current = dialog.responses.get(dialog.currentInteraction?.segId);
      if (current?.requiresTan) return current;
      fail('fints_protocol_error', 'dialog_open_without_challenge');
    }
    const result = dialog.responses.get(this.preferred);
    if (!result) fail('fints_protocol_error', 'dialog_result_missing');
    if (result.requiresTan)
      fail('fints_protocol_error', 'dialog_ended_with_challenge');
    return result;
  }
  async synchronize(): Promise<Response> {
    this.preferred = 'HKIDN';
    const dialog = this.newDialog(true);
    await diagnoseAsync('dialog_start', () => dialog.start());
    return this.response();
  }
  async balance(accountNumber: string): Promise<Response> {
    return await this.client.getAccountBalance(accountNumber);
  }
  async statements(
    accountNumber: string,
    from: string,
    to: string,
  ): Promise<Response> {
    return await this.client.getAccountStatements(
      accountNumber,
      new Date(`${from}T12:00:00Z`),
      new Date(`${to}T12:00:00Z`),
      true,
    );
  }
  async resume(reference: string, tan?: string): Promise<Response> {
    if (!this.dialog) fail('fints_invalid_state');
    const dialog = this.dialog;
    await diagnoseAsync('dialog_resume', () => dialog.continue(reference, tan));
    return this.response();
  }
  async close(): Promise<void> {
    const dialog = this.dialog;
    const deadline = setTimeout(() => this.transport.close(), 2_000);
    deadline.unref();
    try {
      if (this.inFlight) this.transport.close();
      else if (dialog && !dialog.hasEnded && dialog.dialogId !== '0') {
        const end = dialog.interactions.findIndex((i) => i.segId === 'HKEND');
        if (end >= 0) {
          dialog.currentInteractionIndex = end;
          const ending = dialog.httpClient.sendMessage(
            hooks(dialog).createCurrentCustomerMessage(),
          );
          this.config.pin = undefined;
          this.config.userId = undefined;
          await ending;
        }
      }
    } finally {
      clearTimeout(deadline);
      this.transport.close();
      this.config.pin = undefined;
      this.config.userId = undefined;
      this.config.bankingInformation = {
        systemId: '0',
        bankMessages: [],
      };
      if (dialog) {
        dialog.interactions.length = 0;
        dialog.responses.clear();
        dialog.hasEnded = true;
      }
      this.dialog = undefined;
    }
  }
}
