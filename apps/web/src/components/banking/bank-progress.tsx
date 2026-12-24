export function BankProgress({ step }: { step: number }) {
  return (
    <ol aria-label="Bank einrichten" className="mt-3 flex gap-1 text-xs">
      {["Bank", "Anmeldung", "Freigabe", "Konten", "Fertig"].map((name, index) => (
        <li
          key={name}
          aria-current={index === step ? "step" : undefined}
          className={
            "flex-1 border-t-2 pt-2 text-center " +
            (index <= step ? "border-primary font-medium" : "text-muted-foreground")
          }
        >
          {name}
        </li>
      ))}
    </ol>
  )
}
