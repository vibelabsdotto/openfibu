export interface FormPage {
  slug: string;
  /** Row on the home page. */
  name: string;
  teaser: string;
  seoTitle: string;
  description: string;
  title: string;
  lede: string;
  stepsTitle: string;
  steps: { title: string; text: string }[];
  results: { title: string; recipient: string; how: string }[];
  agent: string[];
  owner: string[];
  limits: string[];
}

const typedIn = "Ausfüllblatt zum Übertragen in Mein ELSTER";

export const ugGmbh: FormPage = {
  slug: "jahresabschluss-ug-gmbh",
  name: "UG und GmbH",
  teaser:
    "Bilanz, GuV und Beschluss zum Unterschreiben. Dazu E-Bilanz-Datei, Werte für die Steuererklärungen und die Bilanz fürs Unternehmensregister.",
  seoTitle: "Jahresabschluss für UG und GmbH vorbereiten | OpenFibu",
  description:
    "Bilanz, GuV, E-Bilanz-Datei, Steuerwerte und Hinterlegung: OpenFibu führt dich und deinen Agenten Punkt für Punkt durch den Jahresabschluss deiner UG oder GmbH.",
  title: "Der Jahresabschluss deiner UG oder GmbH, Punkt für Punkt.",
  lede: "OpenFibu führt dich und deinen Agenten vom letzten Beleg bis zu den Unterlagen für Finanzamt und Unternehmensregister. Du entscheidest, unterschreibst und reichst ein.",
  stepsTitle: "Aus der Buchhaltung wird ein Abschluss.",
  steps: [
    {
      title: "Abstimmen",
      text: "Bank, offene Rechnungen, Umsatzsteuer und Stammkapital. OpenFibu nennt jede Stelle, die noch nicht passt.",
    },
    {
      title: "Ins richtige Jahr bringen",
      text: "Zahlungen fürs nächste Jahr, Rückstellungen und Abschreibungen. Fehlt dafür eine Buchung, kommt sie als Entwurf.",
    },
    {
      title: "Fragen beantworten",
      text: "Manches steht in keinem Konto, zum Beispiel neue Verträge mit Gesellschaftern oder ein laufender Streit. Danach fragt OpenFibu.",
    },
    {
      title: "Steuern und Rücklage berechnen",
      text: "Körperschaftsteuer, Solidaritätszuschlag und Gewerbesteuer. Bei der UG auch die gesetzliche Rücklage.",
    },
    {
      title: "Festhalten und unterschreiben",
      text: "Der Stand wird gespeichert und ändert sich nicht mehr. Abschluss und Beschluss liegen als PDF bereit.",
    },
  ],
  results: [
    { title: "Jahresabschluss und Beschluss", recipient: "Gesellschafter", how: "PDF zum Unterschreiben" },
    { title: "E-Bilanz", recipient: "Finanzamt", how: "Datei zum Senden mit einem eigenen Programm" },
    { title: "Körperschaftsteuererklärung", recipient: "Finanzamt", how: typedIn },
    { title: "Gewerbesteuererklärung", recipient: "Finanzamt", how: typedIn },
    { title: "Umsatzsteuererklärung", recipient: "Finanzamt", how: typedIn },
    { title: "Bilanz zum Hinterlegen", recipient: "Unternehmensregister", how: "Verkürzte Bilanz und Werte fürs Webformular" },
  ],
  agent: [
    "Offene Punkte finden und erklären",
    "Fehlende Buchungen als Entwurf anlegen",
    "Dateien und Ausfüllblätter bereitlegen",
  ],
  owner: ["Beantworten, was nur du weißt", "Buchungen festschreiben", "Abschluss unterschreiben und einreichen"],
  limits: [
    "OpenFibu sendet nichts an ELSTER oder das Unternehmensregister. Für die E-Bilanz brauchst du noch ein eigenes Programm.",
    "Anhang und Lagebericht schreibt es nicht. Kleinstgesellschaften dürfen auf beides verzichten, wenn ein paar Pflichtangaben unter der Bilanz stehen.",
    "Die Umsatzsteuererklärung rechnet OpenFibu für 2026, nicht für ältere Jahre.",
    "Lohnabrechnung und Steuerberatung gehören nicht dazu.",
  ],
};

export const selbststaendige: FormPage = {
  slug: "euer-einzelunternehmen-gbr",
  name: "Einzelunternehmen, Freiberufler und GbR",
  teaser:
    "Die Einnahmenüberschussrechnung (EÜR) Zeile für Zeile, passend zum amtlichen Formular. Bei der GbR auch die Verteilung des Gewinns.",
  seoTitle: "EÜR für Einzelunternehmen, Freiberufler und GbR | OpenFibu",
  description:
    "Von den Buchungen zur Anlage EÜR: OpenFibu führt Einzelunternehmen, Freiberufler und GbR durch das Jahresende, mit Werten für Mein ELSTER und Gewinnverteilung.",
  title: "Die EÜR für Einzelunternehmen, Freiberufler und GbR.",
  lede: "Keine Bilanz, aber trotzdem ein Jahr, das stimmen muss. OpenFibu führt dich und deinen Agenten zur fertigen Einnahmenüberschussrechnung (EÜR) und zu den Werten für deine Steuererklärung.",
  stepsTitle: "Aus deinen Buchungen wird die Anlage EÜR.",
  steps: [
    {
      title: "Abstimmen",
      text: "Bank, Belege und Umsatzsteuer. Passt ein Konto in keine Zeile des Formulars, siehst du das sofort.",
    },
    {
      title: "Zahlungen dem richtigen Jahr zuordnen",
      text: "Rund um Neujahr zählen regelmäßige Zahlungen manchmal ins andere Jahr. OpenFibu legt dir diese Fälle vor.",
    },
    {
      title: "Angaben ohne Zahlung ergänzen",
      text: "Homeoffice-Tage oder private Nutzung stehen auf keinem Kontoauszug. Du trägst sie einmal ein.",
    },
    {
      title: "Privates trennen",
      text: "Entnahmen und Einlagen gehören nicht in die Kosten. Käufe über der Grenze werden als Anlage abgeschrieben.",
    },
    {
      title: "Gewinn verteilen",
      text: "Nur bei der GbR: OpenFibu teilt den Gewinn nach euren Anteilen auf, auch mit Beträgen, die jemand vorab bekommt.",
    },
  ],
  results: [
    { title: "Anlage EÜR", recipient: "Finanzamt", how: typedIn },
    { title: "Werte für die Einkommensteuer", recipient: "Finanzamt, bei Einzelnen", how: typedIn },
    { title: "Feststellungserklärung", recipient: "Finanzamt, bei der GbR", how: "Ausfüllblatt und Verteilung als PDF" },
    { title: "Gewerbesteuererklärung", recipient: "Finanzamt, falls nötig", how: typedIn },
    { title: "Umsatzsteuererklärung", recipient: "Finanzamt", how: typedIn },
    { title: "Einnahmen und Ausgaben je Konto", recipient: "Deine Unterlagen", how: "PDF" },
  ],
  agent: [
    "Belege, Umsätze und Konten abgleichen",
    "Käufe finden, die abgeschrieben werden müssen",
    "Ausfüllblätter bereitlegen",
  ],
  owner: ["Private Nutzung und Homeoffice angeben", "Buchungen festschreiben", "Werte in Mein ELSTER übertragen und senden"],
  limits: [
    "OpenFibu sendet nichts an ELSTER. Die Werte überträgst du aus dem Ausfüllblatt.",
    "Die Ausfüllblätter für EÜR und Umsatzsteuer gibt es für das Jahr 2026.",
    "Vermietung und Betriebe der Land- und Forstwirtschaft mit einem Jahr von Juli bis Juni sind nicht abgedeckt.",
    "Verkauf oder Aufgabe des Betriebs rechnet OpenFibu nicht.",
  ],
};

export const verein: FormPage = {
  slug: "buchhaltung-verein",
  name: "Gemeinnützige Vereine",
  teaser:
    "Buchungen nach den vier Bereichen getrennt, Kassenbericht für die Mitgliederversammlung, Spendenbestätigungen und Werte für die Steuererklärung.",
  seoTitle: "Buchhaltung für gemeinnützige Vereine | OpenFibu",
  description:
    "Vier Bereiche, Kassenbericht, Rücklagen und Spendenbestätigungen: OpenFibu führt gemeinnützige Vereine von der Buchhaltung bis zu Jahresabschluss und Steuererklärung.",
  title: "Buchhaltung für Vereine, mit Kassenbericht und Spenden.",
  lede: "Gemeinnützige Vereine müssen ihr Geld nach Bereichen trennen und zeigen, wofür es da war. OpenFibu macht daraus einen klaren Ablauf fürs ganze Vereinsjahr.",
  stepsTitle: "Vom Vereinskonto bis zur Mitgliederversammlung.",
  steps: [
    {
      title: "Bereiche zuordnen",
      text: "Ideeller Bereich, Vermögensverwaltung, Zweckbetrieb und wirtschaftlicher Geschäftsbetrieb. OpenFibu macht Vorschläge und zählt, was noch offen ist.",
    },
    {
      title: "Spenden bestätigen",
      text: "Jede Spendenbestätigung bekommt eine Nummer und ein PDF, das gleich bleibt. Ohne gültigen Bescheid über die Gemeinnützigkeit ist das Ausstellen gesperrt.",
    },
    {
      title: "Rücklagen prüfen",
      text: "OpenFibu meldet, wenn die freie Rücklage zu hoch ist oder der Zeitplan einer Rücklage abgelaufen ist.",
    },
    {
      title: "Kasse prüfen lassen",
      text: "Sobald die Kassenprüfer Belege und Konten angesehen haben, bestätigt ihr das. Verlangt eure Satzung keine Prüfung, entfällt der Punkt.",
    },
    {
      title: "Bericht vorlegen",
      text: "Kassenbericht und Tätigkeitsbericht liegen als PDF bereit, für die Mitglieder und fürs Finanzamt.",
    },
  ],
  results: [
    { title: "Kassenbericht und Tätigkeitsbericht", recipient: "Mitgliederversammlung", how: "PDF" },
    { title: "Spendenbestätigungen", recipient: "Spender", how: "PDF mit fortlaufender Nummer" },
    { title: "Körperschaftsteuererklärung mit Anlage Gem", recipient: "Finanzamt, auf Verlangen", how: typedIn },
    { title: "Anlage EÜR und Gewerbesteuer", recipient: "Finanzamt, falls nötig", how: typedIn },
    { title: "Umsatzsteuererklärung", recipient: "Finanzamt, falls nötig", how: typedIn },
  ],
  agent: [
    "Buchungen einem Bereich zuordnen",
    "Fehlende Belege und offene Fragen melden",
    "Berichte und Ausfüllblätter bereitlegen",
  ],
  owner: ["Beschließen, was zurückgelegt wird", "Spendenbestätigungen ausstellen", "Berichte unterschreiben und Erklärungen senden"],
  limits: [
    "OpenFibu sendet nichts an ELSTER. Die Werte übertragt ihr aus dem Ausfüllblatt.",
    "Vereine ohne Gemeinnützigkeit können buchen, haben aber noch keinen geführten Jahresabschluss.",
    "Pauschal geschätzte Gewinne aus Altmaterial oder Werbung rechnet OpenFibu nicht.",
    "Die Ausfüllblätter für EÜR und Umsatzsteuer gibt es für das Jahr 2026.",
    "Lohnabrechnung gehört nicht dazu.",
  ],
};

export const formPages = [ugGmbh, selbststaendige, verein];
