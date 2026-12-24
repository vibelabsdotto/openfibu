import { HttpException } from '@nestjs/common';
import { SESv2Client, SendEmailCommand } from '@aws-sdk/client-sesv2';

/** Explicit SES_* env only, never the default AWS credential chain. */
export function emailConfig(env: NodeJS.ProcessEnv = process.env) {
  const accessKeyId = env.SES_ACCESS_KEY_ID?.trim();
  const secretAccessKey = env.SES_SECRET_ACCESS_KEY?.trim();
  const region = env.SES_REGION?.trim();
  const from = env.SES_FROM?.trim();
  if (
    !accessKeyId ||
    !secretAccessKey ||
    !region ||
    !from ||
    /[\r\n]/.test(accessKeyId + secretAccessKey + region + from)
  )
    throw new HttpException({ error: 'email_not_configured' }, 501);
  return { accessKeyId, secretAccessKey, region, from };
}

export type EmailResult =
  | { status: 'accepted'; messageId: string }
  | { status: 'rejected' | 'unknown' };

/** SES needs RFC 2047 for non-ASCII display names; ASCII names are quoted so
 * commas or parentheses in a company name cannot split the address. */
function encodeMailbox(mailbox: string): string {
  const match = mailbox.match(/^(.*)<([^<>]+)>$/);
  if (!match) return mailbox.trim();
  const name = match[1].trim().replace(/^"(.*)"$/, '$1');
  const address = match[2].trim();
  if (!name) return address;
  if (/^[\x20-\x7e]*$/.test(name))
    return `"${name.replace(/[\\"]/g, '\\$&')}" <${address}>`;
  // Encoded words stay below 75 characters: at most 45 UTF-8 bytes each.
  const words: string[] = [];
  let chunk = '';
  for (const char of name) {
    if (Buffer.byteLength(chunk + char) > 45) {
      words.push(chunk);
      chunk = '';
    }
    chunk += char;
  }
  words.push(chunk);
  const encoded = words
    .map((word) => `=?UTF-8?B?${Buffer.from(word).toString('base64')}?=`)
    .join(' ');
  return `${encoded} <${address}>`;
}

/** Provider acceptance is not proof of delivery. Never retry an ambiguous send. */
export async function sendEmail(
  config: ReturnType<typeof emailConfig>,
  message: {
    to: string;
    /** Sichtbare Kopien; ohne Angabe bleibt der Payload unverändert. */
    cc?: string[];
    /** Verdeckte Kopien; ohne Angabe bleibt der Payload unverändert. */
    bcc?: string[];
    /** Antwortadresse; ohne Angabe bleibt der Payload unverändert. */
    replyTo?: string;
    subject: string;
    text: string;
    attachments: Array<{
      filename: string;
      content: Buffer | string;
      contentType: string;
    }>;
  },
): Promise<EmailResult> {
  const client = new SESv2Client({
    region: config.region,
    credentials: {
      accessKeyId: config.accessKeyId,
      secretAccessKey: config.secretAccessKey,
    },
    // One submit per reserved attempt; the SDK must not retry on its own.
    maxAttempts: 1,
  });
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 20000);
  try {
    const result = await client.send(
      new SendEmailCommand({
        FromEmailAddress: encodeMailbox(config.from),
        Destination: {
          ToAddresses: [message.to],
          // Copies ride along in the same single provider call; one quota unit.
          ...(message.cc?.length ? { CcAddresses: message.cc } : {}),
          ...(message.bcc?.length ? { BccAddresses: message.bcc } : {}),
        },
        ...(message.replyTo ? { ReplyToAddresses: [message.replyTo] } : {}),
        Content: {
          Simple: {
            Subject: { Data: message.subject, Charset: 'UTF-8' },
            Body: { Text: { Data: message.text, Charset: 'UTF-8' } },
            ...(message.attachments.length
              ? {
                  Attachments: message.attachments.map((attachment) => ({
                    FileName: attachment.filename,
                    RawContent: new Uint8Array(Buffer.from(attachment.content)),
                    ContentType: attachment.contentType,
                    ContentDisposition: 'ATTACHMENT' as const,
                    ContentTransferEncoding: 'BASE64' as const,
                  })),
                }
              : {}),
          },
        },
      }),
      { abortSignal: controller.signal },
    );
    const messageId = result.MessageId;
    if (
      typeof messageId !== 'string' ||
      !/^[\x21-\x7e]{1,256}$/.test(messageId)
    )
      return { status: 'unknown' };
    return { status: 'accepted', messageId };
  } catch (error) {
    // Only a definite 4xx answer proves SES did not take the message.
    const status = (error as { $metadata?: { httpStatusCode?: unknown } })
      ?.$metadata?.httpStatusCode;
    if (
      typeof status === 'number' &&
      status >= 400 &&
      status < 500 &&
      status !== 408
    )
      return { status: 'rejected' };
    return { status: 'unknown' };
  } finally {
    clearTimeout(timeout);
    client.destroy();
  }
}
