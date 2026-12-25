import { buttonVariants } from "@/components/ui/button";
import { githubUrl } from "@/lib/github";
import { cn } from "cn";

export function GithubButton({ placement }: { placement: string }) {
  return (
    <a
      href={githubUrl}
      data-track="cta_click"
      data-placement={placement}
      className={cn(buttonVariants({ size: "lg" }), "self-start px-4")}
    >
      OpenFibu auf GitHub
    </a>
  );
}
