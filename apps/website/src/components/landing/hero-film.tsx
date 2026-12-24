import { PauseIcon, PlayIcon } from "lucide-react";
import { Button } from "@/components/ui/button";

export type Chapter = { title: string; text: string; start: number };

export function HeroFilm({
  src,
  poster,
  chapters,
  width,
  height,
}: {
  src: string;
  poster: string;
  chapters: Chapter[];
  width: number;
  height: number;
}) {
  return (
    <div className="flex flex-col gap-8">
      <figure className="relative overflow-hidden rounded-xl border bg-muted">
        <video
          src={src}
          poster={poster}
          width={width}
          height={height}
          muted
          loop
          playsInline
          preload="none"
          aria-label="Film: Dein Agent bereitet die Buchhaltung vor, du prüfst und schreibst fest. Alle Ansichten sind die echte OpenFibu-Oberfläche mit Demodaten."
          className="block h-auto w-full"
        />
        <Button
          variant="secondary"
          size="icon-lg"
          aria-label="Film abspielen"
          className="absolute right-3 bottom-3 rounded-full shadow-sm"
        >
          <PauseIcon className="hidden" />
          <PlayIcon />
        </Button>
        <figcaption className="sr-only">
          Echte OpenFibu-Oberfläche mit erfundenen Demodaten. Browserfenster und Terminal sind für den Film gezeichnet.
        </figcaption>
      </figure>
      <ol className="grid gap-x-8 gap-y-2 sm:grid-cols-2 lg:grid-cols-3">
        {chapters.map((chapter, index) => {
          const current = index === 0;
          return (
            <li key={chapter.title} className="min-w-0">
              <button
                type="button"
                data-start={chapter.start}
                aria-current={current ? "step" : undefined}
                className="group flex w-full flex-col gap-1.5 rounded-lg border-t-2 border-border py-4 text-left outline-none transition-colors focus-visible:ring-3 focus-visible:ring-ring/50 disabled:cursor-default aria-[current=step]:border-foreground"
              >
                <span className="flex items-baseline gap-3 font-medium">
                  <span className="text-muted-foreground tabular-nums">{index + 1}</span>
                  <span className="text-pretty">{chapter.title}</span>
                </span>
                <span className="pl-6 text-sm text-pretty text-muted-foreground">{chapter.text}</span>
              </button>
            </li>
          );
        })}
      </ol>
    </div>
  );
}
