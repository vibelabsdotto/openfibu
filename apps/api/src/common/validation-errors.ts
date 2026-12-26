import { BadRequestException, type ValidationError } from '@nestjs/common';

export interface FieldError {
  /** Path in the request body, for example `management.0.name`. */
  field: string;
  message: string;
}

/** class-validator texts are English and name the rule, not the fix. Values
 * from the request are never repeated. */
function text(rule: string, original: string): string {
  const after = (marker: string) => original.split(marker)[1]?.trim() ?? '';
  switch (rule) {
    case 'whitelistValidation':
      return 'Dieses Feld gibt es nicht.';
    case 'isNotEmpty':
      return 'Darf nicht leer sein.';
    case 'isDefined':
      return 'Fehlt.';
    case 'isString':
      return 'Text erwartet.';
    case 'isBoolean':
      return 'true oder false erwartet.';
    case 'isInt':
      return 'Ganze Zahl erwartet.';
    case 'isNumber': {
      const places = /decimal places (\d+)/.exec(original)?.[1];
      return places
        ? `Zahl mit höchstens ${places} Nachkommastellen erwartet.`
        : 'Zahl erwartet.';
    }
    case 'min':
      return `Mindestens ${after('less than')}.`;
    case 'max':
      return `Höchstens ${after('greater than')}.`;
    case 'maxLength':
      return `Höchstens ${/\d+/.exec(after('shorter than'))?.[0] ?? ''} Zeichen.`;
    case 'arrayMaxSize':
      return `Höchstens ${/\d+/.exec(after('more than'))?.[0] ?? ''} Einträge.`;
    case 'isArray':
      return 'Liste erwartet.';
    case 'isObject':
    case 'nestedValidation':
      return 'Objekt erwartet.';
    case 'isUuid':
      return 'ID (UUID) erwartet.';
    case 'isEmail':
      return 'E-Mail-Adresse erwartet.';
    case 'isIso8601':
      return 'Datum als JJJJ-MM-TT erwartet.';
    case 'isIn':
    case 'isEnum':
      return `Erlaubt: ${after('following values:')}.`;
    case 'matches':
      return original.includes('\\d{4}-\\d{2}-\\d{2}')
        ? 'Datum als JJJJ-MM-TT erwartet.'
        : 'Falsches Format.';
    default:
      return 'Falsches Format.';
  }
}

/** The first thing to correct per field, children with their path. */
export function fieldErrors(
  errors: readonly ValidationError[],
  path = '',
): FieldError[] {
  return errors.flatMap((e) => {
    const field = path ? `${path}.${e.property}` : e.property;
    const rules = Object.entries(e.constraints ?? {});
    const missing = e.value === undefined && e.target && rules.length > 0;
    // A missing value breaks every rule at once.
    const unknown = rules.some(([rule]) => rule === 'whitelistValidation');
    const messages =
      missing && !unknown
        ? ['Fehlt.']
        : [...new Set(rules.map(([rule, original]) => text(rule, original)))];
    return [
      ...(messages.length ? [{ field, message: pick(messages) }] : []),
      ...fieldErrors(e.children ?? [], field),
    ];
  });
}

/** A wrong type breaks the length and range rules too: name the type only. */
const pick = (messages: string[]): string =>
  messages.find((m) => /erwartet\.$|^Erlaubt|^Dieses|^Darf/.test(m)) ??
  messages.join(' ');

export const validationException = (
  errors: ValidationError[],
): BadRequestException => {
  const fields = fieldErrors(errors);
  return new BadRequestException({
    error: 'bad_request',
    message: `Bitte prüfen: ${fields.map((f) => `${f.field} (${f.message.replace(/\.$/, '')})`).join(', ')}.`,
    fields,
  });
};
