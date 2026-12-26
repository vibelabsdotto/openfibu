import { Metadata } from "@/components/metadata";
import { buttonVariants } from "@/components/ui/button";

export function NotFound() {
  return (
    <main className="mx-auto flex max-w-5xl flex-col gap-6 px-6 py-16">
      <Metadata page="404" />
      <h1 className="text-3xl font-semibold tracking-tight">Seite nicht gefunden</h1>
      <p className="text-muted-foreground">Diese Seite gibt es nicht.</p>
      <a href="/" className={buttonVariants({ variant: "outline", className: "self-start" })}>
        Zur Startseite
      </a>
    </main>
  );
}
