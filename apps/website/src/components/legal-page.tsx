import type { ReactNode } from "react";

export function LegalPage({
  title,
  updated,
  lang,
  children,
}: {
  title: string;
  updated: string;
  lang?: string;
  children: ReactNode;
}) {
  return (
    <main
      lang={lang}
      className="mx-auto flex w-full max-w-3xl flex-col gap-10 px-6 py-16 [overflow-wrap:anywhere] [&_a]:underline [&_a]:underline-offset-4"
    >
      <header className="flex flex-col gap-2">
        <h1 className="text-3xl font-semibold tracking-tight sm:text-4xl">{title}</h1>
        <p className="text-sm text-muted-foreground">{updated}</p>
      </header>
      {children}
    </main>
  );
}

export function LegalSection({ id, title, children }: { id: string; title: string; children: ReactNode }) {
  return (
    <section id={id} className="flex flex-col gap-3 leading-relaxed">
      <h2 className="text-xl font-semibold tracking-tight">{title}</h2>
      {children}
    </section>
  );
}
