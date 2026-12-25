type Owner = "du" | "agent";

const tasks: { task: string; note?: string; after: Owner }[] = [
  { task: "Umsätze aller Bankkonten abrufen", note: "eine TAN gibst du selbst ein", after: "agent" },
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
  return (
    <div id="matrix" className="flex flex-col gap-6">
      <div role="group" aria-label="Zeitpunkt" className="flex w-fit rounded-lg">
        {["Bisher", "Mit OpenFibu"].map((label, index) => (
          <button
            key={label}
            type="button"
            aria-pressed={index === 0}
            className="h-8 border border-input px-2 text-sm font-medium text-muted-foreground transition-all first:rounded-l-lg last:rounded-r-lg last:border-l-0 hover:bg-muted focus-visible:z-10 focus-visible:ring-3 focus-visible:ring-ring/50 aria-pressed:bg-muted aria-pressed:text-foreground"
          >
            {label}
          </button>
        ))}
      </div>

      <table className="w-full table-fixed border-collapse text-left">
        <caption className="sr-only">
          Aufgaben eines Monats bisher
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
          {tasks.map(row => (
            <tr key={row.task} className="border-b">
              <th scope="row" className="py-4 pr-4 font-normal">
                <span className="block text-pretty">{row.task}</span>
                {row.note ? <span className="block text-sm text-muted-foreground">{row.note}</span> : null}
              </th>
              <td colSpan={2} className="relative p-0" data-owner={row.after}>
                <span className="sr-only">Du</span>
                <span aria-hidden="true" className="absolute top-1/2 left-0 grid w-1/2 -translate-y-1/2 place-items-center transition-transform duration-500 ease-[cubic-bezier(.2,.8,.2,1)] motion-reduce:transition-none">
                  <span className="size-3 rounded-full bg-foreground" />
                </span>
              </td>
            </tr>
          ))}
        </tbody>
      </table>

      <p
        className="text-pretty text-muted-foreground"
        aria-live="polite"
        data-after={`${yours} von ${tasks.length} Aufgaben bleiben bei dir: das Ausstellen und die Festschreibung. Verlangt die Bank eine TAN, fragt sie dich.`}
      >
        Alle {tasks.length} Aufgaben liegen bei dir.
      </p>
    </div>
  );
}
