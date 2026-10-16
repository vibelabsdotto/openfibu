# OpenFibu — Kontrakt v1 mit Audit-Korrekturen

Der Produkt-Rebrand ändert Anzeige, Paketnamen und CLI zu OpenFibu beziehungsweise `openfibu` und `@openfibu/*`. Ein vorhandener globaler CLI-Store `~/.config/vibe-accounting/` bleibt aktiv, solange `~/.config/openfibu/` nicht existiert. Bestandskennungen für Datenbanken, Docker-Ressourcen, Cookies, Wiederholungsschlüssel und Exportformate sowie Produktionsadressen bleiben unverändert. Historische Originale, Migrationen und Prüfberichte werden nicht neu geschrieben.

Verbindlich für `apps/api`, `apps/web`, `apps/cli` und das bisherige Frontend unter `apps/legacy`. Abweichungen nur nach Absprache (dann dieses Dokument aktualisieren).

## Vorrangige Audit-Korrekturen

### Aktueller Lieferumfang: interne Version

Der Auftraggeber hat den Umfang auf die kleinstmögliche funktionierende interne Version für sein Unternehmen begrenzt. Vorhandene Rechnungs-, Zahlungs-, Beleg-, Buchungs-, Anlagen- und Berichtsabläufe sowie der Z3-Export gehören zum funktionalen Umfang. Der freigegebene reduzierte Testumfang steht unten; eine vollständige Ende-zu-Ende-Abnahme aller Abläufe wird nicht behauptet. Begonnene Ergänzungen werden nur im dafür notwendigen Umfang fertiggestellt. Korrekte Beträge, Belegintegrität, nachvollziehbare Korrekturen und Zugriffsschutz bleiben verbindlich.

Nicht Teil dieser Fertigstellung sind neue MFA-/Datenschutz-Verwaltungssysteme, zusätzliche Steuer-Sonderfälle, eine eigene ELSTER-Übermittlung, vollständige HGB-/E-Bilanz-/Offenlegungserstellung oder eine DATEV-Anbindung. Nicht unterstützte Funktionen bleiben klar gekennzeichnet oder gesperrt. Vorhandene Abschlussvorbereitung ist kein gesetzlicher Jahresabschluss. Externe Pflichten und fachliche Freigaben werden dadurch weder aufgehoben noch als erfüllt erklärt.

### Eingangsaufwand ohne Umsatzsteuer / DATEV 490

Der zusätzlich beauftragte Buchungsweg ergänzt den bestehenden Fall `domestic-purchase`, statt einen weiteren Gebührenfall einzuführen. Bei ausdrücklicher Auswahl gelten `tax_rate_status: 'not-applicable'`, `tax_rate: null`, Steuerbetrag `0` und `input_tax_deduction: 'not-deductible'`. Der vollständige Aufwandsbetrag wird über die normale Kontierung und Periodensperre gebucht, ohne zusätzliche Steuerkomponenten oder UStVA-Wirkung. API, CLI und Web verwenden denselben Vertrag aus [TAX-MODEL.md](TAX-MODEL.md#eingangsaufwand-ohne-umsatzsteuer-mit-datev-zuordnung-490).

Das ist keine automatische Einstufung aller Bankgebühren und kein Reverse-Charge-Bypass. Bestehende steuerpflichtige Einkäufe mit oder ohne Vorsteuerabzug bleiben unverändert. Reine Kursdifferenzen und bereits erfasste Produktionsvorgänge werden nicht umklassifiziert. Das bekannte DATEV-Mapping 490 wird genutzt, die insgesamt noch nicht abgenommene DATEV-Ausgabe bleibt gesperrt. Belegintegrität, Audit, Mandanten- und Periodenschutz gelten weiter; keine zusätzlichen Nachweisformulare.

### Bankanbindung über FinTS

Der zusätzlich beauftragte bankunabhängige Lesezugriff folgt [BANKING-FINTS.md](BANKING-FINTS.md). `lib-fints` wird serverseitig integriert; Verbindungen, interaktive TAN-/App-Freigabe und Kontenauswahl werden im neuen Frontend unter Einstellungen verwaltet. Nur bestätigte Vorschauen gebuchter EUR-Umsätze erzeugen offene Bankköpfe mit eigener Kontoidentität und Originalbezug. Keine persistierte PIN/TAN, automatische Festschreibung, Überweisung oder automatische Rechnungszahlung. Produktregistrierung und echte Bankkompatibilität werden separat nachgewiesen. Dieser Zusatz erlaubt gezielte Banking-Regressionen mit den vorhandenen Testwerkzeugen; er hebt weder den bestehenden Test-Cleanup noch lokale Betriebs-/Produktionsgrenzen auf.

### Erfassung, Zuordnung und Journal getrennt

Der beauftragte vereinfachte Ablauf ersetzt die bisherige Pflicht zur Erfassungsrichtlinie. Bankimporte und gewöhnliche belegte Buchungen benötigen weder eine konfigurierte interne Tagesfrist noch eine zusätzliche datierte Owner-Erfassungsprüfung. Die vorhandenen Policy-/Review-Endpunkte bleiben für freiwillige interne Kontrollen und historische Rücklesung erhalten. Es wird keine Richtlinie automatisch als Owner-Entscheidung angelegt. Bestehende Richtlinien, Prüfungen, Originale, Audit-Ereignisse und Abschlussversionen werden nicht gelöscht oder rückwirkend verändert.

- Bankumsätze sind erfasste Quellen, keine zusätzlichen Hauptbuchbuchungen. FinTS-Commit sichert ausschließlich die ausdrücklich ausgewählten Umsätze mit Kontoidentität, Originalbezug und tatsächlichem Erfassungszeitpunkt. Auch historische Bankdaten aus gesperrten Journalperioden dürfen als Quellen erfasst werden. Das erlaubt keine Journalbuchung in einer gesperrten Periode und verändert keine genehmigte Abschlussversion.
- Bankzuordnung und Journalstatus sind getrennt. `allocation_status: 'unassigned'|'partial'|'complete'` bezeichnet die betrags- und währungsgerechte Zuordnung; `journal_status: 'unposted'|'partial'|'posted'` den Stand der tatsächlich zugehörigen Buchungen. Bei Entry-Zeilen sind beide Felder `null`. Das kompatible `status:'linked'` allein bestätigt nur die Zuordnung, keine Festschreibung. Ein gespeicherter Bankkopf mit `lifecycle:'draft'` ist kein zusätzlicher festzuschreibender Journalentwurf.
- Die Abschlussvorbereitung verlangt vollständige, fachlich gültige, tatsächlich festgeschriebene Zuordnung relevanter Bankquellen und prüfbare Originale. Offene Journalentwürfe und fehlende Nachweise bleiben echte Sperrgründe. Die fehlende optionale Policy oder eine fehlende zusätzliche Owner-Erfassungsprüfung sperren nicht. HTTP und Datenbankprüfung müssen denselben Umfang anwenden; historische Snapshots bleiben unverändert.
- `GET /v1/bookings/controls` unterscheidet `blocking_issues` von ergänzenden `warning_issues`, jeweils mit `code,action,ids`. Interne Fristüberschreitungen und unklare historische Erfassungszeiten bleiben sichtbar, verhindern aber nicht die Aufnahme eines Vorgangs. Bankquellen erhalten keine Journalentwurfsfrist. Heutiger Import beweist weder verspätete noch rechtzeitige ursprüngliche Erfassung in einem anderen System.
- Für ausdrücklich bekannte Kassen gilt weiterhin tägliche Erfassung; sie hängt nicht von einer optionalen Policy ab. Der dokumentierte Standard für lokale Tagesgrenzen ist `Europe/Berlin`. Allgemeine selbst gewählte Erfassungs-/Entwurfsfristen sind interne Hinweise, keine gesetzliche Freigabe. Der tatsächliche betriebliche Erfassungs-, Prüf- und Festschreibungsablauf bleibt zu dokumentieren.

Originalintegrität, Dubletten-/Versionsprüfung, Mandantentrennung, korrekte Beträge, Audit-Rollback, steuerliche Prüfung sowie Journal-Unveränderbarkeit und Periodensperren bleiben verbindlich. Diese fachliche Änderung erlaubt gezielte Regressionen in den bestehenden Tests für Banking, Belege und Clients, nicht die Wiederherstellung der entfernten allgemeinen Testschichten.

Die additiven Migrationen `0048_bank_capture_lifecycle.sql` und `0049_bank_capture_reversals.sql` berechnen diese Zustände ohne Umschreiben bestehender Finanzdaten. Die gemeinsame SQL-Berechnung folgt den vorzeichenrichtigen Journalbeträgen, der ursprünglichen Importrichtung und vollständigen gegenseitigen Stornoketten. Eine korrekte Ersatzbuchung kann die Zuordnung wieder vervollständigen. Ein Storno im Folgejahr verändert nicht den Journalbetrag zum vorherigen Jahresende. Neue Abschlussvorbereitungen verwenden `bank-source-v2` und den Calculator `skr04-pair-ledger-close-v3-bank-reversals`; frühere Versionen bleiben exakt erhalten und lesbar, benötigen für eine neue Freigabe jedoch eine neue Vorbereitung.

### Periodensperre als gemeinsamer Journalabschluss

Der Auftraggeber hat die vollständige Umstellung auf einen gemeinsamen Periodenabschluss freigegeben. Diese Vorgabe ersetzt für neue Vorgänge die unten beschriebenen Einzel-Festschreibungen und unmittelbaren Journal-Festschreibungen der Rechnungs-, Zahlungs-, Monatsleistungs-, Anlagen- und Stornowriter. Sie beschreibt den beauftragten Zielzustand, keinen bereits erbrachten Laufzeitnachweis.

- Neue Journalbuchungen bleiben bis zum ausdrücklichen Sperren ihrer Periode Entwürfe. Es gibt keinen separaten neuen Festschreibungsauftrag in Web, CLI oder API. Bankquellen bleiben Quellen, keine Journalentwürfe.
- Entwürfe aus bereits bestätigten Fachvorgängen brauchen geschützten, versionierten Ursprungsbezug. Eine ausgestellte Rechnung, bestätigte Zahlung oder Anlagenentscheidung darf keine frei veränderbaren oder löschbaren Buchungszeilen erhalten. Erfassungsschutz und verbindliche Aufnahme in das Journal sind getrennte Eigenschaften.
- Die Periodensperre prüft schreibfrei den vollständigen konkreten Umfang einschließlich Buchungs- und Steuerdatum. Nach ausdrücklicher Bestätigung werden die geprüften Buchungen samt notwendigen zusammengehörigen Zeilen und Stornoübergängen atomar fixiert und die Periode gesperrt. Fehlende Voraussetzungen oder ein geänderter Stand verhindern den gesamten Auftrag. Versionsprüfung, Mandantenschutz, Wiederholungsschutz und exaktes Zurücklesen bleiben verbindlich.
- Entsperren benötigt eine Begründung und ermöglicht Nachbuchungen. Es macht bereits fixierte Buchungen niemals wieder zu bearbeitbaren Entwürfen. Bereits bestätigte alte Aufträge bleiben rücklesbar; ihre Wiederholung darf weder neue Buchungen aufnehmen noch eine erneut geöffnete Periode heimlich sperren.
- Additive Migrationen erhalten bisherige Buchungszustände, Quellen, Originale, Prüfsummen, Stornoketten und Berichtsstände. Historische Entwürfe werden nicht pauschal als neue geschützte Fachentwürfe anerkannt. Bestehende Buchungen werden weder gelöscht noch zurückgestuft.
- Offizielle Berichte und Exporte verwenden weiterhin verbindliche Journalbuchungen. Ein bezahlter Rechnungsstatus ist kein Beweis für die bereits abgeschlossene Journalübernahme. Ausstehende Journalwirkung muss sichtbar bleiben; keine stille Aufnahme von Entwürfen in amtliche Ausgaben.

Der konkrete Perioden-API-Vertrag steht in [apps/api/src/periods/contract.md](../apps/api/src/periods/contract.md). Die Freigabe umfasst erforderliche additive Datenbankänderungen und die betroffenen Fachabläufe, aber keine neuen Tests, Produktionsänderungen oder Dienstneustarts. Vorhandene Prüfungen und reale lokale Abläufe sind auszuführen; blockierte Abnahmen bleiben ausdrücklich offen.

### Buchhaltungsseite mit Buchungen und Anlagen

Die beauftragte Umsetzung folgt [BOOKKEEPING.md](BOOKKEEPING.md). Das neue Frontend unter `/bookkeeping` zeigt tatsächliche Journal-Entries und Anlagen in zwei Tabs mit den vorhandenen Tabellen- und Drawer-Komponenten. Bankquellen bleiben von Journalbuchungen getrennt. Zusätzliche Endpunkte liefern globale Journalfilter, stabile Pagination, konkrete Ursprünge und Originalbelege sowie eine schreibfreie Prüfung und atomare, exakt ausgewählte Festschreibung mit Versions- und Wiederholungsschutz.

Die Anlagenerfassung verwendet vorhandene geeignete Anschaffungsbuchungen und einen schreibfreien, serverseitigen Abschreibungsplan. Plan-AfA und tatsächlich gebuchte AfA bleiben getrennt; Jahreswerte verwenden dieselbe Abstimmungslogik wie der Anlagenspiegel. Anlegen schreibt keine Abschreibung fest. Der vorhandene ausdrückliche AfA-Auftrag schreibt die ausgewählte Jahres-AfA unmittelbar fest. Kein neuer Rohbeleg-zu-Anschaffung-Writer, keine automatische Festschreibung oder Periodensperre und keine neue Abgangserfassung. Finanzielle Anlagenfelder bleiben nach Anlage unveränderlich; Name und Notiz sind editierbar. Dieser Auftrag umfasst keine neuen Tests oder Ersatz-Testskripte; vorhandene Prüfungen und direkte lokale Browserprüfung werden ausgeführt. Keine Produktions- oder Deploymentfreigabe.

### Testumfang

Der Auftraggeber hat die weitere Löschung zusätzlicher Testschichten und die Konzentration auf bestehende Kernprüfungen freigegeben. Der Restbestand umfasst neun API-Specs, vier CLI-Testdateien und einen serverseitigen Web-Sessiontest. Vier API-Suiten verwenden echtes PostgreSQL: Journal-Unveränderbarkeit und Mandantenbeziehungen, Beleg-/Audit-Rollback, Rechnungs-/Zahlungsbuchungen und die Kapital-Altfälle. Die weiteren Tests prüfen Geldkonvertierung, HTTP-Schutzmiddleware, Log-Redaktion, Originaldateispeicher, E-Mail-Transport, CLI-Zugang und -Transport sowie Web-Sessionabrufe. Legacy ist Referenzbestand, kein Pflichtgate. Für diese Kürzung werden keine Ersatztests, neuen Runner oder vollständigen Featurematrizen gebaut.

Damit entfallen auch nützliche Nachweise: automatische Web-Login-/Logout-/Interaktionsprüfungen, vollständige Session-/Scope- und CLI-Routenmatrizen, AfA-, Steuer-, Periodensperren- und Nebenläufigkeitsvarianten, Monatsleistungen, Rückzahlungen, Import, PDF-/KoSIT-Prüfungen sowie allgemeine Berichts-, Anlagen-, Abschluss-, Stammdaten- und Restore-Suiten. Der PG17-spezifische Rechte-Test entfällt ebenfalls. Vorhandene Einzelprüfungen belegen nur ihre tatsächlich ausgeführten Fälle und ersetzen diese Breite nicht. Frühere Auditberichte, Titel und grüne Teilläufe sind keine aktuelle Vollabnahme. Die ausdrücklich vorgeschriebene Altfall-Kapital-Klassifikationssuite bleibt unverändert erhalten.

Fachregeln, öffentliche Endpunkte, Originalintegrität, Mandantentrennung und produktive Transaktions-/Journalguards ändern sich durch die Testreduktion nicht. Tests gegen die lokale Dev-Datenbank und Dev-Daten sind dauerhaft freigegeben, einschließlich erforderlicher Testschreibvorgänge. Vorhandene Daten und Volumes nicht pauschal zurücksetzen; Setup und Cleanup müssen ausschließlich eigene Testdaten betreffen. Der separate native PostgreSQL-Testcluster bleibt entfernt. Den vorhandenen Docker-Postgres gemäß AGENTS.md verwenden, keine neue Testinfrastruktur aufbauen. Übersprungene Tests sind nicht bestanden.

Prüfstand 2026-10-04: Die oben beschriebene Kürzung ist kein aktuelles Testinventar. Tatsächlich entdeckt und ausgeführt wurden 14 API-Specs mit 415 Fällen, vier CLI-Testdateien mit 16 Fällen und sechs Web-Testdateien mit 130 Fällen. Nur `database/remove-antivirus-dependency.pg.spec.ts` verwendet dabei echtes PostgreSQL. Die oben verlangte Kapital-Altfallsuite ist im aktuellen Checkout nicht vorhanden; ihre Abdeckung bleibt unbestätigt. Dieser Befund hebt die Erhaltungsvorgabe nicht auf und erteilt keine Freigabe für neue oder geänderte Tests. Die separate Website hat Typecheck, Lint und Build, aber kein Testskript.

### Verbindliche fachliche Korrekturen

Die vom Auftraggeber zur Umsetzung beauftragten Reports `audit-vibeaccounting-2026-09-04.md` und `report-rechtlicher-soll-pruefkatalog-2026-09-04.md` korrigieren die folgenden historischen v1-Regeln. Dieser Abschnitt hat Vorrang vor widersprechenden Passagen weiter unten. Er beschreibt Sollverhalten, keinen Nachweis der vollständigen Implementierung.

- Authentisierung gewährt keinen globalen Datenzugriff. Registrierung ist geschlossen; Benutzer und Tokens sind an Mandant, Eigentümer, Rolle, Scopes und Laufzeit gebunden. Fachliche Exporte enthalten keine Authentifizierungsgeheimnisse.
- Eine UG führt doppelte Buchführung. Jede festgeschriebene Buchung hat verschiedene, vorhandene Konten und ausgeglichene Soll-/Habenseiten. Festschreibung, Storno, Periodensperren und Historie sind verbindlich. Steuerlich relevante Originale werden nicht regulär hart gelöscht.
- Der bisherige §8-Wartekontoablauf ist fachlich falsch und wird ersetzt. Bei Rechnungsstellung entsteht die Bruttoforderung gegen Nettoerlös und getrennte Umsatzsteuer je Steuergruppe, unabhängig vom Zahlungsstatus. Jede Zahlung bucht Bank gegen Forderung mit ihrem tatsächlichen Zahlungsdatum. Überzahlungen sind Verbindlichkeiten, keine zusätzlichen Erlöse. Bei Istversteuerung ist nicht fällige von fälliger Umsatzsteuer zu unterscheiden und bei Zahlung proportional umzubuchen. Die handelsrechtliche Erlösrealisierung wird dadurch nicht verschoben. UStVA und EÜR dürfen Erlöse oder Steuern nicht doppelt zählen.
- Rechnung, Steuerzeilen, Zahlung, Nummernvergabe und zugehörige Audit-Ereignisse werden auf demselben Datenbankclient atomar gespeichert. Keine Erfolgsmeldung bei fehlgeschlagenem Posting. Teilzahlungen, Steuergruppen und Stornos bleiben auf den Ursprung zurückführbar.
- Rechnungsnummern werden erst bei Finalisierung vergeben. Rechnung, Angebot und Beleg haben getrennte Kreise. Pflichtangaben werden serverseitig geprüft. Finalisierte PDF/XML-Originale werden unveränderbar gehasht gespeichert und unverändert versandt.
- Dashboard und EÜR sind kein HGB-Abschluss. SuSa, Bilanz und GuV beruhen auf denselben tatsächlichen Journalzeilen. Berichte dürfen fehlende Buchungen nicht durch erfundene Ausgleichsposten kaschieren.
- Der Z3-Export liefert vollständige Beziehungen, Historie, Originalbytes, Manifest und Prüfsummen.
- Release-Gates müssen API, Web und CLI wirklich ausführen. Übersprungene Skripte, gemockte Datenbankabfragen und reine Syntaxprüfungen zählen nicht als PostgreSQL-, HTTP- oder Browser-End-to-End-Nachweis.
- Betriebliche, vertragliche und fachliche Freigaben werden nur mit tatsächlicher Evidenz abgeschlossen. Nicht implementierte oder extern nicht verifizierte Anforderungen bleiben ausdrücklich offen.

### E-Mail-Versand über Unosend

Rechnungen, Angebote und Steuernummer-Ergänzungen werden ausschließlich über `POST https://api.unosend.co/emails` versandt. Archivierte Originalbytes werden als Base64-Anhänge mit MIME-Typ übertragen. Öffnungs- und Klicktracking sind explizit deaktiviert. Empfängerpolicy, gemeinsames Tageslimit und Audit bleiben verbindlich. Die Annahme durch Unosend bedeutet Einreihung zum Versand, keinen Zustellnachweis. Provider-ID wird bei bestätigter Annahme protokolliert. Timeout, Verbindungsabbruch oder eine unklare Providerantwort dürfen nicht zu automatischen Wiederholungen führen. Der historische Ergänzungsstatus `smtp_accepted` bleibt aus Kompatibilitätsgründen erhalten und bezeichnet auch die bestätigte Provider-Annahme; bestehende Historie wird nicht umgeschrieben.

### Nachvollziehbare Ergänzung einer Steuernummer

Der beauftragte Ergänzungsweg und die ausdrücklich gewählte PDF-Finalisierung folgen [INVOICE-TAX-SUPPLEMENTS.md](INVOICE-TAX-SUPPLEMENTS.md). Dieser Zusatz präzisiert die historische Pflicht zur gemeinsamen PDF/XML-Erzeugung: geprüfte gewöhnliche Inlands-PDF-Rechnungen archivieren nur PDF, niemals unvollständiges XRechnung-XML. Die Kleinbetragsgrenze beträgt einschließlich 250 EUR brutto. Größere Neurechnungen bleiben ohne beide alternativ ausreichenden Nummern im Normalweg gesperrt. Ausschließlich das ausdrücklich bestätigte `pending_tax`-Opt-in erlaubt den beschriebenen formal unvollständigen Inlands-PDF-Sonderweg bei tatsächlich eingereichtem Antrag. Unterstützt sind der abgeschlossene Einzelzeitraum und die ausdrücklich kombinierte Monatsregistrierung nach [INVOICE-MONTHLY-PENDING-TAX.md](INVOICE-MONTHLY-PENDING-TAX.md). Der Antrag ersetzt keine fehlende Pflichtangabe und macht keine Vorsteuer- oder Zahlungszusage. Originale und Buchhaltung bleiben bei Ergänzung unverändert; separate Belege und Versandereignisse sind mandantengebunden und historisiert. Nicht unterstützte Formate und Sonderfälle bleiben gesperrt.

### Bearbeitbare Rechnungsergänzungen

Der zusätzlich beauftragte Ergänzungsentwurf folgt dem [Entwurfsvertrag](INVOICE-TAX-SUPPLEMENTS.md#bearbeitbare-ergänzungsentwürfe). Entwurf anlegen, versionsgeprüft bearbeiten, schreibfrei prüfen und als Entwurf dargestelltes PDF lesen sind von der ausdrücklichen Finalisierung und dem separaten Versand getrennt. Finalisierung verwendet den gemeinsamen Ergänzungs-Archivwriter und das tatsächliche Ausstellungsdatum. Bestehende endgültige Ergänzungen und der unmittelbar ausstellende bisherige POST-Vertrag bleiben kompatibel. Ein Arbeitsstand erfüllt keine Ergänzungs- oder Übermittlungspflicht und verändert weder Rechnungsoriginal noch Buchhaltung. Keine Produktions- oder Deploymentfreigabe.

### Wiederverwendbare Rechnungsvorlagen

Der beauftragte Vorlagenablauf folgt [INVOICE-TEMPLATES.md](INVOICE-TEMPLATES.md). Benannte kundenbezogene Vorlagen sind von Rechnungen getrennte Arbeitsdaten. Jede Verwendung erzeugt einen unabhängigen Entwurf mit ausdrücklich gewähltem Monat, tatsächlichen Rechnungsdaten und aktuellen eigenen Verkäuferdaten. Kein automatischer Nummernverbrauch, keine Buchung, Finalisierung oder Zustellung. Mandantentrennung, Versionsprüfung und Idempotenz sichern Speichern und Kopieren; historische Rechnungssnapshots bleiben unverändert.

### Pflichtfelder und monatliche Leistungszeiträume

Der aktuelle Auftrag zur sevdesk-orientierten Erfassung korrigiert die bisherigen zusätzlichen Produktpflichten für gewöhnliche Rechnungsentwürfe. Das Datenmodell darf dafür angepasst werden. Unvollständige Entwürfe sind speicherbare Arbeitsstände; fehlende Werte bleiben fehlend und dürfen nicht durch fingierte Kunden, Preise, Steuerangaben oder Leistungsabschlüsse ersetzt werden. Speichern und die sichtbar als Entwurf gekennzeichnete Vorschau verbrauchen keine Rechnungsnummer und erzeugen weder Buchung noch Archivoriginal oder Versand. Format- und Sicherheitsprüfung bleiben aktiv. Die vollständigen Anforderungen an die Ausstellung werden erst vor der Finalisierung verbindlich geprüft.

Ein ausdrücklich gewähltes gemeinsames Liefer-/Leistungsdatum oder ein gemeinsamer Zeitraum genügt für gewöhnliche Positionen. Abweichende Einzelperioden und die gesonderten Monatsleistungswege bleiben verfügbar, sind aber keine allgemeine Eingabepflicht. Ein Datum oder abgelaufener Zeitraum bestätigt weiterhin keinen Leistungsabschluss. Ein gespeicherter Kundenkontakt ist keine Voraussetzung für eine Rechnung mit frei erfasstem Empfänger; gesetzliche Käuferangaben und zulässige Kleinbetragsausnahmen werden beim Ausstellen geprüft. Bei genau einer eigenen Firma wird der Aussteller eindeutig aufgelöst, bei mehreren nicht geraten.

Rechnungsanhänge dürfen ohne Belegdatum und ohne Verbrauch eines Belegnummernkreises als reine Anhänge gespeichert werden. Originalintegrität, Mandantentrennung, Uploadlimits, Schutz gebundener finaler Originale und Z3-Export bleiben verbindlich; die Anforderungen an gewöhnliche Buchhaltungsbelege werden dadurch nicht gelockert. Länderwahl und Steuerregelwahl verbergen technische Codes und synchronisieren zusammengehörige Eingaben. Bestehende zusätzliche Rechnungstexte bleiben erhalten; ein neues internes Notizsystem wird nicht eingeführt. Rich Text, Dokumentdesign, zusätzliche Ausstellungs-/Versandfunktionen sowie neue Rabatt-/Währungs-/Steuerfinalisierungen sind nicht Teil dieser Erfassungsvereinfachung. OSS ist ausdrücklich zurückgestellt.

Diese Regeln haben Vorrang vor den früheren Entwurfspflichten in [INVOICE-REQUIRED-FIELDS.md](INVOICE-REQUIRED-FIELDS.md). Vorlagen behalten ihre bisherigen wiederverwendbaren Zeitraum- und Zahlungsregeln. Historische finale Daten und Originale werden nicht umgeschrieben; kein automatischer 14-Tage-Standard wird eingeführt.

Die zusätzlich beauftragte sevdesk-orientierte Rechnungserfassung folgt [INVOICE-EDITOR.md](INVOICE-EDITOR.md). Sie erweitert gewöhnliche Entwürfe um rechnungsspezifische Empfängerangaben, Dokumenttexte, Rabatte, Skontobedingungen, Währung und Steuerregelung sowie eine reine PDF-Vorschau ohne Schreibwirkung. Neue Werte müssen tatsächlich gespeichert, zurückgelesen und korrekt gerendert werden. Mandantentrennung, Idempotenz, Versionsprüfung und historische Originale bleiben verbindlich. Nicht fachlich unterstützte Steuer- oder Währungswirkungen werden explizit gesperrt, niemals als gewöhnlicher EUR-Inlandsfall verbucht.

Der ausdrücklich gewählte Monatsweg folgt [INVOICE-SERVICE-PERIODS.md](INVOICE-SERVICE-PERIODS.md). Für noch unerbrachte Monatsleistungen ist die Rechnung zunächst eine Zahlungsanforderung, keine vorzeitig realisierte Hauptbuchforderung. Echte Vorauszahlungen, belegter Leistungsabschluss und spätere Zahlungen werden getrennt und genau einmal gebucht. Diese Regel präzisiert die allgemeine Rechnungsbuchung oben und hat bei registrierten Monatsleistungen Vorrang. Der neue Writer ersetzt dort den alten, auch beim bestehenden Payments-Endpunkt. Unterstützt sind gewöhnliche Inlandsleistungen in EUR, 19 Prozent, Soll, SKR04. Die Kombination mit `pending_tax.service_scope:'monthly_services'` folgt dem gesonderten [Kombinationsvertrag](INVOICE-MONTHLY-PENDING-TAX.md) und setzt eine echte Monatsregistrierung voraus; erlaubte Kleinbetragsrechnungen ohne Steuerkennung bleiben möglich. Eine laufende Position verlängert keine bereits entstandene Rechnungsfrist. Nummernergänzung und Versand lösen niemals wirtschaftliche Buchungen aus.

### Vollständige Verkäuferangaben und lesbare PDFs

Der beauftragte Daten- und Darstellungsweg folgt [INVOICE-SELLER-DATA.md](INVOICE-SELLER-DATA.md). Geschäftsführer, separat bestätigter Satzungssitz und vorhandene Registerangaben gehören in neue Verkäufer-Snapshots und deren PDFs. Der Satzungssitz wird nicht aus der Postanschrift geraten; unbekannte Registerdaten bleiben unbekannt. Vorschauen sind sichtbar Entwürfe, Zahlen werden deutsch und ohne Präzisionsverlust dargestellt. Archivierte Originale bleiben unverändert. Diese Felder sind keine umfassende gesellschafts- oder steuerrechtliche Freigabe.

### Explizit unbegrenzte API-Tokens

`POST /v1/tokens` bleibt ausschließlich über eine berechtigte Web-Session zulässig. `expiresInDays` fehlt: 30 Tage; Ganzzahl 1 bis 90: befristeter Token; explizit JSON `null`: kein automatischer Ablauf. Andere Werte sind ungültig. Antwort, Metadaten und Audit verwenden für unbegrenzte Tokens `expiresAt: null`, die Datenbank `expires_at IS NULL`. Eine additive Migration erlaubt diese bewusste Neuanlage, ohne vorhandene Tokens zu verlängern oder widerrufene Tokens zu reaktivieren.

Web bietet „Unbegrenzt“ als ausdrückliches Opt-in an, Standard bleiben 30 Tage und Scope `read`. Unbegrenzt ändert weder Rolle noch Scopes; Mandantenbindung, aktuelle Rolle, Kontosperrung und Widerruf werden weiterhin geprüft. Bei Verlust ist ein Widerruf nötig, weil der Token nicht automatisch abläuft. Fehlende oder ungültige Metadaten dürfen nicht als unbegrenzt angezeigt werden. Der CLI-Adapter serialisiert `--no-expiry` als `expiresInDays: null`; mit `--expires-in-days` ist es unvereinbar. Dies hebt die Sessionpflicht zur Ausstellung nicht auf.

### DATEV-orientiertes Steuerfallmodell und Buchungsstatus

Der beauftragte lokale Modellwechsel folgt [TAX-MODEL.md](TAX-MODEL.md). Dieser Vertrag hat für neue Erfassungen nach dem Cutover Vorrang vor den historischen Steuerkategorien und der alten Kapital-Klassifikation.

- Steuerfall, Unterfall, Satzstatus/Satz und Vorsteuerbehandlung mit bestätigter Aufteilung sind getrennte Angaben. Der Server versioniert den Fachfall und liefert den gemeinsamen Katalog unter `GET /v1/bookings/tax-cases`. Seine 52 Bezeichnungen sind nicht mit 52 vollständig unterstützten Steuerberechnungen gleichzusetzen. Spezialberechnungen und separate Meldewege bleiben ausdrücklich gesperrt, soweit nicht implementiert.
- Neue manuelle Buchungen beginnen standardmäßig als `draft`. Der Lebenszyklus enthält nur `draft`, `posted` und `reversed`. Prüfung, Zahlung, Bankzuordnung und Meldung sind getrennte Zustände. `payment` ist eine Buchungsrolle, `null` als Steuerfall ist ungeklärt. Ungeklärte Fälle werden nicht aus einer Prüfung entfernt, indem man sie als Zahlung oder Nullsteuerfall bezeichnet.
- Die neue Stammkapitalentstehung verwendet `tax_category: 'non-taxable-outside-exchange'`, `tax_subcase: 'share-capital-contribution'`, `tax_rate_status: 'not-applicable'`, `tax_rate: null`, `input_tax_deduction: 'not-applicable'` und Steuer null. Der abgegrenzte Fall bleibt Entry/EUR/SKR04, Soll 1298 an Haben 2900. Die spätere Zahlung, Soll 1800 an Haben 1298, bleibt ein eigener Zahlungsvorgang mit genau einer Kontierungszeile neben dem Bankursprung.
- Realisierte Kursdifferenzen verwenden `tax_category: 'non-taxable-outside-exchange'`, `tax_subcase: 'realized-exchange-difference'`, nicht anwendbaren Satz und Vorsteuerabzug und Steuer null. Abgegrenzt ist `manual`/Entry/EUR/SKR04, Verlust Soll 6880 oder Gewinn Haben 4840 gegen Bank, Geldtransit, Verrechnung, 3300 oder Personenkonto. 4840/6880 lehnen andere Steuerfälle ab. Keine UStVA-Wirkung. Details in [TAX-MODEL.md](TAX-MODEL.md#realisierte-kursdifferenzen).
- Reverse-Charge-Steuerschuld und zulässige Vorsteuer werden aus demselben bestätigten Fachvorgang erzeugt. Vollabzug, Nichtabzug und bestätigter Teilabzug sind keine getrennten Steuerkategorien. Unbestätigte Aufteilung sperrt die Festschreibung.
- Satz `known` mit 0, Satz `not-applicable` und Satz `unknown` bleiben verschieden. Konto, freie Kategorie, ertragsteuerlicher Betriebsausgabenabzug und DATEV-Schlüssel sind keine Ersatz-Steuerklassifikation.
- Neue Snapshots, Fingerprints, Prüfexporte und Backups erhalten den neuen Regelstand und seine Voraussetzungen. Alte Originale und Hashes werden nicht neu geschrieben. Generalumkehr und fachliche Folgekorrekturen behalten Original und nachvollziehbare Gegenwirkung; keine Rückkehr von `posted` nach `draft`.
- Die Migration ist ein vorbereiteter Clean-Cutover, kein Datenlöschwerkzeug. Bei vorhandenem betroffenen Finanzbestand bricht sie ab. Ein späterer Reset samt vollständiger Archivierung, produktive Migration und Deployment benötigen Max' separates Go. Alte angewendete Migrationen und das Referenzfrontend `apps/legacy` bleiben erhalten.

Die frühere Kapital-Klassifikation und ihr produktiver Nachweisfehler sind historische/operative Altfälle. Der neue Writer braucht keine einmalige Altfallentscheidung. Dieser Auftrag repariert oder verändert den produktiven Altbestand nicht. Der historische Ablauf ist in [CAPITAL-BOOKINGS.md](CAPITAL-BOOKINGS.md) dokumentiert; seine alten Kategorie-/Satzwerte sind keine neuen Eingabewerte.

### Abgabeakte für externe Steuerübermittlung

Die tatsächliche Steuerübermittlung ist laut ausdrücklicher Nutzerentscheidung nicht Teil dieses Auftrags. Die externe DATEV-Abnahme bleibt offen. Lokale Aufzeichnungen, korrekte Steuerberechnung und Abschlussvorbereitung bleiben technische Anforderungen; ein gespeichertes Dokument beweist keine behördliche Annahme.

`/v1/filings` ergänzt den reinen Bericht um eine unveränderbare Abgabeakte. Das ist keine ELSTER-Übermittlung und erzeugt keine behördliche Annahme.

- `GET /v1/filings` und `GET /v1/filings/:id` liefern ausschließlich Akten des authentisierten Mandanten, mit stabilem Snapshot, Hash, Ursprungsbuchungs-IDs, Version und Ereignissen. Listen sind paginiert.
- `GET /v1/ustva/preview` und jede gelesene UStVA-Akte enthalten zusätzlich `official_form`: die abgeleiteten Werte des Vordrucks USt 1 A 2026. Bemessungsgrundlagen stehen in vollen Euro ohne Cent, Steuer- und Vorsteuerbeträge mit Cent. Die Steuer zu Kz 81, 86, 89 und 93 berechnet das Formular aus der vollen-Euro-Grundlage, Kz 36, 47, 85, 98, 66, 61, 62 und 67 stammen centgenau aus dem Journal. Zeilen 37, 45, 48 und Kz 83 folgen daraus. `official_form` wird bei jedem Lesen aus Summen bzw. gespeichertem Snapshot abgeleitet, nie gespeichert und nicht im Fingerprint enthalten. Für Snapshots ohne Schema 2026 ist es `null`. Status bleibt `preview`, `submission_ready: false`. Vertrag: [report-contract.md](../apps/api/src/ustva/report-contract.md).
- `GET /v1/ustva/export?month=2026-MM|2026-Q1..Q4&method=soll|ist&format=elster-xml&tax_state=SN[&company_id=][&allow_drafts=true][&corrected=true]` (CLI `ustva export`, Bindestrich-Schreibweise ebenfalls) ist schreibfrei und liefert `application/xml; charset=ISO-8859-15`: nur die Nutzdaten `Anmeldungssteuern` (Namespace `http://finkonsens.de/elster/elsteranmeldung/ustva/v{Jahr}`, Attribut `version`) ohne Elster-/Transfer-/Nutzdaten-Header, für Mein ELSTER → Datenübernahme → XML-Import. Werte ausschließlich aus `official_form`; Kennzahlen ungleich null numerisch aufsteigend, Kz 83 nur mit `include_kz83=true` (sonst rechnet ELSTER sie; OpenFiBus Wert steht zum Abgleich im Header `X-OpenFibu-Kz83`), Kz 09 nie, Kz 10 nur mit `corrected`. Zeitraum 01–12 bzw. 41–44. Steuernummer aus dem eigenen Firmenkontakt im 13-stelligen ELSTER-Format, derzeit nur Sachsen (`2FF/BBB/UUUUP` → `32FF0BBBUUUUP`); andere Länder `400 tax_state_unsupported`, anderes Format `400 tax_number_format_unsupported`. Mehrere eigene Firmen `400 own_company_ambiguous` mit `candidates`, Auswahl über `company_id`. `official_form.blocked` → `409 ustva_blocked`, Entwürfe ohne `allow_drafts` → `409 contains_drafts`. Nicht darstellbare Zeichen → `400 character_not_encodable`. Keine Übermittlung, kein ERiC.
- `POST /v1/filings` nimmt `{kind:'ustva', period:'YYYY-MM'|'YYYY-Q1'|'YYYY', method:'soll'|'ist', reason:string, replaces_id?:UUID}` entgegen. Die API erzeugt den Snapshot selbst aus dem aktuellen Journal, nicht aus vom Client behaupteten Summen. Methoden-/Periodenunterstützung richtet sich nach dem tatsächlichen UStVA-Berechner. Eine Folgeversion muss ihre unmittelbare Vorgängerversion derselben Meldeakte referenzieren. Keine still überschriebenen Versionen.
- `POST /v1/filings/:id/events` nimmt `{type:'submitted'|'accepted'|'rejected', document_id:UUID, reference:string, note:string}` entgegen. Ein Ereignis referenziert ein tatsächlich archiviertes Original desselben Mandanten. `submitted` benötigt eine noch aktuelle Abgabeversion und eine archivierte Abgabedatei. `accepted`/`rejected` benötigen einen vorangegangenen Versand und ein gespeichertes Rückmeldeoriginal. Keine frei gesetzten Erfolgsflags, kein mehrfacher terminaler Zustand. Erneute Meldungen sind neue Versionen.
- Erstellung und Ereignisse sind Eigentümeraktionen mit transaktionaler Historie. Snapshot und Ereignisse sind auf Datenbankebene gegen Änderung/Löschung geschützt; Verbindungen sind mandantengebundene Fremdschlüssel. API-Token benötigen zusätzlich den passenden Schreib-/Adminscope. Exporte (Z3) müssen diese Akten und Dokumentverbindungen vollständig berücksichtigen.
- Ein hinterlegtes Annahmeprotokoll dokumentiert die Erklärung des zuständigen Benutzers. Echtheit und tatsächliche externe Annahme werden nicht aus Dateiname oder API-Erfolg abgeleitet. Die verantwortliche Person und das externe Übergabeverfahren bleiben nachweispflichtig.

### Noch erforderliche fachliche Abläufe

- Der Jahresabschluss benötigt einen versionierten, unveränderlichen Stand mit zugrunde liegenden Journalzeilen, Kontenzuordnung, Anlagenspiegel, Abstimmungen, Abschlussentscheidungen und archivierten Belegen. Eine fachliche Freigabe darf nur eine zuständige Person erteilen; offene Differenzen und fehlende Pflichtunterlagen sperren die Freigabe. Kein automatischer Statuswechsel von einer Vorschau zum fertigen HGB-/Steuerabschluss. Die Software darf die tatsächlichen Gründungs-, Finanzamts- oder Gesellschafterunterlagen nicht erfinden.
- Bei bereits bezahlten Rechnungen sind Korrekturrechnung, Rückzahlungsverpflichtung und tatsächliche Rückzahlung getrennte Vorgänge. Der Eingang einer Zahlung darf durch Storno nicht nachträglich gelöscht oder als zurückgezahlt dargestellt werden. Eine Rückzahlung braucht ihren tatsächlichen Tag, Betrag, Bank-/Kassenkonto und Nachweis, unveränderliche Ursprungsverknüpfung sowie Schutz gegen Wiederholung und Überschreitung. Der Zeitpunkt der Umsatzsteuerkorrektur folgt dem belegten Korrekturgrund, nicht pauschal dem Rechnungsstorno.
- Anlagenabgänge benötigen einen tatsächlichen Abgangstag, Abgangsgrund, Nachweis und nachvollziehbare Restbuchwertausbuchung. Ein bloßes Abgangsjahr ist kein Buchungsauftrag. Verkaufsentgelt und Steuer dürfen bei einer bereits gebuchten Verkaufsrechnung nicht doppelt gebucht werden. Nicht unterstützte Sonderfälle werden begründet gesperrt.

Stack (Next.js + NestJS + **Postgres** + Better Auth + Agent-CLI).
**Diffs zum Original:** kein Einzelbenutzer-Modus ohne Login (immer Auth, internet-facing) — dafür Better Auth statt scrypt/sessions; **keine SQL-Konsole** (Sicherheitsrisiko, entfällt ersatzlos); **kein lokales Backup nach /backup** (Postgres-Dumps via Coolify statt 7-Zip) — dafür DB-Export als SQL-INSERT-Dump; Rebrand auf OpenFibu.

## 1. Begriffe & Geld

- **Geld**: alle Beträge als BIGINT Minor Units, SCALE=4 (1 Unit = 0,0001 EUR), ROUND_HALF_UP. API nimmt Euro-Dezimale als String oder Number entgegen (`"19.99"`, `19.99`, deutsches `"1.234,56"` wird akzeptiert), speichert BIGINT. Responses enthalten **beide** Formen: `amount` (Minor Units, Integer) + `amount_eur` (String mit 2 Dezimalen). Steuerberechnung Brutto→MwSt-Anteil in Minor Units.
- **Booking**: Buchungstransaktion, Typ `bank` (echte Bankbewegung) oder `entry` (Buchungssatz). Splits via `parent_booking_id`. Bank↔Entry auto-verknüpft (Matching wie Original `link_bank_to_entries`: Betrag + Datum + IBAN-Nähe).
- **Invoice**: Rechnung ODER Angebot (`document_type`: `invoice|quote`). Snapshot-Prinzip: Verkäufer-/Käuferdaten als Kopie auf der Rechnung.
- **Tenant-Modell v1: Single-Workspace.** Jede authentifizierte Identität (Session ODER Token) hat volles CRUD auf alle Daten. Kein Row-Ownership, kein Sharing.
- **API-Token**: Personal Access Token für CLI/Agents, Format `va_<48 hex>` (Prefix `va_`).

## 2. Storage — Postgres (drizzle + pg)

`DATABASE_URL` (lokal `postgres://postgres@localhost:55436/vibeaccounting_dev`, Prod via Coolify-Postgres). Migrationen via drizzle-kit, committed unter `apps/api/drizzle/`.

### Tabellen `user`, `session`, `account`, `verification` (Better Auth)

Von Better Auth verwaltet (Drizzle-Adapter). Nicht manuell verändern.

### Tabelle `chart_of_accounts` (SKR)

| Spalte | Typ | Constraints |
| --- | --- | --- |
| `id` | UUID | PK (App-Layer `randomUUID`) |
| `framework` | TEXT | NOT NULL (nur `04`, sonst 400) |
| `number` | TEXT | NOT NULL (Kontonummer) |
| `name` | TEXT | NOT NULL |
| `is_default` | BOOLEAN | NOT NULL DEFAULT false (Standard = nach Entfernen des Hakens editier-/löschbar) |
| `show_in_menu` | BOOLEAN | NOT NULL DEFAULT true |
| `created_at`/`updated_at` | TIMESTAMPTZ | NOT NULL DEFAULT now() |

UNIQUE(`framework`,`number`). Referenz-Schutz: Löschen bei Verwendung in Bookings → 409. Seed bei leerer Tabelle: Standard-SKR04 aus `apps/api/src/seed/`.

### Tabelle `bank_accounts`

`id` PK (UUID), `name` TEXT NOT NULL, `holder`/`iban`/`bic`/`bank_name` TEXT DEFAULT `''`, `skr_account` TEXT DEFAULT `''` (Doppik-Erkennung), `is_cash` BOOLEAN DEFAULT false. Kasse wird beim Boot angelegt (`name='Kasse'`, `is_cash=true`), nicht löschbar (409).

### Tabelle `contacts` (+ 3NF)

- `contacts`: `id` PK, `entity_type` (`company|person`), `display_name` NOT NULL, `abbreviation` TEXT DEFAULT `''`, `email`/`phone`/`website`/`notes` DEFAULT `''`, timestamps.
- `contact_addresses` (1:n): `id`, `contact_id` FK CASCADE, `kind` (`billing|shipping|other`), `street`, `zip`, `city`, `country` DEFAULT `'DE'`.
- `company_details` (1:1): `contact_id` PK/FK CASCADE, `legal_name`, `tax_id` (USt-IdNr.), `tax_number` (Steuernummer), `commercial_register`, `managing_director`, `logo_path`.
- `person_details` (1:1): `contact_id` PK/FK CASCADE, `first_name`, `last_name`, `birth_date` (ISO), `position`.
- `contact_type_links` (n:m): (`contact_id` CASCADE, `type` ENUM `customer|supplier|own|insurance|other`) PK-both.
- `person_roles` (n:m): (`contact_id` CASCADE, `role` TEXT) — Rollen frei.
- Eigene Firma: Kontakt mit Typ `own` (für Rechnungs-Snapshot-Auswahl, Multi-Company).

### Tabelle `categories`

`id` PK, `name` NOT NULL, `parent_id` NULL → self FK SET NULL (Hierarchie), `kind` (`private|business`) DEFAULT `'business'`.

### Tabelle `articles`

`id` PK, `name` NOT NULL, `unit` DEFAULT `'Stk'`, `net_price` BIGINT NOT NULL DEFAULT 0 (Minor Units), `net_price_eur` Response-Only, `tax_rate` NUMERIC(5,2) DEFAULT 19, `active` BOOLEAN DEFAULT true.

### Tabelle `number_ranges`

`id` PK, `kind` (`invoice|receipt`) NOT NULL, `prefix` TEXT DEFAULT `''` (z. B. `R`), `letter` TEXT DEFAULT `''`, `current` INTEGER DEFAULT 0, `year` INTEGER (Jahreswechsel-Support). Format: `YY[Buchstabe][Präfix]###` (z. B. `26R001`). `next_number(kind)` vergibt atomar (Transaktion + Row-Lock) und verbraucht die Nummer erst beim Speichern.

### Tabelle `documents` (Dokumente mit unterschiedlicher fachlicher Rolle)

Begriffe und Beziehungen sind in [GLOSSARY.md](GLOSSARY.md) definiert. `kind='document'` bezeichnet einen gewöhnlichen Beleg, `kind='bank_source'` einen Bankimport-Nachweis und `kind='invoice_attachment'` einen separat verwalteten Rechnungsanhang. Eine XML-Datei ist nicht automatisch eine Rechnung.

`id` PK, `number` TEXT NOT NULL (bei gewöhnlichen Belegen aus Nummernkreis `receipt`, manuell übersteuerbar), `date` DATE NOT NULL, `filename`/`path` TEXT (Originalspeicher, Serve via API mit Auth), `info` TEXT DEFAULT `''`, `kind`, timestamps. Bankimport-Nachweise erhalten eine technische Kennung `BANK-<UUID>` und verbrauchen keine Belegnummer. Der FinTS-Vorschauablauf erhält CAMT-/MT940-Originalbytes und verknüpft sie über `bank_sources` mit dem Importlauf; eine spätere Übernahme bindet die importierten Banktransaktionen an diesen Nachweis. Das erzeugt weder eine Eingangsrechnung noch eine Festschreibung.

`GET /v1/documents` liefert gewöhnliche Belege und Bankimport-Nachweise, keine separat verwalteten Rechnungsanhänge. Die Weboberfläche trennt Belege und Bankimport-Nachweise anhand von `kind`, ohne die Originale zu löschen. `links[].type='booking'` ist eine technische Relation zur Tabelle `bookings`; das additive `booking_type='bank'` kennzeichnet dabei eine Banktransaktion und keine Finanzbuchhaltungsbuchung.

Die Anwendung benötigt keinen Virenscanner und führt keine automatische Malwareprüfung aus. Uploads und Bankoriginale behalten Typ-/Formatprüfung, Größenlimits, Mandantentrennung, sichere Download-Header und bytegenaue SHA-256-Integritätsprüfung. Der frühere Endpunkt `POST /v1/documents/:id/scan` entfällt. Historische Scanner-Metadaten und die ungenutzte Datenbankspalte `quarantined` bleiben für unveränderte Altbelege und Backups erhalten, beeinflussen aber keine Freigabe oder Fachprüfung. Migration `0046_remove_antivirus_dependency.sql` entfernt ausschließlich die entsprechenden Bedingungen aus bestehenden Datenbank-Guards, ohne Originale, Audit oder Fachhistorie umzuschreiben.

### Tabelle `bookings`

`id` PK, `type` (`bank|entry`) NOT NULL, `parent_booking_id` NULL → self FK CASCADE (Splits: Kinder je Bankbewegung; Umbuchungen wie Privatanteil zählen als nicht-bankwirksam), `booking_date` DATE NOT NULL, `tax_date` DATE NULL (default = booking_date), `coa_id` NULL → chart_of_accounts, `counter_coa_id` NULL, `tax_rate` NUMERIC(5,2) DEFAULT 0, `tax_amount` BIGINT DEFAULT 0, `amount` BIGINT NOT NULL (Minor Units, Vorzeichen wie Original), `currency` (`EUR|USD|GBP|CHF`) DEFAULT `'EUR'`, `contact_id` NULL → contacts SET NULL, `category_id` NULL → categories SET NULL, `document_number` TEXT DEFAULT `''`, `foreign_iban` TEXT DEFAULT `''`, `notes` TEXT DEFAULT `''`, timestamps. Index (`booking_date`), (`coa_id`), (`parent_booking_id`).

- Merged Display: Bankbuchungen liefern verknüpfte Entry-Daten mit (SKR-Konto, Steuersatz, Belegnr.).
- Status derived: `linked|open` (bank), `ok` (entry / Split-Kopf mit vollständig gebuchten Kindern).
- Doppik-Filter: reine Gegenbuchungen auf Bankkonten (SKR = `bank_accounts.skr_account`) werden in Listen standardmäßig ausgeblendet (`?include_counter=true` zeigt sie).
- `GET /v1/bookings/suggest?bank_id=` — Vorschlag aus Historie desselben Empfängers (SKR + Steuer der letzten passenden Buchung, nächste Belegnr.; Split-Vorlage → gesamte Aufteilung als Vorschlag, nichts gespeichert).

### Tabelle `booking_documents` (n:m)

(`booking_id` CASCADE, `document_id` CASCADE) PK-both (UNIQUE verhindert Doppel-Verknüpfung).

### Tabellen `invoices` + `invoice_items`

- `invoices`: `id` PK, `document_type` (`invoice|quote`) DEFAULT `'invoice'`, `number` TEXT UNIQUE NOT NULL (aus Nummernkreis), `status` (`draft|final|sent|paid|partial|overdue|cancelled` für invoices; quotes: `draft|sent|accepted|declined|expired`) DEFAULT `'draft'`, `seller_snapshot` JSONB NOT NULL (eigene Firma als Kopie + Logo), `buyer_snapshot` JSONB NOT NULL (Kontakt als Kopie), `contact_id` NULL → contacts SET NULL (Referenz, Snapshots bleiben), `source_quote_id` NULL → self (Angebot→Rechnung-Umwandlung), `issue_date`/`due_date`/`valid_until` (quotes) DATE, `notes` TEXT DEFAULT `''`, Summen DENORMALISIERT + recompute: `net_total`, `tax_total`, `gross_total` (BIGINT Minor Units), timestamps.
- `invoice_items`: `id` PK, `invoice_id` FK CASCADE, `position` INTEGER, `article_id` NULL → articles SET NULL, `description` NOT NULL, `quantity` NUMERIC(12,4) DEFAULT 1, `unit` DEFAULT `'Stk'`, `net_price` BIGINT (Minor Units), `tax_rate` NUMERIC(5,2).
- Status-Flow serverseitig erzwungen: `draft→final→sent→paid`, `sent→partial→paid`, jederzeit `→cancelled`; `final` friert Nummern/Snapshots ein. `sent` bucht Forderung (siehe §8 Offene Posten).
- Zahlungen: `invoice_payments` (`id`, `invoice_id` CASCADE, `booking_id` NULL → bookings SET NULL, `amount` BIGINT, `paid_at` DATE). Teilzahlungen erlaubt; `paid` erst bei Vollzahlung.

### Tabelle `reminders` (Mahnwesen)

`id` PK, `invoice_id` FK CASCADE, `level` (1=Erinnerung, 2=Mahnung, 3=Inkasso), `sent_at` TIMESTAMPTZ, `notes`. Fälligkeitsvorschau: überfällige + in 7 Tagen fällige `sent`-Rechnungen.

### Tabellen `asset_categories`, `assets`, `asset_depreciations`

- `asset_categories`: 30 BMF-Kategorien aus Original-Seed, `id` PK, `name` NOT NULL, `useful_life_years` NUMERIC, `code` TEXT.
- `assets`: `id` PK, `inventory_number` UNIQUE (`INV-YY-###`, atomar wie Nummernkreise), `name` NOT NULL, `category_id` → categories, `acquired_at` DATE, `cost` BIGINT (Minor Units), `method` (`linear|declining|gwg`; GWG nur ≤ 800 EUR netto, sonst 400), `useful_life_years` OVERRIDE NULL, `parent_id` NULL → self (Sub-Anlagen), `booking_id` NULL → bookings (AfA-Buchung), `notes`.
- `asset_depreciations`: (`asset_id` CASCADE, `year`) PK, `amount` BIGINT, `book_value_start`/`book_value_end` BIGINT. `GET /v1/assets/:id/schedule` rechnet AfA-Plan live (linear anteilig, degressiv 25 %, GWG sofort) — gleiche Formeln wie Original.

### Tabelle `tax_keys` (BU-Schlüssel)

`key` TEXT PK (WISO BU-Schlüssel), `tax_rate` NUMERIC(5,2), `description`. Seed aus Original.

### Tabelle `api_tokens`

`id` PK (UUID), `owner_email` NOT NULL, `name` NOT NULL, `token_hash` UNIQUE (SHA-256 hex), `prefix` (erste 12 Zeichen), `created_at`, `last_used_at` NULL.

Migrationen via drizzle-kit, committed unter `apps/api/drizzle/`.

**v1-Nicht-Ziele:** SQL-Konsole, lokale 7-Zip-Backups, Mehrbenutzer-Datenverzeichnisse (Single-Workspace), E-Mail-Templates pro Kunde (eine serverseitige Unosend-Konfiguration reicht).

## 3. Auth

Reihenfolge überall: 1. **Better-Auth-Session (Cookie)**, 2. **API-Token** `Authorization: Bearer va_…` (SHA-256 → Lookup, `last_used_at`-Update throttled 60 s).
Better-Auth-Handler als Express-Middleware unter `/api/auth/*` (VOR dem Nest-Router, dort kein Guard). Login: Email + Password; Google optional via Env (beide gesetzt = aktiv). Kein E-Mail-Verify (persönliches Tool).
Guard: globaler `APP_GUARD` + `@Public()` für `/health`. Fehler: `401 { error: 'unauthorized' }`.
`BETTER_AUTH_SECRET` fehlt/Platzhalter → Boot-Fail.

## 4. API (NestJS, Prefix `/v1`, Port lokal `3120`)

Alle Responses JSON. Fehler flach `{ error: string }`. Codes: `unauthorized` 401, `not_found` 404, `bad_request` 400, `conflict` 409, `unprocessable` 422 (`{ error, unknown_fields, valid_fields }`), `payload_too_large` 413, `rate_limited` 429, `internal_error` 500. Versand: Provider-Ablehnung `email_send_failed` 500 und unklarer Versandstatus `email_delivery_state_unknown` 503 passieren unverändert (kein `internal_error`-Schleier), damit der Send-Dialog sie gezielt auflöst.
Body-Limit 3 MB. ValidationPipe (whitelist + forbidNonWhitelisted). POST→201, PUT/PATCH→200, DELETE→200 `{ ok: true }`.
List-Query: `?page&limit(≤100)&sort&order&search&filters` (`filters` = JSON `[{field,op,value}]`, ops `contains|is|is_not|is_empty|is_not_empty|gt|lt`, Feldnamen gegen Informations-Schema-Allowlist validiert).

### Öffentlich

| Method | Pfad | Verhalten |
| --- | --- | --- |
| GET | `/health` | `{ ok: true, db: true }`, DB-Check inkl. |
| GET | `/api/auth/*` | Better Auth (kein Guard) |

### Authentifiziert

| Method | Pfad | Verhalten |
| --- | --- | --- |
| GET | `/v1/stats` | `{ bookings, openBookings, invoicesOpen, revenueYtd_eur, ... }` Dashboard-Kennzahlen |
| GET/POST | `/v1/bookings` | Liste (merged, Doppik-Filter default an; `?type=&from=&to=&coa=&contact=&currency=&min=&max=&include_counter=`) / `{type!, booking_date!, amount_eur!, ...}` → 201 |
| GET/PUT/DELETE | `/v1/bookings/:id` | inkl. `entries` (Splits), `documents`; PUT partiell; DELETE löscht einen zulässigen nie festgeschriebenen Kopf-Entwurf ohne Kinder physisch, erhält Originalbelege und Nachweishistorie. Sonst 409 mit `delete_block_reason`; kein zweiter Löschmodus |
| POST | `/v1/bookings/:id/entries` | Split-Kind anlegen (erbt Bank-Datum/Betrag-Kontext) |
| GET | `/v1/bookings/suggest` | `?bank_id=` Kontierungsvorschlag aus Historie (nichts gespeichert); `source`/`missing` additiv, kein Fallback auf fremde Vorgänge |
| GET | `/v1/bookings/bank-transactions` | Tabellenfähige Liste erfasster Bankquellen (alle Importläufe): `?search=&from=&to=&bank_account=&allocation=&journal=&documents=&sort=&direction=&page=&limit=` → `{items,total,page,page_size}` |
| GET | `/v1/bookings/bank-transactions/:id` | Bankkopf mit Belegen, Kindern und bankwirksamem Rest; `bank_coa_id` aus derselben Auflösung wie `booking_bank_lifecycle` |
| POST | `/v1/bookings/kontierung-preview` | Schreibfreie Prüfung des Formularstands einschließlich Betrag, Konten, Steuerfeldern, Buchungs-/Steuerdatum, Buchungstext und Originalbeleg → `{fingerprint,draft,can_save,blocking_issues,warning_issues,effect,accounts,positions,tax}`. Splitpositionen bleiben mit `split_writer_unsupported` gesperrt. |
| POST | `/v1/bookings/kontierung` | Unveränderter Preview-Payload plus `expected_fingerprint` und UUID `idempotency_key` → `{id,bank_id,saved:true,replayed}`. Mandanten-/Quellsperre, erneute Prüfung, Entwurf, Originalnachweis und Befehlsaudit bilden eine Transaktion. Veralteter Stand `409 kontierung_changed`, Fachblocker `409 kontierung_blocked`, abweichender Replay `409 idempotency_conflict`. |
| GET | `/v1/bookings/kontierung/:key` | Gespeicherten Kontierungsauftrag zurücklesen → `{id,bank_id,saved:true,replayed:true}` oder JSON `null`. `null` beweist keinen fehlgeschlagenen Schreibversuch. Ein ungeklärter Auftrag darf nur mit identischem Payload, Fingerprint und Schlüssel fortgesetzt werden. |
| GET | `/v1/bookings/bank-transactions/:id/candidates` | Schreibfreie Kandidatenliste: nur vollständig passende, ungebundene Entwürfe (Betrag, Währung, Bankseite, Konten, Verwendung) |
| POST | `/v1/bookings/bank-transactions/:id/entries` | `{entry_id}` bindet genau einen passenden Entwurf atomar an diese Bankquelle; erneute Prüfung in der Transaktion, idempotente Wiederholung, `409 entry_not_eligible` bei Abweichung |
| POST/DELETE | `/v1/bookings/:id/documents` | Beleg verknüpfen `{document_id}` / Verknüpfung lösen |
| GET | `/v1/invoices/payment-commands/:key` | Gespeicherten Zahlungsauftrag mit `invoice_id`, `payment_id`, `booking_id`, Betrag, Datum und `journal_ids` zurücklesen; `booked` bestätigt den passenden Zahlungsdatensatz samt festgeschriebenen Zahlungszeilen. `null` = kein bestätigter Abschluss, löst nie eine zweite Zahlung aus |
| GET/POST | `/v1/documents` | Dokumentliste mit `kind`, direkten `links`, `can_delete` und `delete_block_reason` / Upload mit Belegdatum (multipart, → 201). Ohne explizite Nummer wird ein passender receipt-Kreis transaktional verwendet; fehlt er, lautet die Nummer `BELEG-YYYY-MM-DD-<vollständige Dokument-ID>`. Keine automatische Stammdatenanlage. |
| GET/PUT/DELETE | `/v1/documents/:id` | Detail inkl. Löschfreigabe / Meta-Update / unbenutzten gewöhnlichen Beleg samt Originaldatei löschen. Erfolg `{ok:true,id,deleted:true}`, danach dieselbe ID 404; geschützte Verwendungen und Bankimport-Nachweise gesperrt, 409 mit `delete_block_reason` |
| GET | `/v1/documents/:id/file` | Authentifizierter Download des nach Länge und SHA-256 geprüften Originals |
| GET/POST | `/v1/bank-accounts` | Liste / anlegen → 201 |
| PUT/DELETE | `/v1/bank-accounts/:id` | Kasse nicht löschbar (409) |
| GET/POST | `/v1/skr` | `?framework=` / `{framework!, number!, name!}` → 201 (409 Dup) |
| PUT/DELETE | `/v1/skr/:id` | Standard-Flag Logik; 409 bei Verwendung |
| GET/POST | `/v1/contacts` | `?type=&search=` (+Adressen/Details/Links eingebettet) / `{entity_type!, display_name!, ...}` → 201 |
| GET/PUT/DELETE | `/v1/contacts/:id` | volles 3NF-Objekt; Adressen als Nested-Write |
| GET/POST | `/v1/categories` | Baum (`children` nested) / `{name!, parent_id?, kind?}` → 201 |
| GET/POST | `/v1/articles` | `?active=` / `{name!, net_price_eur!, ...}` → 201 |
| PUT/DELETE | `/v1/articles/:id` | |
| GET/POST | `/v1/number-ranges` | Liste / `{kind!, prefix?, letter?}` → 201 |
| GET | `/v1/number-ranges/next` | `?kind=` Peek (verbraucht NICHT) |
| GET/POST | `/v1/invoices` | `?status=&type=&overdue=` (+Summen, Buyer-Name) / `{contact_id!, items[]!, ...}` → 201 (Nummer aus Kreis) |
| GET/PUT/DELETE | `/v1/invoices/:id` | inkl. `items`, `payments`, `reminders`; Status-Flow enforced; DELETE löscht einen zulässigen nie ausgestellten Rechnungs- oder Angebotentwurf physisch. Sonst 409 mit `delete_block_reason`; kein Archivierungsmodus |
| POST | `/v1/invoices/:id/finalize` | Entwurf → final (friert ein). `format` ist `xrechnung`, `zugferd` oder `pdf`, Standard XRechnung; PDF verlangt Geschäftsfall/Zustimmung. ZUGFeRD nur im dokumentierten Inlandsumfang, keine Umwandlung ausgestellter Originale. |
| POST | `/v1/invoices/:id/payments` | `{amount_eur!, booking_id?, bank_account_id?, paid_at?, idempotency_key?}` Teilzahlung; Vollzahlung → `paid` + erzeugt Zahlung+Umbuchung-Entries. Mit Schlüssel erfolgen Lookup, Inhaltsvergleich und Zahlung unter derselben Mandanten-Journalsperre; parallele Wiederholungen liefern dieselbe gespeicherte Zahlungs-ID, anderer Inhalt `409 idempotency_conflict`. |
| GET | `/v1/invoices/payment-matches` | Schreibfrei. `?bank_id=` (CLI `bank-id`) prüft genau diesen Bankkopf, ohne Parameter alle unzugeordneten eingehenden Bankköpfe mit Treffer. Je Bankkopf `decision` `auto`/`proposal`/`none`, `reasons`, `candidates` (`match` `number`/`amount`/`amount_and_name`) und bei `auto` die exakten Zahlungswerte. `auto` nur bei genau einer offenen Rechnung, deren Nummer als eigenes Token im Verwendungszweck steht, Betrag = offener Rest, EUR, Bankkopf `draft` ohne Zuordnung, keine Monatsleistung, keine offene Steuerergänzung, Zahldatum nicht vor Rechnungs-/Leistungsende. Alles andere ist Vorschlag. |
| POST | `/v1/invoices/payment-matches/apply` | `{bank_id!}`. Bucht genau einen `auto`-Treffer über `POST /v1/invoices/:id/payments` (`booking_id` = Bankkopf, `idempotency_key` = Bankkopf-ID). Vorschlag → `409 payment_match_not_unique` mit Gründen. Bereits zugeordneter Bankkopf → `status: already_allocated` ohne Schreibvorgang. Der Bankimport-Commit (`POST /v1/banking/imports/:id/commit`) wendet dieselbe Regel auf die neu importierten Bankköpfe an und meldet sie in `payment_matches`; Fehler einzelner Zuordnungen brechen den Import nicht ab. |
| GET | `/v1/invoices/:id/pdf` | A4-PDF (Logo aus Seller-Snapshot, Umlaute, 3-spaltiger Footer) |
| GET | `/v1/invoices/:id/xrechnung` | EN-16931-XML |
| GET | `/v1/invoices/:id/zugferd` | ZUGFeRD-Hybrid-PDF: schreibfreie Entwurfsvorschau oder unverändertes, hashgeprüftes ZUGFeRD-Original. Andere ausgestellte Formate werden abgewiesen. |
| GET | `/v1/invoices/:id/zugferd-xml` | Dasselbe CII-XML wie im Hybrid-PDF; beim Entwurf als Entwurf gekennzeichnet, beim Original archiviert und hashgeprüft. |
| POST | `/v1/invoices/:id/send` | `{to?, cc?:string[], bcc?:string[], idempotency_key?:UUID}` Versand über Unosend mit archiviertem PDF und gegebenenfalls XML. Ein Rechnungsentwurf (ohne `pending_tax`, keine Monatsleistung) wird vor der Reservierung ausgestellt: finalize + Versandreservierung atomar in einer Transaktion; scheitert der Provider, bleibt die Rechnung ausgestellt (`final`) und ist erneut sendbar. `cc` ist sichtbar, `bcc` verdeckt; zusammen höchstens 10 Kopien. Freie Empfänger brauchen Owner-Rolle und `EMAIL_ALLOW_FREE_RECIPIENTS`. Ungültige oder doppelte Adressen werden vor Reservierung und Versand abgewiesen. Ein reservierter Versuch zählt einmal gegen die Tagesquote, unabhängig von der Kopienzahl und auch bei Providerfehlern. Derselbe Schlüssel mit demselben effektiven Empfängerpayload liefert den gespeicherten Ausgang ohne zweiten Versand; anderer Inhalt oder andere Rechnung meldet `409 idempotency_conflict`. Unaufgelöste Versuche sperren auch neue Schlüssel. Ohne Kopien und Schlüssel bleibt der bisherige Erfolgs-Response `{ok:true}` erhalten. |
| POST | `/v1/invoices/:id/convert` | Quote → Invoice (setzt `source_quote_id`) |
| GET | `/v1/open-items` | Offene Posten mit Restbetrag; jeder Eintrag enthält `reminder_blocked_reason: 'pending_tax_completion_required' \| null`, unabhängig von Fälligkeitsdatum und Vorschauzeitraum |
| GET/POST | `/v1/reminders` | `?due_within_days=7` Fälligkeitsvorschau / `{invoice_id!, level!, ...}` → 201 |
| GET/PUT/DELETE | `/v1/reminders/:id` | Detail mit `send_attempts`, `delivery_attempt` und `delivery_status` / Mahndaten ändern oder löschen. Eine vorhandene Versandhistorie sperrt Änderung und Löschung. `sent_at` ist das historische Mahndatum, kein Zustellnachweis. |
| POST | `/v1/reminders/:id/send` | `{idempotency_key!:UUID, to?, cc?:string[], bcc?:string[]}`. Ausdrücklicher Mahnversand, nicht Mahnanlage. Ohne `to` gilt der eingefrorene Rechnungskontakt; Empfängerpolicy und gemeinsame Tagesquote wie beim Rechnungsversand. Identischer Auftrag liest den bestehenden Ausgang zurück, anderer Inhalt meldet `409 idempotency_conflict`. Angenommene oder ungeklärte Versuche sperren neue Schlüssel. Aktivität, Überfälligkeit, positiver Restbetrag und Pending-Tax-Sperre werden vor Provider-IO erneut geprüft; veränderter Inhalt meldet `409 reminder_send_changed`. Keine Mahngebühren oder Finanzbuchungen. |
| GET/POST | `/v1/assets` | `?method=` / `{name!, category_id!, acquired_at!, cost_eur!, method!}` → 201 (INV-Nr. auto) |
| GET/PUT/DELETE | `/v1/assets/:id` | inkl. `schedule` (AfA-Plan live) |
| GET | `/v1/asset-categories` | BMF-Seed-Liste |
| GET | `/v1/dashboard` | Monatsverlauf und Jahressummen (`?year=&account_id=&basis=journal\|bank&include_drafts=true\|false`). Default bleibt festgeschriebene EUR-GuV (`report_scope='journal-pnl-eur'`). `basis=journal&include_drafts=true` ergänzt aktive Buchungsentwürfe mit schreibfrei geplanten Steuerkomponenten (`journal-pnl-preview-eur`, `includes_drafts`, `draft_count`, `draft_issues`); nicht berechenbare Entwürfe werden mit ID/Grund ausgewiesen und ausgeschlossen. `basis=bank` summiert ausschließlich aktive EUR-Bankquellen nach Bankbuchungsdatum, ohne Journal-Kinder (`bank-cashflow-eur`, `transaction_count`), einschließlich Einlagen und Umbuchungen; kein Gewinn oder Kontostand. Im Bankmodus `income` positiv, `expense` negativ; im Journalmodus saldieren Stornos und Erstattungen die jeweilige Kontenwirkung. Beträge SCALE=4; immer zwölf Monate und separate Fremdwährungswarnung. Offizielle GuV/SuSa bleiben unverändert. |
| GET | `/v1/euer` | EÜR-Blöcke (`?year=`): Betriebseinnahmen, Betriebsausgaben, Sonstige + virtuelle 3806/1401/1406 |
| GET | `/v1/export/z3` | GoBD-Z3-JSON-Bundle (Datenbeschreibung, Stammdaten + Historie, Journal, Beziehungen, Originalbelege, Manifest mit SHA-256) |
| POST/GET/DELETE | `/v1/tokens` | `{name!}→201 { id, token, prefix }` (einmalig) / Liste camelCase ohne Hash / `:id` → `{ ok: true }` |

Das Bank-Lesemodell trennt tatsächliche Ledgerwirkung `ledger_allocated` von noch nicht materialisierter Entwurfssteuer `reserved_tax`. `allocated` und `remainder` berücksichtigen beide. Nach Festschreibung ersetzen tatsächliche technische Steuerzeilen die Reservierung, ohne doppelte Steuerwirkung. Der Gesamtstatus `journal_status` berücksichtigt zusätzlich den Originalnachweis der Bankquelle und ersetzt deshalb nicht das exakte Rücklesen der Zahlungs-/Journal-IDs. Der Kontierungs-Readback verwendet Journal-Details, weil der ältere Booking-Reader ein fehlendes Steuerdatum durch das Buchungsdatum ersetzt.

Beim Belegupload bleiben explizite Nummerndubletten `409 document_number_conflict`. Mehrdeutige oder ungültige receipt-Kreise liefern `ambiguous_number_range` beziehungsweise `invalid_number_range` mit Mandant, Jahr und Korrekturhinweis. Ohne Belegdatum lehnt die API mit 400 ab; die bestehende CLI setzt bei fehlendem `--date` weiterhin das heutige lokale Datum. Ein ungeklärter COMMIT wird als `document_upload_outcome_unknown` mit `document_id` zurückgegeben. Dieselbe ID zurücklesen, nicht automatisch erneut hochladen. `document_upload_cleanup_failed` bezeichnet einen fehlgeschlagenen Rückbau des neuen Originals und verlangt eine Speicherprüfung. Datenbank und Originalspeicher bilden keine gemeinsame Transaktion; eine ausfallsichere allgemeine Waisenbereinigung ist damit nicht zugesagt.

CC/BCC gelten für Normalversand, Pending-Tax-Originale und Steuerergänzungen. Rechnung und Originalbytes bleiben unverändert; der normale Statuswechsel bei Versand bleibt derselbe wie ohne Kopien. Normalversand und Pending-Tax-Originale benutzen denselben Versandablauf, dieselbe Absenderaufbereitung und dieselben Audit-Ereignisse. Beide geben beim Zurücklesen `send_attempts`, `delivery_status` und den letzten `delivery_attempt` aus; Ergänzungen behalten ihr eigenes Beleg-Lesemodell mit `send_attempts`. Nach Provider-Annahme wird `final` zu `sent`, ohne Zahlungsstände zu überschreiben; `tax_completion_status` bleibt unabhängig. Historische Pending-Tax-Versuche bleiben einschließlich ihrer Schlüssel lesbar. Historisch angenommene Originale mit gespeichertem `final` werden in GET, LIST/Statusfilter, offenen Posten und Fälligkeitsvorschau als `sent` angezeigt, nicht rückwirkend geschrieben. Provider-Annahme ist kein Zustellnachweis. Pending-Tax und Ergänzungen verlangen weiterhin einen Schlüssel und sperren neue Versuche auch nach Provider-Annahme; beim Normalversand bleibt ein bewusst beauftragter Neuversand nach geklärtem Ausgang möglich.

Der begrenzte ZUGFeRD-Vertrag einschließlich Originalschutz, Stornoformat und Formatgrenzen steht in [INVOICE-ZUGFERD.md](INVOICE-ZUGFERD.md). ZUGFeRD ergänzt den bestehenden Finalisierungs-, Versand- und Korrekturweg, nicht die unterstützten Steuerfälle.

### Löschen und getrennte Bankrücknahme

Der gemeinsame Fachvertrag ist [im Glossar](GLOSSARY.md#löschung-und-aufbewahrung) definiert. DELETE löscht physisch. Es gibt keinen gesonderten Purge-Befehl, kein `?purge=true` und keinen allgemeinen Archivierungs-Endpunkt.

- `can_delete:boolean` und `delete_block_reason:string|null` stammen aus derselben Zulässigkeitsprüfung wie DELETE. Der Writer prüft erneut unter der Mandanten-Journalsperre; Ablehnung ist `409 workflow_delete_blocked` mit dem konkreten Grund.
- Erfolg ist `{ok:true,id,deleted:true}` nach dem Commit. Web und CLI bestätigen ihn durch `404 not_found` auf exakt dieselbe ID. Bei Antwortverlust wird nur gelesen, kein zweiter DELETE gesendet.
- Zulässige Buchungsköpfe müssen nie festgeschrieben sein und dürfen keine Kinder oder geschützten Verwendungen haben. Originalnachweise allein sperren einen Entwurf nicht. Gelöschte Nachweiszeilen bleiben vollständig in der Audit-Historie; Originalbelege werden nicht mitgelöscht.
- Nie ausgestellte Rechnungs-/Angebotsentwürfe bleiben unter den bestehenden Zahlungs-, Versand-, Korrektur-, Anhangs- und Folgeverwendungssperren löschbar. Vorbereitete Abschluss-/Abgabeakten und stabile Vorlagenidentitäten bleiben geschützt. Bei anderen Arbeits-/Stammdaten sperren auch abhängige Datensätze die Löschung; keine impliziten FK-Kaskaden.
- Ein gewöhnlicher ungenutzter Beleg ist einschließlich Originaldatei löschbar. Ausschließlich genau nachgewiesene Verknüpfungen/Nachweise zu bereits gelöschten, nie festgeschriebenen Entwürfen begründen keine dauerhafte Sperre. Unbekannte Auditverweise, erhaltene Snapshots, Bankquellen, ausgestellte Originale und andere geschützte Verwendungen bleiben gesperrt.
- Neue Löschungen schreiben `<kind>.delete` samt vollständigem Before-Image und Akteur. Frühere `.purge`-Audits und bereits angewandte Migrationen werden nicht umgeschrieben. Nummernkreise werden nie zurückgespult.
- Migration `0059_delete_contract.sql` benennt die SQL-Löschfunktionen unter Erhalt ihrer OIDs und ACLs um. Historische `workflow_removals` bleiben unverändert lesbar/exportierbar und vor Löschung geschützt. Neue allgemeine Archivmarkierungen sind gesperrt; die bestehende authentifizierte Backup-Wiederherstellung bleibt erhalten.
- `archived`, `archived_at` und `?archived=true` bleiben ausschließlich für historische Rücklesung und zurückgezogene Bankidentitäten kompatibel. Ein neuer DELETE erzeugt keine Archivmarkierung. Ungeklärte alte Browseraufträge werden nur nach ihrem alten Vertrag zurückgelesen, niemals in neue Löschaufträge umgewandelt.
- Die Bankrücknahme heißt ausdrücklich `POST /v1/banking/imports/:id/withdraw`, Erfolg mit `withdrawn:true`, nicht `deleted:true`. Sie erhält Herkunft, Importidentitäten und Originale, löst zulässige Entwurfszuordnungen und sperrt festgeschriebene Verwendungen. `POST /v1/banking/bookings/:id/restore` nimmt dieselbe Identität wieder auf; Reimport erzeugt kein Duplikat.
- Der Dokument-Writer entfernt die Originaldatei nach dem Datenbank-Commit. Ein Storagefehler kann eine verwaiste Datei hinterlassen; Datenbank- und Storage-Löschung sind keine gemeinsame Transaktion.
- Ein erneut ausdrücklich gesendeter Erstellungsauftrag kann nach physischer Löschung gemäß bisherigem Hard-Delete-Vertrag einen neuen Ergebnisträger erzeugen. Das ist keine automatische Wiederholung durch die Löschclients; geänderter Inhalt unter einem erhaltenen Schlüssel bleibt ein Idempotenzkonflikt.


## 5. Web (Next.js 16, App Router, Port lokal `3020`)

Die folgenden Fachseiten beschreiben den erhaltenen Referenzbestand in `apps/legacy`. Das neue `apps/web`, Paket `@openfibu/web`, enthält derzeit nur Anmeldung und geschützte Startseite. Die Umbenennung überträgt keine Legacy-Fachseiten und ist kein Deployment.

- Routes: `/` (Dashboard + EÜR), `/bookings` (Bank+Entry merged, Filter, Suggest-Button 🪄, Split-Editor), `/documents` (Belege), `/invoices` + `/invoices/:id` (Positionen, PDF/XRechnung/Send-Buttons, Zahlungen, Status-Flow), `/quotes` + `/quotes/:id`, `/reminders` (Ampel-Farbcodierung, Fälligkeitsvorschau), `/assets` + `/assets/:id` (AfA-Live-Vorschau, Schedule), `/contacts`, `/masterdata` (SKR, Bankkonten, Artikel, Nummernkreise, Kategorien), `/export` (GoBD-Z3), `/settings/tokens` (API-Keys), `/sign-in`, `/sign-up`.
- Shell: Sidebar (vibe-crm/vibevision-Pattern) + sticky Header + mobile Bottom-Nav. Sidebar-Badges: offene Bankbuchungen, überfällige Rechnungen.
- Tabellen: Sekundärspalten `hidden sm/md/lg:table-cell` + Card-Grid-Fallback + `overflow-x-auto`. Beträge immer mit 2 Dezimalen + EUR.
- AfA-Rechner + EÜR als Client-Komponenten mit Live-Recalc (Debounce), Server als Source of Truth.
- Theme: Tailwind v4, Dark-Mode via Klasse + `@custom-variant dark`, VibeLabs-Brand (wie vibe-crm: `--coral #FF7A5C, --teal #2CCABB, --amber #EFBB63, --danger #F1646B, --bg #0B0C0E, --surface-2 #1C1D21, --border #232529, --text #F2F2F2`), Fonts Inter + Space Grotesk + JetBrains Mono, Buttons `min-h-11`.
- API-Client: `apiFetch` (Bearer + Cookie-Passthrough serverseitig), `NEXT_PUBLIC_API_URL` (Build-Arg), `NEXT_PUBLIC_WEB_URL`.
- `export const dynamic = "force-dynamic"` auf allen Seiten mit Session-Zugriff.

## 6. CLI (`apps/cli`, plain ESM, `bin/openfibu.js`)

- Instance-Precedence: `--instance > ACCOUNTING_INSTANCE > ./.accounting/accounting.json > ~/.config/openfibu/config.json`. Alternativ ist `--context <name>` eine explizite Auswahl vor der Umgebung; gemeinsam mit `--instance` wird sie abgelehnt.
- Benannte Kontexte: `context add <name> --url <url> --scope local|global`, `context use|remove <name> --scope local|global`, `context list [--scope local|global]`, `context show [name] [--scope local|global]`. `contexts.json` im jeweiligen Konfigurationsordner enthält ausschließlich `{name:{instance:url}}`, keine Tokens. Namenssuche bevorzugt lokal; persistente `context`-Referenzen werden ausschließlich im eigenen Scope aufgelöst. `context use` ersetzt `instance` im selben Scope. Fehlende Referenzen und gleichzeitige `instance`/`context`-Felder sind Fehler, kein stiller Fallback. Entfernen löscht keine Tokens.
- Discovery: `commands --json` liefert den strukturierten Katalog, `<befehl> --help` präzise Unterbefehlshilfe, `version`/`--version` die Paketversion, `completion bash|zsh` Shell-Scripts. `docs llms [--full]` gibt generierte Agent-Dokumentation auf stdout aus; `node apps/cli/scripts/docs.mjs` aktualisiert die eingecheckten Referenzen. Bestehende Pluralbefehle bleiben erhalten; ergänzend `noun list`, `get` für `show`, `delete` für `rm`.
- `doctor --json` ist read-only: Auswahlherkunft, GET `/health`, bei gespeichertem Token GET `/v1/stats`. Ein erzeugter Diagnosebericht hat Exit 0 auch bei negativen Befunden; Konfigurations-/Aufruffehler haben Exit 1. Keine erfundene Identität oder Scope-Auskunft. `config get --json` und `context show --json` zeigen die Herkunft der aufgelösten Auswahl.
- Sichere Token-Eingabe: `auth login` akzeptiert genau eine Quelle aus `--token`, `--token-stdin`, `--token-file`. Datei privat, eigener Benutzer, regulär, kein Symlink. Pipe/Datei dürfen genau einen abschließenden LF/CRLF enthalten; der Token selbst wird nicht normalisiert. Login prüft weiterhin Health und Token vor Speicherung.
- `--debug` schreibt ausschließlich sichere Transportmetadaten auf stderr, keine Pfade, Querys, Header oder Payloads. Mit Debug sind zusätzliche JSON-Diagnosezeilen vor dem normalen Fehlerobjekt möglich. `--timeout-ms` akzeptiert ganze Millisekunden von 1 bis 2147483647 und gilt bis zum vollständigen Antwortbody, auch bei Upload/Download/Health. Keine automatischen Wiederholungen und kein globales `--format`.
- Keys: `./.accounting/instances.json | ~/.config/openfibu/instances.json`, `Record<host, { apiKey, email?, savedAt? }>`, mkdir 0o700 / file 0o600, Anzeige nur redacted.
- Auth: `auth login --instance <url> --token <va_…>` (Key aus Web `/settings/tokens`; verify via `GET /health` + `GET /v1/stats`) — KEIN Password-Flow. `auth whoami`, `auth logout`, `health` (ohne Key).
- Befehle: `bookings [--type] [--from] [--to] [--coa] [--contact] [--currency] [--limit]`, `booking show|add|update|rm`, `booking link-doc|--unlink`, `booking suggest --bank-id`, `documents`, `document add|update|rm` (Upload via Datei-Pfad), `accounts`, `account add|update|rm`, `skr [--framework]`, `skr add|update|rm`, `contacts [--type] [--search]`, `contact show|add|update|rm`, `categories`, `category add|rm`, `articles`, `article add|update|rm`, `invoices [--status]`, `invoice show|add|update|finalize|rm|send`, `invoice payment add`, `invoice pdf|xml <id> --out <file>`, `quotes`, `quote add|convert|rm`, `reminders`, `reminder add`, `assets`, `asset add|update|rm|schedule`, `dashboard`, `euer [--year]`, `open-items`, `export z3 --out <file>`, `tokens create|ls|revoke`.
- `--json` → rohes Objekt, sonst humane Tabelle/Einzeiler. Beträge als EUR-Strings ein-/ausgeben (`--amount 19.99`). Fehler: `✗`-Prefix, exit 1.
