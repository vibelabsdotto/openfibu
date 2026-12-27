/** Page of the handbook about an optional service of an own installation. */
export function SetupGuideLink({ page }: { page: string }) {
  return <a href={`https://openfibu.io/docs/${page}`} target="_blank" rel="noopener noreferrer" className="underline underline-offset-4">So richtest du es ein</a>
}
