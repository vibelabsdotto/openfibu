import headshot from "@/assets/max-headshot.webp?no-inline";
import signature from "@/assets/max-signature.webp?no-inline";
import { ArrowRightIcon, CheckIcon, ChevronDownIcon, ChevronUpIcon, MinusIcon } from "lucide-react";
import { cn } from "cn";
import { createFileRoute } from "@tanstack/react-router";
import { Metadata } from "@/components/metadata";
import interactionScript from "@/landing.js?url&no-inline";
import { buttonVariants } from "@/components/ui/button";
import { container, heading, lede, section } from "@/components/landing/layout";
import { HeroFilm, type Chapter } from "@/components/landing/hero-film";
import { WhoDoesWhat } from "@/components/landing/who-does-what";
import { formPages } from "@/lib/legal-forms";

export const Route = createFileRoute("/")({ component: HomePage });

// Kapitelzeiten in Sekunden aus out/web/chapters.json des Hero-Films (.hermes/media/video-openfibu-hero-2026-10-14).
const chapters: Chapter[] = [
  {
    title: "Bisher trägst du alles von Hand zusammen.",
    text: "Belege im Postfach, Umsätze im Banking, Fragen im Chat. Am Ende überträgst du alles selbst.",
    start: 0,
  },
  {
    title: "Jetzt gibst du deinem Agenten den Auftrag.",
    text: "Er arbeitet über die Kommandozeile openfibu direkt in deiner Buchhaltung.",
    start: 3.7,
  },
  {
    title: "Er ordnet zu und legt Entwürfe an.",
    text: "Beleg zum Umsatz, Konto und Steuerfall zur Buchung. Alles bleibt Entwurf.",
    start: 9,
  },
  {
    title: "Was unklar ist, legt er dir vor.",
    text: "Fehlt ein Beleg, bleibt der Umsatz offen. Er rät nicht.",
    start: 14.3,
  },
  {
    title: "Du prüfst und schreibst fest.",
    text: "Erst mit der Festschreibung wird ein Monat verbindlich. Diesen Schritt machst du.",
    start: 18,
  },
  {
    title: "Jede Zahl führt zur Buchung zurück.",
    text: "Die Umsatzsteuer-Voranmeldung rechnet aus festgeschriebenen Buchungen. Hinter jeder Kennzahl stehen Buchungen und Belege.",
    start: 25.3,
  },
];

const controls = [
  {
    title: "Jede Zahl hat einen Ursprung.",
    text: "Von der Kennzahl in der Voranmeldung zur Buchung, von der Buchung zum Beleg. Dein Agent nennt nicht nur einen Wert, er zeigt, worauf er beruht.",
  },
  {
    title: "Festgeschrieben bleibt festgeschrieben.",
    text: "Eine Korrektur ist ein eigener Vorgang mit Grund, Zeitpunkt und Urheber. Nichts wird nachträglich still geändert.",
  },
  {
    title: "Dein Agent hat eigene Rechte.",
    text: "Er arbeitet mit einem eigenen Zugang. Du legst fest, ob er nur lesen oder auch schreiben darf. Ohne deine Änderung darf er nur lesen, und der Zugang läuft nach 30 Tagen ab.",
  },
  {
    title: "Was nicht unterstützt ist, ist gesperrt.",
    text: "Einen Fall, den OpenFibu fachlich noch nicht abdeckt, kannst du erfassen, aber nicht festschreiben. Er läuft nicht still falsch.",
  },
];

const scope = [
  {
    title: "Rechnungen",
    items: ["Angebote, Vorlagen und Mahnungen", "PDF-Rechnung, XRechnung und ZUGFeRD", "Offene Forderungen und Zahlungseingang"],
  },
  {
    title: "Belege und Bank",
    items: ["Kontoumsätze per FinTS, wenn deine Bank es anbietet", "Originale unverändert archiviert", "Fehlende Belege als offener Punkt"],
  },
  {
    title: "Buchungen",
    items: ["Journal mit Kontenrahmen SKR04", "Anlagen mit Abschreibungsplan", "Monatsweise Festschreibung"],
  },
  {
    title: "Steuern und Abschluss",
    items: [
      "Umsatzsteuer-Voranmeldung mit Ursprungsbuchungen",
      "Geführter Jahresabschluss: Bilanz und GuV oder EÜR",
      "E-Bilanz als Datei",
      "Datenexport für die Betriebsprüfung (Z3)",
    ],
  },
];

const notIncluded = [
  "Senden an ELSTER oder das Unternehmensregister. Das machst du selbst oder deine Steuerberatung.",
  "Anhang und Lagebericht. Größere Gesellschaften brauchen sie zusätzlich.",
  "Überweisungen. OpenFibu liest Umsätze, es zahlt nichts.",
  "Lohnabrechnung und Steuerberatung.",
];

const faqs = [
  {
    question: "Kann ich OpenFibu schon nutzen?",
    answer:
      "Noch nicht. OpenFibu läuft derzeit für die Buchhaltung der VibeLabs UG. Wann und wie es für andere Firmen verfügbar wird, steht im Blog, sobald es entschieden ist.",
  },
  {
    question: "Kann ich einem Agenten bei Geld und Steuern trauen?",
    answer:
      "Blind nicht, und das musst du auch nicht. Dein Agent legt Entwürfe an und zeigt Beleg und Begründung. Wo er unsicher ist, bleibt der Punkt offen. Verbindlich wird ein Monat erst, wenn du ihn festschreibst.",
  },
  {
    question: "Mit welchem Agenten funktioniert das?",
    answer:
      "Mit jedem Agenten, der Kommandozeilenbefehle ausführen kann. Die CLI openfibu liefert JSON und bringt eine eigene Anleitung für Agenten mit.",
  },
  {
    question: "Warum nicht einfach sevdesk und ChatGPT?",
    answer:
      "Dann arbeitet der Agent neben deiner Buchhaltung, und seine Antworten überträgst du von Hand. In OpenFibu liest er dieselben Belege, Umsätze und Buchungen wie du, und sein Ergebnis liegt direkt im System.",
  },
  {
    question: "Ersetzt OpenFibu meine Steuerberatung?",
    answer:
      "Nein. Es macht die Übergabe leichter, weil Belege, Buchungen und offene Fragen geordnet vorliegen.",
  },
  {
    question: "Kann ich den Jahresabschluss damit selbst machen?",
    answer:
      "Bei den meisten Rechtsformen ja. OpenFibu führt dich und deinen Agenten Punkt für Punkt hindurch, rechnet und legt die Unterlagen bereit. Prüfen, unterschreiben und einreichen musst du selbst. Bei ungewöhnlichen Fällen frag eine Steuerberatung.",
  },
  {
    question: "Für welche Firmen ist OpenFibu gedacht?",
    answer:
      "Für Gründer, Selbstständige, kleine Firmen und gemeinnützige Vereine in Deutschland, die ihre Buchhaltung selbst führen. Für Kanzleien mit vielen Mandanten ist es nicht gebaut.",
  },
];

function Hero() {
  return (
    <section aria-labelledby="hero-title" className="pt-16 pb-20 sm:pt-24 sm:pb-28">
      <div className={cn(container, "flex flex-col gap-14")}>
        <div className="flex max-w-3xl flex-col items-start gap-8">
          <h1 id="hero-title" className="text-5xl font-semibold tracking-[-0.035em] text-balance sm:text-7xl">
            Deine Buchhaltung wird delegierbar.
          </h1>
          <p className="max-w-2xl text-lg text-pretty text-muted-foreground sm:text-xl">
            OpenFibu ist eine Buchhaltung, in der dein Agent mitarbeitet. Er sammelt Belege, ordnet sie den Umsätzen zu
            und legt Buchungen als Entwurf an. Was verbindlich wird, entscheidest du.
          </p>
          <div className="flex flex-wrap items-center gap-x-6 gap-y-3">
            <a
              href="#monat"
              data-track="cta_click"
              data-placement="hero"
              className={cn(buttonVariants({ size: "lg" }), "px-4")}
            >
              Sieh, was sich ändert
            </a>
            <a
              href="/blog"
              data-track="cta_click"
              data-placement="hero_blog"
              className={cn(buttonVariants({ variant: "outline", size: "lg" }), "px-4")}
            >
              Im Blog mitlesen
            </a>
          </div>
        </div>
        <div id="ablauf" className="scroll-mt-8">
          <HeroFilm
            src="/landing/openfibu-hero.mp4"
            poster="/landing/openfibu-hero-poster.jpg"
            width={1280}
            height={720}
            chapters={chapters}
          />
        </div>
      </div>
    </section>
  );
}

function Month() {
  return (
    <section id="monat" aria-labelledby="monat-title" className={section}>
      <div className={cn(container, "grid gap-12 lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)] lg:gap-16")}>
        <div className="flex flex-col gap-4 lg:sticky lg:top-8 lg:self-start">
          <h2 id="monat-title" className={heading}>
            Was sich in deinem Monat ändert.
          </h2>
          <p className={lede}>
            Acht Aufgaben fallen jeden Monat an. Bisher machst du alle selbst. Mit OpenFibu übernimmt dein Agent die
            Vorarbeit, und bei dir bleibt, was eine Entscheidung ist.
          </p>
          <p className="max-w-2xl text-sm text-pretty text-muted-foreground">
            Die Voranmeldung übermittelst du weiter selbst oder über deine Steuerberatung. OpenFibu sendet nichts an
            ELSTER.
          </p>
        </div>
        <WhoDoesWhat />
      </div>
    </section>
  );
}

function LegalForms() {
  return (
    <section id="rechtsformen" aria-labelledby="rechtsformen-title" className={section}>
      <div className={cn(container, "grid gap-12 lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)] lg:gap-16")}>
        <div className="flex flex-col gap-4 lg:sticky lg:top-8 lg:self-start">
          <h2 id="rechtsformen-title" className={heading}>
            Ein Jahresabschluss, der zu deiner Rechtsform passt.
          </h2>
          <p className={lede}>
            Beim Einrichten nennst du deine Rechtsform. OpenFibu fragt danach nur, was für dich gilt, und führt dich und
            deinen Agenten zu den fertigen Unterlagen.
          </p>
        </div>
        <div className="flex flex-col">
          <ul className="flex flex-col border-t">
            {formPages.map((form) => (
              <li key={form.slug} className="border-b">
                <a
                  href={"/" + form.slug}
                  data-track="cta_click"
                  data-placement="legal_forms"
                  className="group flex items-start justify-between gap-6 rounded-sm py-6 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-ring"
                >
                  <span className="flex flex-col gap-2">
                    <span className="text-lg font-medium underline-offset-4 group-hover:underline">{form.name}</span>
                    <span className="max-w-xl text-pretty text-muted-foreground">{form.teaser}</span>
                  </span>
                  <ArrowRightIcon
                    aria-hidden="true"
                    className="mt-1 size-5 shrink-0 text-muted-foreground group-hover:text-foreground"
                  />
                </a>
              </li>
            ))}
          </ul>
          <p className="pt-6 text-sm text-pretty text-muted-foreground">
            Einen geführten Abschluss gibt es auch für OHG, KG, GmbH & Co. KG, e. K., Partnerschaft, AG, Genossenschaft,
            gemeinnützige GmbH und gemeinnützige Stiftung. Insgesamt sind 49 Rechtsformen wählbar, für einige davon fehlt
            der geführte Abschluss noch.
          </p>
        </div>
      </div>
    </section>
  );
}

function Control() {
  return (
    <section id="kontrolle" aria-labelledby="kontrolle-title" className={section}>
      <div className={cn(container, "flex flex-col gap-12")}>
        <div className="flex flex-col gap-4">
          <h2 id="kontrolle-title" className={heading}>
            Du siehst, was dein Agent getan hat.
          </h2>
          <p className={lede}>Vertrauen kommt hier nicht aus Versprechen, sondern aus Regeln, die das System durchsetzt.</p>
        </div>
        <dl className="grid gap-x-16 gap-y-10 md:grid-cols-2">
          {controls.map((item) => (
            <div key={item.title} className="flex flex-col gap-2 border-t pt-6">
              <dt className="font-medium">{item.title}</dt>
              <dd className="max-w-xl text-pretty text-muted-foreground">{item.text}</dd>
            </div>
          ))}
        </dl>
      </div>
    </section>
  );
}

function Scope() {
  return (
    <section id="umfang" aria-labelledby="umfang-title" className={section}>
      <div className={cn(container, "flex flex-col gap-12")}>
        <div className="flex flex-col gap-4">
          <h2 id="umfang-title" className={heading}>
            Eine vollständige Buchhaltung, keine KI-Demo.
          </h2>
          <p className={lede}>
            Von der Rechnung über Beleg, Zahlung und Buchung bis zur Steuer. Alles in einem System, das du und dein Agent
            gemeinsam benutzt.
          </p>
        </div>
        <div className="grid gap-x-10 gap-y-10 sm:grid-cols-2 lg:grid-cols-4">
          {scope.map((group) => (
            <div key={group.title} className="flex flex-col gap-4">
              <h3 className="font-medium">{group.title}</h3>
              <ul className="flex flex-col gap-2.5">
                {group.items.map((item) => (
                  <li key={item} className="flex items-start gap-2.5 text-pretty text-muted-foreground">
                    <CheckIcon aria-hidden="true" className="mt-1 size-4 shrink-0 text-foreground" />
                    {item}
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>
        <div className="flex flex-col gap-4 rounded-xl bg-muted/60 p-6 sm:p-8">
          <h3 className="font-medium">Nicht dabei</h3>
          <ul className="grid gap-x-10 gap-y-2.5 md:grid-cols-2">
            {notIncluded.map((item) => (
              <li key={item} className="flex items-start gap-2.5 text-pretty text-muted-foreground">
                <MinusIcon aria-hidden="true" className="mt-1 size-4 shrink-0" />
                {item}
              </li>
            ))}
          </ul>
        </div>
      </div>
    </section>
  );
}

function Faq() {
  return (
    <section id="fragen" aria-labelledby="fragen-title" className={section}>
      <div className={cn(container, "grid gap-10 lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)] lg:gap-16")}>
        <h2 id="fragen-title" className={heading}>
          Häufige Fragen
        </h2>
        <div className="flex w-full flex-col">
          {faqs.map((faq) => (
            <details name="faq" key={faq.question} className="group not-last:border-b">
              <summary className="flex items-start justify-between rounded-lg border border-transparent py-4 text-left text-base font-medium hover:underline focus-visible:ring-3 focus-visible:ring-ring/50">
                {faq.question}
                <ChevronDownIcon className="size-4 shrink-0 text-muted-foreground group-open:hidden" />
                <ChevronUpIcon className="hidden size-4 shrink-0 text-muted-foreground group-open:inline" />
              </summary>
              <div className="pb-4 text-base text-pretty text-muted-foreground">{faq.answer}</div>
            </details>
          ))}
        </div>
      </div>
    </section>
  );
}

function Origin() {
  return (
    <section aria-labelledby="ursprung-title" className={section}>
      <div className={container}>
        <div className="flex max-w-2xl flex-col gap-8">
          <div className="flex flex-col gap-5">
            <div className="flex items-center gap-4 sm:gap-5">
              <img loading="lazy" decoding="async"
                src={headshot}
                alt="Foto von Max Mannstein"
                width={240}
                height={240}
                className="size-16 shrink-0 rounded-full sm:size-18"
              />
              <h2 id="ursprung-title" className={heading}>
                Ich baue OpenFibu für meine eigene Firma.
              </h2>
            </div>
            <p className={lede}>
              Mein Agent nimmt mir viel Arbeit ab. Vor der Buchhaltung blieb er stehen: Belege, Umsätze und Rechnungen
              habe ich weiter von Hand übertragen. OpenFibu ist die Buchhaltung, in der er mitarbeiten kann. Ich führe
              damit die Bücher der VibeLabs UG.
            </p>
            <img loading="lazy" decoding="async"
              src={signature}
              alt="Max Mannstein"
              width={346}
              height={74}
              className="h-9 w-auto self-start dark:invert"
            />
          </div>
          <a
            href="/blog"
            data-track="cta_click"
            data-placement="origin"
            className={cn(buttonVariants({ size: "lg" }), "self-start px-4")}
          >
            Im Blog mitlesen
          </a>
        </div>
      </div>
    </section>
  );
}

function HomePage() {
  return (
    <main className="flex-1">
      <Metadata page="home" />
      <script src={interactionScript} defer />
      <Hero />
      <Month />
      <LegalForms />
      <Control />
      <Scope />
      <Faq />
      <Origin />
    </main>
  );
}
