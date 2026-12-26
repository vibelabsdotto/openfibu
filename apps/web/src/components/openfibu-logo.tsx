import { useId } from "react"
import { cn } from "cn"

/** OpenFibu app icon: the VibeLabs palm growing out of a receipt. public/icon.svg is the simplified favicon version. */
export function OpenFibuLogo({ className, ...props }: React.ComponentProps<"svg">) {
  const gradient = useId()
  return (
    <svg
      viewBox="0 0 1254 1254"
      aria-hidden="true"
      className={cn("size-8 shrink-0", className)}
      {...props}
    >
      <defs>
        <linearGradient id={gradient} gradientUnits="userSpaceOnUse" x1="430" y1="0" x2="830" y2="0">
          <stop offset="0" stopColor="#FF7243" />
          <stop offset=".2" stopColor="#FB943D" />
          <stop offset=".42" stopColor="#CDAF5D" />
          <stop offset=".62" stopColor="#8FB97C" />
          <stop offset="1" stopColor="#00BFBD" />
        </linearGradient>
      </defs>
      <rect width="1254" height="1254" rx="274" fill="#0B0C0E" />
      <path
        transform="translate(627 627) scale(1.12) translate(-622.5 -629)"
        fill={`url(#${gradient})`}
        fillRule="evenodd"
        d="M585 712V650C585 626 570 616 540 617C470 620 390 670 345 735C336 640 405 541 505 541C517 541 528 542 538 543C500 526 455 516 408 516C335 516 275 540 235 583C238 490 315 424 410 424C465 424 515 446 550 482C490 390 400 326 301 324C335 295 372 282 410 282C500 282 570 345 597 425C605 305 695 212 800 212C823 212 845 218 864 229C765 262 680 360 650 479C690 405 765 362 845 362C925 362 985 405 1010 473C975 456 940 448 900 448C820 448 745 476 688 527C712 513 738 506 766 506C850 506 918 580 918 665C918 680 917 695 914 709C880 640 800 591 731 591C695 591 671 612 671 645V712H807V1046L748 993L688 1046L627 993L567 1046L507 993L446 1046V712ZM505 796V833H749V796ZM505 882V919H749V882Z"
      />
    </svg>
  )
}
