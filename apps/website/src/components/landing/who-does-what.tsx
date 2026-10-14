"use client";

import { useEffect, useRef, useState } from "react";
import { cn } from "cn";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";

type Owner = "du" | "agent";

const tasks: { task: string; note?: string; after: Owner }[] = [
  { task: "Kontoumsätze abrufen", note: "per FinTS, mit deiner TAN", after: "du" },
  { task: "Belege sammeln", after: "agent" },
  { task: "Den Beleg zum Umsatz finden", after: "agent" },
  { task: "Buchung mit Konto und Steuerfall anlegen", note: "als Entwurf", after: "agent" },
  { task: "Rechnung vorbereiten", note: "als Entwurf", after: "agent" },
  { task: "Rechnung ausstellen", after: "du" },
  { task: "Monat prüfen und festschreiben", after: "du" },
  { task: "Umsatzsteuer-Voranmeldung vorbereiten", after: "agent" },
];

const yours = tasks.filter((row) => row.after === "du").length;

export function WhoDoesWhat() {
  const [state, setState] = useState<"before" | "after">("before");
  const touched = useRef(false);
  const root = useRef<HTMLDivElement>(null);
  const after = state === "after";

  // Einmaliger Wechsel auf "Mit OpenFibu", wenn die Tabelle ins Bild kommt. Nach eigener Auswahl nie wieder.
  useEffect(() => {
    const element = root.current;
    if (!element || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    let timer: number | undefined;
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (!entry?.isIntersecting || touched.current) return;
        observer.disconnect();
        timer = window.setTimeout(() => {
          if (!touched.current) setState("after");
        }, 900);
      },
      { threshold: 0.6 },
    );
    observer.observe(element);
    return () => {
      observer.disconnect();
      window.clearTimeout(timer);
    };
  }, []);

  return (
    <div ref={root} className="flex flex-col gap-6">
      <ToggleGroup
        aria-label="Zeitpunkt"
        variant="outline"
        spacing={0}
        value={[state]}
        onValueChange={(value) => {
          const next = value[0];
          touched.current = true;
          if (next === "before" || next === "after") setState(next);
        }}
      >
        <ToggleGroupItem value="before" className="px-4 text-muted-foreground aria-pressed:text-foreground">
          Bisher
        </ToggleGroupItem>
        <ToggleGroupItem value="after" className="px-4 text-muted-foreground aria-pressed:text-foreground">
          Mit OpenFibu
        </ToggleGroupItem>
      </ToggleGroup>

      <table className="w-full table-fixed border-collapse text-left">
        <caption className="sr-only">
          {after ? "Aufgaben eines Monats mit OpenFibu" : "Aufgaben eines Monats bisher"}
        </caption>
        <colgroup>
          <col />
          <col className="w-20 sm:w-32" />
          <col className="w-20 sm:w-32" />
        </colgroup>
        <thead>
          <tr className="border-b text-sm text-muted-foreground">
            <th scope="col" className="py-3 font-normal">
              Aufgabe im Monat
            </th>
            <th scope="col" className="py-3 text-center font-normal">
              Du
            </th>
            <th scope="col" className="py-3 text-center font-normal">
              Dein Agent
            </th>
          </tr>
        </thead>
        <tbody>
          {tasks.map((row) => {
            const owner: Owner = after ? row.after : "du";
            const moved = after && row.after === "agent";
            return (
              <tr key={row.task} className="border-b">
                <th scope="row" className="py-4 pr-4 font-normal">
                  <span className="block text-pretty">{row.task}</span>
                  {row.note ? <span className="block text-sm text-muted-foreground">{row.note}</span> : null}
                </th>
                <td colSpan={2} className="relative p-0">
                  <span className="sr-only">{owner === "du" ? "Du" : "Dein Agent"}</span>
                  <span
                    aria-hidden="true"
                    className={cn(
                      "absolute top-1/2 left-0 grid w-1/2 -translate-y-1/2 place-items-center transition-transform duration-500 ease-[cubic-bezier(.2,.8,.2,1)] motion-reduce:transition-none",
                      owner === "agent" && "translate-x-full",
                    )}
                  >
                    <span
                      className={cn(
                        "size-3 rounded-full",
                        moved ? "bg-[linear-gradient(135deg,#FF7A5C,#EFBB63_50%,#2CCABB)]" : "bg-foreground",
                      )}
                    />
                  </span>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>

      <p className="text-pretty text-muted-foreground" aria-live="polite">
        {after
          ? `${yours} von ${tasks.length} Aufgaben bleiben bei dir: die TAN, das Ausstellen und die Festschreibung.`
          : `Alle ${tasks.length} Aufgaben liegen bei dir.`}
      </p>
    </div>
  );
}
