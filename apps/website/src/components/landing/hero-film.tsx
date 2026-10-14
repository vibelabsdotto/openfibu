"use client";

import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { PauseIcon, PlayIcon } from "lucide-react";
import { cn } from "cn";
import { Button } from "@/components/ui/button";

export type Chapter = { title: string; text: string; start: number };

const reducedMotionQuery = "(prefers-reduced-motion: reduce)";

function subscribeReducedMotion(notify: () => void) {
  const media = window.matchMedia(reducedMotionQuery);
  media.addEventListener("change", notify);
  return () => media.removeEventListener("change", notify);
}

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
  const video = useRef<HTMLVideoElement>(null);
  const reducedMotion = useSyncExternalStore(
    subscribeReducedMotion,
    () => window.matchMedia(reducedMotionQuery).matches,
    () => false,
  );
  const [playing, setPlaying] = useState(false);
  const [time, setTime] = useState(0);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    const element = video.current;
    if (!element || reducedMotion) return;
    element.play().catch(() => setPlaying(false));
  }, [reducedMotion]);

  const active = chapters.reduce((current, chapter, index) => (time >= chapter.start ? index : current), 0);

  function toggle() {
    const element = video.current;
    if (!element) return;
    if (element.paused) element.play().catch(() => setPlaying(false));
    else element.pause();
  }

  function seek(start: number) {
    const element = video.current;
    if (!element) return;
    element.currentTime = start;
    setTime(start);
    element.play().catch(() => setPlaying(false));
  }

  return (
    <div className="flex flex-col gap-8">
      {failed ? null : (
        <figure className="relative overflow-hidden rounded-xl border bg-muted">
          <video
            ref={video}
            src={src}
            poster={poster}
            width={width}
            height={height}
            muted
            loop
            playsInline
            preload="metadata"
            aria-label="Film: Dein Agent bereitet die Buchhaltung vor, du prüfst und schreibst fest. Alle Ansichten sind die echte OpenFibu-Oberfläche mit Demodaten."
            className="block h-auto w-full"
            onPlay={() => setPlaying(true)}
            onPause={() => setPlaying(false)}
            onTimeUpdate={(event) => setTime(event.currentTarget.currentTime)}
            onError={() => setFailed(true)}
          />
          <Button
            variant="secondary"
            size="icon-lg"
            onClick={toggle}
            aria-label={playing ? "Film anhalten" : "Film abspielen"}
            className="absolute right-3 bottom-3 rounded-full shadow-sm"
          >
            {playing ? <PauseIcon /> : <PlayIcon />}
          </Button>
          <figcaption className="sr-only">
            Echte OpenFibu-Oberfläche mit erfundenen Demodaten. Browserfenster und Terminal sind für den Film gezeichnet.
          </figcaption>
        </figure>
      )}
      <ol className="grid gap-x-8 gap-y-2 sm:grid-cols-2 lg:grid-cols-3">
        {chapters.map((chapter, index) => {
          const current = !failed && index === active;
          return (
            <li key={chapter.title} className="min-w-0">
              <button
                type="button"
                disabled={failed}
                onClick={() => seek(chapter.start)}
                aria-current={current ? "step" : undefined}
                className={cn(
                  "group flex w-full flex-col gap-1.5 rounded-lg border-t-2 border-border py-4 text-left outline-none transition-colors focus-visible:ring-3 focus-visible:ring-ring/50 disabled:cursor-default",
                  current && "border-foreground",
                )}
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
