"use client";

import { formatDate, formatMinor, EMPTY } from "@/lib/format";
import { useEffect, useState, type ComponentProps, type ReactNode } from "react";
import { PackageIcon, PlusIcon, Trash2Icon } from "lucide-react";
import { cn } from "@/lib/utils";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import {
  Field,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLabel,
  FieldLegend,
  FieldSet,
} from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Separator } from "@/components/ui/separator";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Combobox,
  ComboboxContent,
  ComboboxEmpty,
  ComboboxInput,
  ComboboxItem,
  ComboboxList,
  ComboboxTrigger,
} from "@/components/ui/combobox";
import { invoiceError, invoiceRequest } from "@/lib/invoice-api";
import {
  blankItem,
  duePreview,
  isIsoDate,
  isZeroTaxRegime,
  minorInput,
  parseMinor,
  previewTotals,
  type Discount,
  type DocumentSettings,
  type DraftForm,
  type FieldIssue,
  type InvoiceContact,
  type ItemForm,
} from "@/lib/invoices";

export function fieldErrors(issues: FieldIssue[], path: string) {
  return issues.filter(
    (issue) => issue.path === path || issue.path.startsWith(`${path}.`),
  );
}

export function InvoiceInput({
  path,
  label,
  issues,
  value,
  onValue,
  compactLabel = false,
  ...props
}: {
  path: string;
  label: string;
  issues: FieldIssue[];
  value: string;
  onValue: (value: string) => void;
  compactLabel?: boolean;
} & Omit<ComponentProps<typeof Input>, "value" | "onChange">) {
  const errors = fieldErrors(issues, path);
  return (
    <Field
      data-invalid={!!errors.length}
      data-disabled={props.disabled}
      className="min-w-0"
    >
      <FieldLabel
        htmlFor={`invoice-${path}`}
        className={cn(compactLabel && "@2xl/items:sr-only")}
      >
        {label}
      </FieldLabel>
      <Input
        id={`invoice-${path}`}
        value={value}
        autoComplete="off"
        aria-invalid={!!errors.length}
        aria-describedby={errors.length ? `error-${path}` : undefined}
        onChange={(e) => onValue(e.target.value)}
        {...props}
      />
      {errors.length > 0 && <FieldError id={`error-${path}`} errors={errors} />}
    </Field>
  );
}

export function InvoiceTextarea({
  path,
  label,
  issues,
  value,
  onValue,
  ...props
}: {
  path: string;
  label: string;
  issues: FieldIssue[];
  value: string;
  onValue: (value: string) => void;
} & Omit<ComponentProps<typeof Textarea>, "value" | "onChange">) {
  const errors = fieldErrors(issues, path);
  return (
    <Field
      data-invalid={!!errors.length}
      data-disabled={props.disabled}
      className="min-w-0"
    >
      <FieldLabel htmlFor={`invoice-${path}`}>{label}</FieldLabel>
      <Textarea
        id={`invoice-${path}`}
        value={value}
        aria-invalid={!!errors.length}
        aria-describedby={errors.length ? `error-${path}` : undefined}
        onChange={(event) => onValue(event.target.value)}
        {...props}
      />
      {errors.length > 0 && <FieldError id={`error-${path}`} errors={errors} />}
    </Field>
  );
}

type SelectOption = {
  value: string;
  label: string;
  group?: string;
  disabled?: boolean;
};
export function InvoiceSelect({
  id,
  label,
  value,
  onValue,
  options,
  issues = [],
  placeholder = "Bitte wählen",
  disabled = false,
  compactLabel = false,
}: {
  id: string;
  label: string;
  value: string;
  onValue: (value: string) => void;
  options: SelectOption[];
  issues?: FieldIssue[];
  placeholder?: string;
  disabled?: boolean;
  compactLabel?: boolean;
}) {
  const errors = fieldErrors(issues, id);
  const groups = [...new Set(options.map((option) => option.group ?? ""))];
  return (
    <Field
      data-invalid={!!errors.length}
      data-disabled={disabled}
      className="min-w-0"
    >
      <FieldLabel
        htmlFor={`invoice-${id}`}
        className={cn(compactLabel && "@2xl/items:sr-only")}
      >
        {label}
      </FieldLabel>
      <Select
        items={options}
        value={value || null}
        onValueChange={(value) => onValue(value ?? "")}
        disabled={disabled}
      >
        <SelectTrigger
          id={`invoice-${id}`}
          className="w-full min-w-0"
          aria-invalid={!!errors.length}
          aria-describedby={errors.length ? `error-${id}` : undefined}
        >
          <SelectValue placeholder={placeholder} />
        </SelectTrigger>
        <SelectContent alignItemWithTrigger={false}>
          {groups.map((group) => (
            <SelectGroup key={group}>
              {group && <SelectLabel>{group}</SelectLabel>}
              {options
                .filter((option) => (option.group ?? "") === group)
                .map((option) => (
                  <SelectItem
                    key={option.value}
                    value={option.value}
                    disabled={option.disabled}
                  >
                    <span className="whitespace-normal break-words">
                      {option.label}
                    </span>
                  </SelectItem>
                ))}
            </SelectGroup>
          ))}
        </SelectContent>
      </Select>
      {errors.length > 0 && <FieldError id={`error-${id}`} errors={errors} />}
    </Field>
  );
}

export function ContactPicker({
  path,
  label,
  contacts,
  value,
  onValue,
  issues,
  disabled,
}: {
  path: string;
  label: string;
  contacts: InvoiceContact[];
  value: string;
  onValue: (value: string) => void;
  issues: FieldIssue[];
  disabled: boolean;
}) {
  const options = contacts.map((contact) => ({
    value: contact.id,
    label: contact.display_name,
  }));
  const selected =
    options.find((option) => option.value === value) ??
    (value
      ? { value, label: "Gespeicherter Kontakt, aktuell nicht verfügbar" }
      : null);
  const errors = fieldErrors(issues, path);
  return (
    <Field
      data-invalid={!!errors.length}
      data-disabled={disabled}
      className="min-w-0"
    >
      <FieldLabel htmlFor={`invoice-${path}`}>{label}</FieldLabel>
      <Combobox
        items={options}
        value={selected}
        onValueChange={(item) => onValue(item?.value ?? "")}
        itemToStringLabel={(item) => item.label}
        itemToStringValue={(item) => item.value}
        isItemEqualToValue={(a, b) => a.value === b.value}
        disabled={disabled}
      >
        <ComboboxInput
          id={`invoice-${path}`}
          placeholder="Kontakt suchen"
          className="w-full min-w-0"
          showClear
          aria-invalid={!!errors.length}
          aria-describedby={errors.length ? `error-${path}` : undefined}
          disabled={disabled}
        />
        <ComboboxContent>
          <ComboboxEmpty>Kein Kontakt gefunden.</ComboboxEmpty>
          <ComboboxList>
            {(item) => (
              <ComboboxItem key={item.value} value={item}>
                <span className="min-w-0 break-words">{item.label}</span>
              </ComboboxItem>
            )}
          </ComboboxList>
        </ComboboxContent>
      </Combobox>
      {errors.length > 0 && <FieldError id={`error-${path}`} errors={errors} />}
    </Field>
  );
}

/** The payment-term part of a form; drafts, quotes and templates share it. */
export type PaymentTermsForm = Pick<
  DraftForm,
  "terms_kind" | "terms_days" | "terms_due" | "terms_text"
> & { issue_date?: string };
type PaymentKind = Exclude<DraftForm["terms_kind"], "">;
const PAYMENT_KINDS: PaymentKind[] = ["relative", "fixed", "custom"];
const PAYMENT_KIND_LABELS: Record<PaymentKind, string> = {
  relative: "In Tagen",
  fixed: "Festes Datum",
  custom: "Individuell",
};

export function PaymentFields<F extends PaymentTermsForm>({
  form,
  onChange,
  issues,
  disabled,
  showDuePreview = true,
  kinds = PAYMENT_KINDS,
  customDueDate = true,
  allowNone = true,
}: {
  form: F;
  onChange: (form: F) => void;
  issues: FieldIssue[];
  disabled: boolean;
  /** Off where the due date follows from a later invoice date (quotes, templates). */
  showDuePreview?: boolean;
  /** Templates store no fixed date: they offer only "In Tagen" and "Individuell". */
  kinds?: PaymentKind[];
  /** Templates store no due date with an individual agreement. */
  customDueDate?: boolean;
  /** False where a payment term is required (templates). */
  allowNone?: boolean;
}) {
  const due = showDuePreview
    ? duePreview({ ...form, issue_date: form.issue_date ?? "" })
    : null;
  const difference =
    due && isIsoDate(form.issue_date ?? "")
      ? (Date.parse(`${due}T00:00:00Z`) -
          Date.parse(`${form.issue_date}T00:00:00Z`)) /
        86400000
      : null;
  const kindErrors = fieldErrors(issues, "payment_terms").filter(
    (issue) => issue.path === "payment_terms",
  );
  return (
    <FieldSet disabled={disabled} className="@container/terms min-w-0 gap-3">
      <FieldLegend variant="label">Zahlungsziel</FieldLegend>
      <ToggleGroup
        aria-label="Art des Zahlungsziels"
        variant="outline"
        size="sm"
        value={form.terms_kind ? [form.terms_kind] : []}
        onValueChange={(value) => {
          // Templates always carry a payment term: a second click keeps the kind.
          if (!value[0] && !allowNone) return;
          onChange({
            ...form,
            terms_kind: (value[0] ?? "") as DraftForm["terms_kind"],
          });
        }}
        disabled={disabled}
        className="flex-wrap"
      >
        {kinds.map((kind) => (
          <ToggleGroupItem key={kind} className="text-muted-foreground aria-pressed:text-foreground aria-pressed:border-foreground/30" value={kind}>
            {PAYMENT_KIND_LABELS[kind]}
          </ToggleGroupItem>
        ))}
      </ToggleGroup>
      {kindErrors.length > 0 && <FieldError errors={kindErrors} />}
      <FieldGroup className="grid gap-4 @lg/terms:grid-cols-2">
        {form.terms_kind === "relative" && (
          <InvoiceInput
            path="payment_terms.days"
            label="Tage ab Rechnungsdatum"
            inputMode="numeric"
            value={form.terms_days}
            onValue={(terms_days) => onChange({ ...form, terms_days })}
            issues={issues}
            disabled={disabled}
          />
        )}
        {(form.terms_kind === "fixed" || (form.terms_kind === "custom" && customDueDate)) && (
          <InvoiceInput
            path="payment_terms.due_date"
            label={form.terms_kind === "custom" ? "Fällig am, optional" : "Fällig am"}
            type="date"
            value={form.terms_due}
            onValue={(terms_due) => onChange({ ...form, terms_due })}
            issues={issues}
            disabled={disabled}
          />
        )}
        <InvoiceInput
          path="payment_terms.text"
          label={form.terms_kind === "custom" ? "Vereinbarung" : "Zahlungshinweis, optional"}
          value={form.terms_text}
          onValue={(terms_text) => onChange({ ...form, terms_text })}
          issues={issues}
          disabled={disabled}
          maxLength={2000}
        />
      </FieldGroup>
      {showDuePreview && form.terms_kind && due && (
        <FieldDescription>
          Fällig am {formatDate(due)}
          {difference !== null && difference >= 0
            ? `, ${difference} Tage nach Rechnungsdatum`
            : ""}
        </FieldDescription>
      )}
    </FieldSet>
  );
}

export function InvoiceDiscountFields({
  path,
  label,
  value,
  onChange,
  currency,
  disabled,
  issues,
}: {
  path: string;
  label: string;
  value?: Discount | null;
  onChange: (discount: Discount | null) => void;
  currency: string;
  disabled: boolean;
  issues: FieldIssue[];
}) {
  return value ? (
    <FieldGroup className="grid items-end gap-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto]">
      <InvoiceSelect
        id={`${path}.kind`}
        label={label}
        value={value.kind}
        onValue={(kind) =>
          onChange({ ...value, kind: kind as Discount["kind"] })
        }
        issues={issues}
        disabled={disabled}
        options={[
          { value: "percent", label: "Prozent" },
          { value: "amount", label: `Betrag in ${currency}` },
        ]}
      />
      <InvoiceInput
        path={`${path}.value`}
        label={value.kind === "percent" ? "Rabatt, %" : `Rabatt, ${currency}`}
        value={value.value}
        onValue={(amount) => onChange({ ...value, value: amount })}
        issues={issues}
        disabled={disabled}
        inputMode="decimal"
      />
      <Button
        type="button"
        variant="ghost"
        size="sm"
        className="w-fit"
        disabled={disabled}
        onClick={() => onChange(null)}
      >
        {label} entfernen
      </Button>
      <FieldError errors={issues.filter((issue) => issue.path === path)} />
    </FieldGroup>
  ) : (
    <Button
      type="button"
      variant="ghost"
      size="sm"
      className="w-fit"
      disabled={disabled}
      onClick={() => onChange({ kind: "percent", value: "" })}
    >
      {label} hinzufügen
    </Button>
  );
}

type Article = {
  id: string;
  name: string;
  description: string;
  unit: string;
  net_price: number;
  tax_rate: string | number;
  active: boolean;
};
function ArticlePicker({
  disabled,
  currency,
  onChoose,
}: {
  disabled: boolean;
  currency: string;
  onChoose: (article: Article) => void;
}) {
  const [open, setOpen] = useState(false);
  const [articles, setArticles] = useState<Article[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    if (!open) return;
    let active = true;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 15000);
    invoiceRequest<Article[]>("/v1/articles?active=true", {
      signal: controller.signal,
    })
      .then((rows) => {
        if (
          !Array.isArray(rows) ||
          rows.some(
            (article) =>
              !article ||
              typeof article.id !== "string" ||
              typeof article.name !== "string" ||
              typeof article.description !== "string" ||
              typeof article.unit !== "string" ||
              !Number.isSafeInteger(article.net_price) ||
              article.net_price < 0 ||
              ![0, 7, 19].includes(Number(article.tax_rate)),
          )
        )
          throw new Error("Die Produktliste konnte nicht bestätigt werden.");
        if (active) {
          setArticles(rows.filter((article) => article.active));
          setError(null);
        }
      })
      .catch((error) => {
        if (active) setError(invoiceError(error));
      })
      .finally(() => clearTimeout(timeout));
    return () => {
      active = false;
      clearTimeout(timeout);
      controller.abort();
    };
  }, [open, revision]);
  return (
    <Combobox<Article>
      items={articles ?? []}
      value={null}
      open={open}
      onOpenChange={setOpen}
      disabled={disabled}
      itemToStringLabel={(article) => article?.name ?? ""}
      itemToStringValue={(article) => article?.id ?? ""}
      onValueChange={(article) => {
        if (article) {
          onChoose(article);
          setOpen(false);
        }
      }}
    >
      <ComboboxTrigger
        render={<Button type="button" variant="outline" size="sm" />}
        disabled={disabled}
      >
        <PackageIcon data-icon="inline-start" />
        Aus Produkten
      </ComboboxTrigger>
      <ComboboxContent className="w-80 max-w-(--available-width)">
        <ComboboxInput
          aria-label="Produkt suchen"
          placeholder="Produkt suchen …"
          showTrigger={false}
        />
        {error ? (
          <Alert variant="destructive">
            <AlertTitle>Produkte nicht geladen</AlertTitle>
            <AlertDescription>
              {error}
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setRevision((value) => value + 1)}
              >
                Erneut laden
              </Button>
            </AlertDescription>
          </Alert>
        ) : !articles ? (
          <p role="status" className="p-3 text-sm text-muted-foreground">
            Produkte werden geladen …
          </p>
        ) : (
          <>
            <ComboboxEmpty>Keine aktiven Produkte.</ComboboxEmpty>
            <ComboboxList>
              {(article) => (
                <ComboboxItem key={article.id} value={article}>
                  <span className="flex min-w-0 flex-col gap-1">
                    <span className="break-words">{article.name}</span>
                    <span className="text-xs text-muted-foreground">
                      {formatMinor(article.net_price, currency)} netto /{" "}
                      {article.unit}
                    </span>
                  </span>
                </ComboboxItem>
              )}
            </ComboboxList>
          </>
        )}
      </ComboboxContent>
    </Combobox>
  );
}

/** Switching price display never rounds or overwrites canonical net prices. */
function grossPrice(item: ItemForm) {
  try {
    if (!["0", "7", "19"].includes(item.tax_rate)) return "";
    const value =
      parseMinor(item.price) * (BigInt(100) + BigInt(item.tax_rate));
    return `${value / BigInt(1000000)},${
      String(value % BigInt(1000000))
        .padStart(6, "0")
        .replace(/0+$/, "") || "00"
    }`;
  } catch {
    return "";
  }
}

function InvoiceItemFields({
  item,
  index,
  onChange,
  onRemove,
  removable,
  settings,
  issues,
  disabled,
  gross,
  hidden,
  extras,
}: {
  item: ItemForm;
  index: number;
  onChange: (item: ItemForm) => void;
  onRemove: () => void;
  removable: boolean;
  settings: DocumentSettings;
  issues: FieldIssue[];
  disabled: boolean;
  gross: boolean;
  hidden: readonly ItemFieldName[];
  extras?: ReactNode;
}) {
  const path = `items.${index}`;
  const [descriptionOpen, setDescriptionOpen] = useState(!!item.description);
  const [periodOpen, setPeriodOpen] = useState(
    !!item.service_period_start || !!item.service_period_end,
  );
  const [grossEdit, setGrossEdit] = useState<{
    text: string;
    invalid: boolean;
    rate: string;
  } | null>(null);
  const currency = settings.currency ?? "EUR";
  const totals = previewTotals([item]);
  function update<K extends keyof ItemForm>(key: K, value: ItemForm[K]) {
    onChange({ ...item, [key]: value });
  }
  function changeGross(text: string) {
    // SCALE=6 gross keeps every exact product of SCALE=4 net and an integer tax rate.
    // Reject non-representable net values rather than silently rounding a price.
    const normalized = text.trim().replace(",", ".");
    const match = /^(\d+)(?:\.(\d{1,6}))?$/.exec(normalized);
    if (!match || !["0", "7", "19"].includes(item.tax_rate)) {
      setGrossEdit({ text, invalid: !!text, rate: item.tax_rate });
      onChange({ ...item, price: "", price_error: text ? "Bitte einen gültigen Bruttopreis angeben." : undefined });
      return;
    }
    const scaled =
      BigInt(match[1]) * BigInt(1000000) +
      BigInt((match[2] ?? "").padEnd(6, "0"));
    const divisor = BigInt(100) + BigInt(item.tax_rate);
    const minor = scaled / divisor;
    if (
      scaled % divisor !== BigInt(0) ||
      minor > BigInt(Number.MAX_SAFE_INTEGER)
    ) {
      setGrossEdit({ text, invalid: true, rate: item.tax_rate });
      onChange({ ...item, price: "", price_error: "Dieser Bruttopreis ergibt keinen exakten Nettopreis. Bitte netto eingeben." });
      return;
    }
    setGrossEdit({ text, invalid: false, rate: item.tax_rate });
    onChange({ ...item, price: minorInput(Number(minor)), price_error: undefined });
  }
  const priceIssues =
    gross && grossEdit?.invalid
      ? [
          ...issues,
          {
            path: `${path}.net_price`,
            message:
              "Dieser Bruttopreis ergibt keinen exakten Nettopreis. Bitte netto eingeben.",
          },
        ]
      : issues;
  const showDescription =
    descriptionOpen ||
    !!item.description ||
    fieldErrors(issues, `${path}.description`).length > 0;
  // Hidden fields only lose their add button; saved values stay visible and editable.
  const canAddPeriod = !hidden.includes("service_period");
  const canAddDiscount = !hidden.includes("discount");
  const showPeriod =
    periodOpen || !!item.service_period_start || !!item.service_period_end;
  const showExemption =
    (item.tax_rate === "0" && !isZeroTaxRegime(settings)) ||
    (!!item.tax_exemption_reason &&
      item.tax_exemption_reason !== settings.tax_exemption_reason);
  return (
    <FieldSet disabled={disabled} className="min-w-0 gap-3 py-4">
      <FieldLegend className="sr-only">Position {index + 1}</FieldLegend>
      <div className={itemGrid}>
        <div className="col-span-6 min-w-0 @2xl/items:col-span-1">
          <InvoiceInput
            path={`${path}.name`}
            label="Leistung"
            value={item.name ?? ""}
            onValue={(value) => update("name", value)}
            issues={issues}
            disabled={disabled}
            compactLabel
            maxLength={500}
          />
        </div>
        <div className="col-span-3 min-w-0 @2xl/items:col-span-1">
          <InvoiceInput
            path={`${path}.net_price`}
            label={gross ? "Preis brutto" : "Preis netto"}
            value={gross ? (grossEdit?.rate === item.tax_rate ? grossEdit.text : grossPrice(item)) : item.price}
            onValue={(value) => {
              if (gross) changeGross(value);
              else {
                setGrossEdit(null);
                onChange({ ...item, price: value, price_error: undefined });
              }
            }}
            issues={priceIssues}
            disabled={
              disabled || (gross && !["0", "7", "19"].includes(item.tax_rate))
            }
            compactLabel
            inputMode="decimal"
            placeholder="0,00"
          />
        </div>
        <div className="col-span-3 min-w-0 @2xl/items:col-span-1">
          <InvoiceSelect
            id={`${path}.tax_rate`}
            label="Steuersatz"
            value={item.tax_rate}
            onValue={(value) => {
              setGrossEdit(null);
              onChange({ ...item, tax_rate: value });
            }}
            issues={issues}
            disabled={disabled || isZeroTaxRegime(settings)}
            compactLabel
            placeholder="Satz"
            options={[
              { value: "19", label: "19 %" },
              { value: "7", label: "7 %" },
              // 0 % is not issuable yet; keep it only for saved values.
              ...(item.tax_rate === "0" || isZeroTaxRegime(settings)
                ? [{ value: "0", label: "0 %" }]
                : []),
            ]}
          />
        </div>
        <div className="col-span-2 min-w-0 @2xl/items:col-span-1">
          <InvoiceInput
            path={`${path}.quantity`}
            label="Menge"
            value={item.quantity}
            onValue={(value) => update("quantity", value)}
            issues={issues}
            disabled={disabled}
            compactLabel
            inputMode="decimal"
          />
        </div>
        <div className="col-span-2 min-w-0 @2xl/items:col-span-1">
          <InvoiceInput
            path={`${path}.unit`}
            label="Einheit"
            value={item.unit}
            onValue={(value) => update("unit", value)}
            issues={issues}
            disabled={disabled}
            compactLabel
            maxLength={32}
            placeholder="Stk."
          />
        </div>
        <Field className="col-span-2 min-w-0 @2xl/items:col-span-1">
          <FieldLabel htmlFor={`invoice-${path}.amount`} className="@2xl/items:sr-only">
            Betrag netto
          </FieldLabel>
          <output
            id={`invoice-${path}.amount`}
            className="flex min-h-8 items-center text-sm font-medium tabular-nums @2xl/items:justify-end"
          >
            {totals ? formatMinor(totals.net, currency) : EMPTY}
          </output>
        </Field>
        <div className="col-span-6 flex justify-end @2xl/items:col-span-1 @2xl/items:justify-center">
          <Tooltip>
            <TooltipTrigger
              render={
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  disabled={disabled || !removable}
                  aria-label={`Position ${index + 1} entfernen`}
                  onClick={onRemove}
                />
              }
            >
              <Trash2Icon />
            </TooltipTrigger>
            <TooltipContent>Position entfernen</TooltipContent>
          </Tooltip>
        </div>
      </div>
      {showDescription && (
        <InvoiceTextarea
          path={`${path}.description`}
          label="Beschreibung"
          value={item.description}
          onValue={(value) => update("description", value)}
          issues={issues}
          disabled={disabled}
          maxLength={2000}
          rows={2}
        />
      )}
      {showPeriod && (
        <FieldGroup className="grid items-end gap-3 @lg/items:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto]">
          <InvoiceInput
            path={`${path}.service_period_start`}
            label="Leistung von"
            type="date"
            value={item.service_period_start}
            onValue={(value) => update("service_period_start", value)}
            issues={issues}
            disabled={disabled}
          />
          <InvoiceInput
            path={`${path}.service_period_end`}
            label="Leistung bis"
            type="date"
            value={item.service_period_end}
            onValue={(value) => update("service_period_end", value)}
            issues={issues}
            disabled={disabled}
            min={item.service_period_start || undefined}
          />
          <Button type="button" variant="ghost" size="sm" className="w-fit"
            disabled={disabled} onClick={() => {
              setPeriodOpen(false);
              onChange({ ...item, service_period_start: "", service_period_end: "" });
            }}>
            Zeitraum entfernen
          </Button>
        </FieldGroup>
      )}
      {showExemption && (
        <InvoiceInput
          path={`${path}.tax_exemption_reason`}
          label="Grund der Steuerbefreiung"
          value={item.tax_exemption_reason}
          onValue={(value) => update("tax_exemption_reason", value)}
          issues={issues}
          disabled={disabled}
          maxLength={2000}
        />
      )}
      {!!item.discount && (
        <InvoiceDiscountFields
          path={`${path}.discount`}
          label="Positionsrabatt"
          value={item.discount}
          onChange={(value) => update("discount", value)}
          currency={currency}
          disabled={disabled}
          issues={issues}
        />
      )}
      {extras}
      {(!showDescription || (!showPeriod && canAddPeriod) || (!item.discount && canAddDiscount)) && (
        <div className="flex flex-wrap gap-1">
          {!showDescription && (
            <Button type="button" variant="ghost" size="xs" disabled={disabled}
              onClick={() => setDescriptionOpen(true)}>
              <PlusIcon data-icon="inline-start" />Beschreibung
            </Button>
          )}
          {!showPeriod && canAddPeriod && (
            <Button type="button" variant="ghost" size="xs" disabled={disabled}
              onClick={() => setPeriodOpen(true)}>
              <PlusIcon data-icon="inline-start" />Eigener Leistungszeitraum
            </Button>
          )}
          {!item.discount && canAddDiscount && (
            <Button type="button" variant="ghost" size="xs" disabled={disabled}
              onClick={() => update("discount", { kind: "percent", value: "" })}>
              <PlusIcon data-icon="inline-start" />Rabatt
            </Button>
          )}
        </div>
      )}
    </FieldSet>
  );
}

/** Optional item fields an editor can hide when its document type has no place for them. */
export type ItemFieldName = "discount" | "service_period";

const itemGrid =
  "grid grid-cols-6 items-start gap-3 @2xl/items:grid-cols-[minmax(0,1fr)_7rem_5.5rem_4.5rem_4.5rem_6.5rem_2rem]";

export function InvoiceItemsFields({
  items,
  onChange,
  issues,
  disabled,
  settings = {},
  discount,
  onDiscountChange,
  hidden = [],
  renderItemExtras,
}: {
  items: ItemForm[];
  onChange: (items: ItemForm[]) => void;
  issues: FieldIssue[];
  disabled: boolean;
  settings?: DocumentSettings;
  discount?: Discount | null;
  onDiscountChange?: (discount: Discount | null) => void;
  /** Hides the add buttons for these optional item fields. */
  hidden?: readonly ItemFieldName[];
  /** Extra controls inside each position, below its own fields. */
  renderItemExtras?: (item: ItemForm, index: number) => ReactNode;
}) {
  const [gross, setGross] = useState(false);
  const currency = settings.currency ?? "EUR";
  return (
    <FieldSet disabled={disabled} className="@container/items min-w-0 gap-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <FieldLegend className="mb-0">Positionen</FieldLegend>
        <ToggleGroup
          aria-label="Preise eingeben als"
          variant="outline"
          size="sm"
          value={[gross ? "gross" : "net"]}
          onValueChange={(value) => {
            if (value[0]) setGross(value[0] === "gross");
          }}
          disabled={disabled}
        >
          <ToggleGroupItem className="text-muted-foreground aria-pressed:text-foreground aria-pressed:border-foreground/30" value="net">Netto</ToggleGroupItem>
          <ToggleGroupItem className="text-muted-foreground aria-pressed:text-foreground aria-pressed:border-foreground/30" value="gross">Brutto</ToggleGroupItem>
        </ToggleGroup>
      </div>
      {gross && (
        <FieldDescription>
          Netto wird exakt aus dem Bruttopreis berechnet, ohne Rundung.
        </FieldDescription>
      )}
      <div
        aria-hidden
        className={cn(itemGrid, "hidden border-b pb-2 text-xs font-medium text-muted-foreground @2xl/items:grid")}
      >
        <span>Leistung</span>
        <span>{gross ? "Preis brutto" : "Preis netto"}</span>
        <span>Steuersatz</span>
        <span>Menge</span>
        <span>Einheit</span>
        <span className="text-right">Betrag netto</span>
        <span />
      </div>
      <FieldGroup className="gap-0">
        {items.map((item, index) => (
          <div key={item.key} className="min-w-0">
            {index > 0 && <Separator />}
            <InvoiceItemFields
              item={item}
              index={index}
              onChange={(changed) =>
                onChange(
                  items.map((entry, i) => (i === index ? changed : entry)),
                )
              }
              onRemove={() => onChange(items.filter((_, i) => i !== index))}
              removable={items.length > 1}
              settings={settings}
              issues={issues}
              disabled={disabled}
              gross={gross}
              hidden={hidden}
              extras={renderItemExtras?.(item, index)}
            />
          </div>
        ))}
        <Separator />
        <FieldError
          errors={issues.filter((issue) => issue.path === "items")}
        />
      </FieldGroup>
      <div className="flex flex-wrap gap-2">
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={disabled || items.length >= 200}
          onClick={() => onChange([...items, { ...blankItem(), ...(isZeroTaxRegime(settings) ? { tax_rate: "0" } : {}) }])}
        >
          <PlusIcon data-icon="inline-start" />
          Position hinzufügen
        </Button>
        <ArticlePicker
          disabled={disabled || items.length >= 200 || currency !== "EUR"}
          currency="EUR"
          onChoose={(article) =>
            onChange([
              ...items,
              {
                ...blankItem(),
                article_id: article.id,
                name: article.name,
                description: article.description,
                unit: article.unit,
                price: minorInput(article.net_price),
                tax_rate: isZeroTaxRegime(settings) ? "0" : String(Number(article.tax_rate)),
                non_exempt_tax_rate: String(Number(article.tax_rate)),
              },
            ])
          }
        />
        {onDiscountChange && !discount && (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={disabled}
            onClick={() => onDiscountChange({ kind: "percent", value: "" })}
          >
            <PlusIcon data-icon="inline-start" />
            Gesamtrabatt
          </Button>
        )}
      </div>
      {currency !== "EUR" && (
        <FieldDescription>
          Produkte haben EUR-Preise. Positionen in {currency} bitte direkt erfassen.
        </FieldDescription>
      )}
      {discount && onDiscountChange && (
        <InvoiceDiscountFields
          path="document_settings.discount"
          label="Gesamtrabatt"
          value={discount}
          onChange={onDiscountChange}
          currency={currency}
          disabled={disabled}
          issues={issues}
        />
      )}
    </FieldSet>
  );
}
