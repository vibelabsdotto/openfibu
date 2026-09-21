"use client";

import { useEffect, useState, type ComponentProps } from "react";
import { PlusIcon, Trash2Icon } from "lucide-react";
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
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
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
  formatDate,
  formatMoney,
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
        className={cn(compactLabel && "md:sr-only")}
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
        className={cn(compactLabel && "md:sr-only")}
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
          placeholder="Kontakt suchen …"
          className="w-full min-w-0"
          showClear
          aria-invalid={!!errors.length}
          aria-describedby={errors.length ? `error-${path}` : undefined}
          disabled={disabled}
        />
        <ComboboxContent>
          <ComboboxEmpty>Kein passender Kontakt.</ComboboxEmpty>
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

export function PaymentFields({
  form,
  onChange,
  issues,
  disabled,
}: {
  form: DraftForm;
  onChange: (form: DraftForm) => void;
  issues: FieldIssue[];
  disabled: boolean;
}) {
  const due = duePreview(form);
  const difference =
    due && isIsoDate(form.issue_date)
      ? (Date.parse(`${due}T00:00:00Z`) -
          Date.parse(`${form.issue_date}T00:00:00Z`)) /
        86400000
      : null;
  return (
    <FieldGroup className="gap-3">
      <FieldGroup className="grid gap-4 sm:grid-cols-2">
        <InvoiceInput
          path="payment_terms.due_date"
          label="Zahlungsziel"
          type="date"
          value={due ?? ""}
          onValue={(terms_due) =>
            onChange({
              ...form,
              terms_due,
              terms_kind: form.terms_kind === "custom" ? "custom" : "fixed",
            })
          }
          issues={issues}
          disabled={disabled}
        />
        <InvoiceInput
          path="payment_terms.days"
          label="In Tagen"
          inputMode="numeric"
          value={
            form.terms_kind === "relative"
              ? form.terms_days
              : difference === null
                ? ""
                : String(difference)
          }
          onValue={(terms_days) =>
            onChange({ ...form, terms_days, terms_kind: "relative" })
          }
          issues={issues}
          disabled={disabled}
        />
      </FieldGroup>
      <FieldGroup className="grid gap-4 sm:grid-cols-2">
        <InvoiceSelect
          id="payment_terms"
          label="Zahlungsvereinbarung"
          value={form.terms_kind}
          onValue={(terms_kind) =>
            onChange({
              ...form,
              terms_kind: terms_kind as DraftForm["terms_kind"],
            })
          }
          issues={issues.filter((issue) => issue.path === "payment_terms")}
          disabled={disabled}
          options={[
            { value: "relative", label: "Tage ab Rechnungsdatum" },
            { value: "fixed", label: "Fester Zahlungstag" },
            { value: "custom", label: "Individuelle Vereinbarung" },
          ]}
        />
        <InvoiceInput
          path="payment_terms.text"
          label={
            form.terms_kind === "custom"
              ? "Vereinbarung"
              : "Zahlungsbedingungen, optional"
          }
          value={form.terms_text}
          onValue={(terms_text) => onChange({ ...form, terms_text })}
          issues={issues}
          disabled={disabled}
          maxLength={2000}
        />
      </FieldGroup>
      {form.terms_kind && (
        <FieldDescription>
          Fällig am {formatDate(due)}
          {difference !== null && difference >= 0
            ? `, in ${difference} Tagen ab Rechnungsdatum.`
            : "."}
        </FieldDescription>
      )}
    </FieldGroup>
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
        Produkt wählen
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
                      {formatMoney(article.net_price, currency)} netto /{" "}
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
  showDiscounts,
  gross,
}: {
  item: ItemForm;
  index: number;
  onChange: (item: ItemForm) => void;
  onRemove: () => void;
  removable: boolean;
  settings: DocumentSettings;
  issues: FieldIssue[];
  disabled: boolean;
  showDiscounts: boolean;
  gross: boolean;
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
      onChange({ ...item, price: "", price_error: "Nicht exakt mit vier Netto-Nachkommastellen darstellbar. Bitte den Nettopreis eingeben." });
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
              "Nicht exakt mit vier Netto-Nachkommastellen darstellbar. Bitte den Nettopreis eingeben.",
          },
        ]
      : issues;
  return (
    <FieldSet disabled={disabled} className="min-w-0 gap-3 py-3">
      <FieldLegend className="sr-only">Position {index + 1}</FieldLegend>
      <FieldGroup className="grid grid-cols-2 items-start gap-3 md:grid-cols-[minmax(0,1fr)_6.5rem_8.5rem_4.75rem_6.5rem_2rem]">
        <FieldGroup className="col-span-2 min-w-0 md:col-span-1">
          <InvoiceInput
            path={`${path}.name`}
            label="Produkt oder Service"
            value={item.name ?? ""}
            onValue={(value) => update("name", value)}
            issues={issues}
            disabled={disabled}
            compactLabel
            maxLength={500}
            placeholder="Produkt oder Service"
          />
        </FieldGroup>
        <FieldGroup className="col-span-2 min-w-0 sm:col-span-1">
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
          />
        </FieldGroup>
        <FieldGroup className="col-span-2 grid min-w-0 grid-cols-2 gap-2 sm:col-span-1">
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
          <InvoiceInput
            path={`${path}.unit`}
            label="Einheit"
            value={item.unit}
            onValue={(value) => update("unit", value)}
            issues={issues}
            disabled={disabled}
            compactLabel
            maxLength={32}
            placeholder="Einheit"
          />
        </FieldGroup>
        <InvoiceSelect
          id={`${path}.tax_rate`}
          label="USt."
          value={item.tax_rate}
          onValue={(value) => {
            setGrossEdit(null);
            onChange({ ...item, tax_rate: value });
          }}
          issues={issues}
          disabled={disabled || isZeroTaxRegime(settings)}
          compactLabel
          options={[
            { value: "19", label: "19 %" },
            { value: "7", label: "7 %" },
            { value: "0", label: "0 %" },
          ]}
        />
        <Field className="min-w-0">
          <FieldLabel htmlFor={`invoice-${path}.amount`} className="md:sr-only">
            Betrag netto
          </FieldLabel>
          <output
            id={`invoice-${path}.amount`}
            className="flex min-h-8 items-center justify-end text-right text-sm tabular-nums"
          >
            {totals ? formatMoney(totals.net, currency) : "…"}
          </output>
        </Field>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          disabled={disabled || !removable}
          aria-label={`Position ${index + 1} entfernen`}
          onClick={onRemove}
        >
          <Trash2Icon />
        </Button>
      </FieldGroup>
      {descriptionOpen ||
      !!item.description ||
      fieldErrors(issues, `${path}.description`).length > 0 ? (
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
      ) : (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="w-fit"
          disabled={disabled}
          onClick={() => setDescriptionOpen(true)}
        >
          Beschreibung hinzufügen
        </Button>
      )}
      {periodOpen || item.service_period_start || item.service_period_end ? (
      <FieldGroup className="gap-2">
      <FieldGroup className="grid gap-3 sm:grid-cols-2">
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
      </FieldGroup>
      <Button type="button" variant="ghost" size="sm" className="w-fit"
        disabled={disabled} onClick={() => {
          setPeriodOpen(false);
          onChange({ ...item, service_period_start: "", service_period_end: "" });
        }}>
        Gemeinsame Leistungsangabe verwenden
      </Button>
      </FieldGroup>
      ) : (
        <Button type="button" variant="ghost" size="sm" className="h-auto w-fit whitespace-normal"
          disabled={disabled} onClick={() => setPeriodOpen(true)}>
          Abweichender Leistungszeitraum
        </Button>
      )}
      {((item.tax_rate === "0" && !isZeroTaxRegime(settings)) ||
        (item.tax_exemption_reason && item.tax_exemption_reason !== settings.tax_exemption_reason)) && (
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
      {(showDiscounts || !!item.discount) && (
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
    </FieldSet>
  );
}

export function InvoiceItemsFields({
  items,
  onChange,
  issues,
  disabled,
  settings = {},
  discount,
  onDiscountChange,
}: {
  items: ItemForm[];
  onChange: (items: ItemForm[]) => void;
  issues: FieldIssue[];
  disabled: boolean;
  settings?: DocumentSettings;
  discount?: Discount | null;
  onDiscountChange?: (discount: Discount | null) => void;
}) {
  const [showDiscounts, setShowDiscounts] = useState(
    items.some((item) => !!item.discount),
  );
  const [gross, setGross] = useState(false);
  const currency = settings.currency ?? "EUR";
  return (
    <FieldSet disabled={disabled} className="min-w-0 gap-3">
      <FieldLegend>Positionen</FieldLegend>
      <Tabs
        value={gross ? "gross" : "net"}
        onValueChange={(value) => setGross(value === "gross")}
        className="min-w-0 gap-3"
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <FieldDescription>
            Preise in {currency}. Die gemeinsame Leistungsangabe gilt für Positionen ohne eigenen Zeitraum.
          </FieldDescription>
          <TabsList aria-label="Preiseingabe">
            <TabsTrigger value="net" disabled={disabled}>
              Netto
            </TabsTrigger>
            <TabsTrigger value="gross" disabled={disabled}>
              Brutto
            </TabsTrigger>
          </TabsList>
        </div>
        <TabsContent
          value={gross ? "gross" : "net"}
          className="flex min-w-0 flex-col gap-3"
        >
          {gross && (
            <FieldDescription>
              Brutto wird ohne Rundung aus Netto berechnet. Nur exakt
              darstellbare Bruttopreise lassen sich übernehmen.
            </FieldDescription>
          )}
          <div
            aria-hidden
            className="hidden gap-3 text-xs text-muted-foreground md:grid md:grid-cols-[minmax(0,1fr)_6.5rem_8.5rem_4.75rem_6.5rem_2rem]"
          >
            <span>PRODUKT ODER SERVICE</span>
            <span>{gross ? "PREIS BRUTTO" : "PREIS NETTO"}</span>
            <span>MENGE / EINHEIT</span>
            <span>UST.</span>
            <span className="text-right">BETRAG NETTO</span>
            <span />
          </div>
          <FieldGroup className="gap-0">
            {items.map((item, index) => (
              <div key={item.key} className="min-w-0">
                <Separator />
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
                  showDiscounts={showDiscounts}
                  gross={gross}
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
              onClick={() => onChange([...items, { ...blankItem(), tax_rate: isZeroTaxRegime(settings) ? "0" : "" }])}
            >
              <PlusIcon data-icon="inline-start" />
              Position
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
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={disabled}
              onClick={() => setShowDiscounts(!showDiscounts)}
            >
              {showDiscounts ? "Rabattfelder ausblenden" : "Positionsrabatt"}
            </Button>
            {onDiscountChange && !discount && (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                disabled={disabled}
                onClick={() => onDiscountChange({ kind: "percent", value: "" })}
              >
                Gesamtrabatt
              </Button>
            )}
          </div>
          {currency !== "EUR" && (
            <FieldDescription>
              Der Produktkatalog enthält EUR-Preise. Positionen in {currency}{" "}
              bitte direkt erfassen.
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
        </TabsContent>
      </Tabs>
    </FieldSet>
  );
}
