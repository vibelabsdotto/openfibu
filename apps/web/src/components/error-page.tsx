"use client";

import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";

export default function ErrorPage({ error }: { error: unknown }) {
  return (
    <main className="flex min-h-svh items-center justify-center p-6">
      <div className="flex w-full max-w-sm flex-col gap-4">
        <Alert variant="destructive">
          <AlertTitle>{error instanceof Error && error.message === "Anmeldung konnte nicht geprüft werden." ? error.message : "Die App ist gerade nicht erreichbar."}</AlertTitle>
          <AlertDescription>Bitte prüfe, ob das Backend läuft, und versuche es erneut.</AlertDescription>
        </Alert>
        <Button onClick={() => window.location.reload()}>Erneut versuchen</Button>
      </div>
    </main>
  );
}
