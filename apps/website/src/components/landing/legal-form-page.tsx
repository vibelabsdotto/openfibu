import { container, heading, lede, section } from "@/components/landing/layout";
import { buttonVariants } from "@/components/ui/button";
import { formPages, type FormPage } from "@/lib/legal-forms";
import { CheckIcon, MinusIcon } from "lucide-react";
import { Metadata } from "@/components/metadata";
import { cn } from "cn";

const split = "grid gap-12 lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)] lg:gap-16";

function Tasks({ title, items }: { title: string; items: string[] }) {
  return (
    <div className="flex flex-col gap-4 border-t pt-6">
      <h3 className="font-medium">{title}</h3>
      <ul className="flex flex-col gap-2.5">
        {items.map((item) => (
          <li key={item} className="flex items-start gap-2.5 text-pretty text-muted-foreground">
            <CheckIcon aria-hidden="true" className="mt-1 size-4 shrink-0 text-foreground" />
            {item}
          </li>
        ))}
      </ul>
    </div>
  );
}

export function LegalFormPage({ form }: { form: FormPage }) {
  return (
    <main className="flex-1">
      <Metadata page="form" form={form} />
      <section aria-labelledby="titel" className="pt-16 pb-20 sm:pt-24 sm:pb-28">
        <div className={container}>
          <div className="flex max-w-3xl flex-col items-start gap-8">
            <h1 id="titel" className="text-[clamp(1.75rem,9vw,2.25rem)] leading-[1.12] font-semibold tracking-[-0.03em] text-balance sm:text-6xl">
              {form.title}
            </h1>
            <p className="max-w-2xl text-lg text-pretty text-muted-foreground sm:text-xl">{form.lede}</p>
            <a
              href="#unterlagen"
              data-track="cta_click"
              data-placement="legal_form_page"
              className={cn(buttonVariants({ size: "lg" }), "px-4")}
            >
              Was am Ende bereitliegt
            </a>
          </div>
        </div>
      </section>

      <section aria-labelledby="ablauf-titel" className={section}>
        <div className={cn(container, split)}>
          <h2 id="ablauf-titel" className={cn(heading, "lg:sticky lg:top-8 lg:self-start")}>
            {form.stepsTitle}
          </h2>
          <ol className="flex flex-col border-t">
            {form.steps.map((step, index) => (
              <li key={step.title} className="flex gap-6 border-b py-6">
                <span aria-hidden="true" className="w-5 shrink-0 text-muted-foreground tabular-nums">
                  {index + 1}
                </span>
                <div className="flex flex-col gap-2">
                  <h3 className="font-medium">{step.title}</h3>
                  <p className="max-w-xl text-pretty text-muted-foreground">{step.text}</p>
                </div>
              </li>
            ))}
          </ol>
        </div>
      </section>

      <section id="unterlagen" aria-labelledby="unterlagen-titel" className={section}>
        <div className={cn(container, "flex flex-col gap-12")}>
          <div className="flex flex-col gap-4">
            <h2 id="unterlagen-titel" className={heading}>
              Was am Ende bereitliegt.
            </h2>
            <p className={lede}>Jede Unterlage mit dem Ort, an den sie gehört.</p>
          </div>
          <table className="w-full border-collapse text-left max-sm:block">
            <thead className="max-sm:sr-only">
              <tr className="border-b text-sm text-muted-foreground">
                <th scope="col" className="py-3 pr-6 font-normal">
                  Unterlage
                </th>
                <th scope="col" className="py-3 pr-6 font-normal">
                  Geht an
                </th>
                <th scope="col" className="py-3 font-normal">
                  Das bekommst du
                </th>
              </tr>
            </thead>
            <tbody className="max-sm:block max-sm:border-t">
              {form.results.map((row) => (
                <tr key={row.title} className="border-b max-sm:flex max-sm:flex-col max-sm:gap-1 max-sm:py-4">
                  <th scope="row" className="font-medium text-pretty sm:py-4 sm:pr-6">
                    {row.title}
                  </th>
                  <td className="text-pretty text-muted-foreground sm:py-4 sm:pr-6">{row.recipient}</td>
                  <td className="text-pretty text-muted-foreground sm:py-4">{row.how}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <section aria-labelledby="aufteilung-titel" className={section}>
        <div className={cn(container, "flex flex-col gap-12")}>
          <h2 id="aufteilung-titel" className={heading}>
            Dein Agent bereitet vor. Du entscheidest.
          </h2>
          <div className="grid gap-x-16 gap-y-10 md:grid-cols-2">
            <Tasks title="Das übernimmt dein Agent" items={form.agent} />
            <Tasks title="Das bleibt bei dir" items={form.owner} />
          </div>
          <div className="flex flex-col gap-4 rounded-xl bg-muted/60 p-6 sm:p-8">
            <h3 className="font-medium">Was OpenFibu nicht kann</h3>
            <ul className="grid gap-x-10 gap-y-2.5 md:grid-cols-2">
              {form.limits.map((item) => (
                <li key={item} className="flex items-start gap-2.5 text-pretty text-muted-foreground">
                  <MinusIcon aria-hidden="true" className="mt-1 size-4 shrink-0" />
                  {item}
                </li>
              ))}
            </ul>
          </div>
        </div>
      </section>

      <section aria-labelledby="weiter-titel" className={section}>
        <div className={cn(container, "flex flex-col items-start gap-8")}>
          <div className="flex flex-col gap-4">
            <h2 id="weiter-titel" className={heading}>
              Noch nicht für alle offen.
            </h2>
            <p className={lede}>
              OpenFibu läuft derzeit für die Buchhaltung der VibeLabs UG. Wann es für dich verfügbar ist, steht im Blog,
              sobald es entschieden ist.
            </p>
          </div>
          <a
            href="/blog"
            data-track="cta_click"
            data-placement="legal_form_page"
            className={cn(buttonVariants({ size: "lg" }), "px-4")}
          >
            Im Blog mitlesen
          </a>
          <nav aria-label="Weitere Rechtsformen" className="flex flex-col gap-3 text-muted-foreground">
            {formPages
              .filter((other) => other.slug !== form.slug)
              .map((other) => (
                <a
                  key={other.slug}
                  href={"/" + other.slug}
                  className="rounded-sm underline underline-offset-4 hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-ring"
                >
                  {other.name}
                </a>
              ))}
          </nav>
        </div>
      </section>
    </main>
  );
}
