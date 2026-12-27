# Häufige Fragen

Kurze Antworten auf das, was vor dem Start und in den ersten Wochen oft gefragt wird.

## Wie bekomme ich OpenFibu?

Du betreibst es selbst, auf deinem Rechner oder einem Server. Du brauchst Docker und auf Linux und macOS einen Befehl, unter Windows fünf, siehe [Installieren](./installieren.md). Eine fertig gehostete Version gibt es nicht.

## Was kostet es?

OpenFibu kostet nichts. Der Quelltext steht unter der MIT-Lizenz, du darfst ihn also frei benutzen und ändern. Du bezahlst nur, was du dazu nimmst: einen Server, falls du einen willst, deinen Agenten und den E-Mail-Versand über Amazon.

## Wo liegen meine Daten?

Datenbank und Belege liegen auf dem Rechner, auf dem OpenFibu läuft. Belege kannst du auch [woanders ablegen](./belegspeicher.md), zum Beispiel auf einem NAS oder bei Hetzner. Um [Sicherungen](./sichern.md) kümmerst du dich selbst. [Updates](./aktualisieren.md) installierst du mit einem Klick. Was dein Agent liest, geht an den Anbieter deines Agenten. Willst du das nicht, arbeite ohne Agenten. Alles geht auch im Browser.

## Für wen ist OpenFibu gedacht?

Für Gründer, Selbstständige, kleine Firmen und gemeinnützige Vereine in Deutschland, die ihre Buchhaltung selbst führen. Welche Formen unterstützt sind, steht unter [Rechtsformen](./rechtsformen.md). Für Kanzleien mit vielen Mandanten ist es nicht gebaut.

## Mit welchem Agenten funktioniert das?

Mit jedem, der MCP spricht oder Befehle in einem Terminal ausführen kann, zum Beispiel Claude Code, Codex, ChatGPT oder Claude. ChatGPT und Claude im Browser brauchen dafür eine [eigene Domain](./domain-und-https.md). Wie du deinen Agenten anschließt, steht unter [Agent verbinden](./agent-verbinden.md).

## Kann ich einem Agenten bei Geld und Steuern trauen?

Blind nicht, und das musst du auch nicht. Dein Agent legt Entwürfe an und nennt Beleg und Begründung. Ist er unsicher, bleibt der Punkt offen. Endgültig wird ein Monat erst, wenn du ihn [festschreibst](./monat-festschreiben.md). Geld überweisen kann er nicht, weil OpenFibu das gar nicht kann.

## Kann mein Agent etwas kaputt machen?

Mit „Nur lesen“ kann er nichts verändern. Mit „Lesen und buchen“ kann er Entwürfe ändern und löschen und auch Rechnungen ausstellen und senden. Festgeschriebene Buchungen kann er weder ändern noch löschen. Was jede Stufe erlaubt, steht unter [Tokens und Rechte](./tokens-und-rechte.md).

## Warum nicht einfach ein Buchhaltungsprogramm und ein Chatbot daneben?

Dann überträgst du seine Antworten von Hand. In OpenFibu liest dein Agent dieselben Belege, Umsätze und Buchungen wie du, und sein Ergebnis liegt direkt im System.

## Muss ich mich mit Buchhaltung auskennen?

Für den Alltag nicht. Du solltest wissen, wofür du Geld ausgegeben hast, und die Entwürfe deines Agenten mit dem Beleg vergleichen. Unbekannte Wörter erklärt die Seite [Begriffe](./begriffe.md).

## Ersetzt OpenFibu meine Steuerberatung?

Nein. Es macht die Übergabe leichter, weil Belege, Buchungen und offene Fragen geordnet vorliegen. Du kannst deine Steuerberatung [als Benutzer einladen](./benutzer.md) oder ihr den [Export](./export.md) geben. Eine DATEV-Schnittstelle gibt es nicht.

## Kann ich den Jahresabschluss selbst machen?

Bei den meisten Rechtsformen ja. OpenFibu führt dich und deinen Agenten Punkt für Punkt hindurch und legt die Unterlagen bereit. Prüfen, unterschreiben und einreichen musst du selbst. Mehr dazu unter [Jahresabschluss](./jahresabschluss.md).

## Gibt OpenFibu die Umsatzsteuer-Voranmeldung ab?

Nein. Es berechnet die Werte und zeigt sie so an, wie du sie in ELSTER einträgst, dem Portal der Finanzverwaltung. Hast du eine Steuernummer aus Sachsen, kannst du stattdessen eine Datei für ELSTER herunterladen. Der ganze Ablauf steht unter [Umsatzsteuer](./umsatzsteuer.md).

## Funktioniert meine Bank?

Viele deutsche Banken gehen über [FinTS](./bankzugang-fints.md), Vivid über einen [eigenen Zugang](./bankzugang-vivid.md). Geht beides nicht, lädst du einen [Kontoauszug](./kontoauszug.md) im Format CAMT hoch. Das ist eine Datei, die fast jede Bank im Onlinebanking anbietet.

## Wie wechsle ich von einer anderen Software?

Am einfachsten zum Beginn eines Geschäftsjahres. Einen Import aus anderen Programmen gibt es nicht. So gehst du vor:

1. Schließe den letzten Monat im alten Programm ab und exportiere dort alles. Bewahre den Export auf.
2. [Richte](./einrichten.md) dein Unternehmen in OpenFibu ein und führe deine Rechnungsnummern weiter.
3. Hole die Umsätze ab dem Stichtag von der Bank oder aus Kontoauszügen.
4. Lade die Belege ab dem Stichtag hoch. Dein Agent kann das übernehmen.
5. Machst du eine Bilanz, müssen auch die Anfangsbestände gebucht werden. Kläre sie mit deiner Steuerberatung, bevor du den ersten Monat festschreibst.

## Geht das auch am Handy?

Ja, im Browser. Dafür muss OpenFibu auf einem Server mit [eigener Domain und HTTPS](./domain-und-https.md) laufen. Eine App gibt es nicht.

## Kann ich mehrere Firmen führen?

Ja, mit einem eigenen Konto je Firma. Eine neue Installation enthält genau eine Firma. Für weitere gehst du so vor:

1. Setze in `.env` den Wert `HOSTED_SIGN_UP=true` und starte mit `docker compose up -d --wait` neu.
2. Klicke auf der Anmeldeseite auf „Registrieren“ und lege ein Konto mit einer anderen E-Mail-Adresse an. Jede Registrierung bekommt ihre eigene Firma mit getrennten Daten. Ist der [E-Mail-Versand](./e-mail.md) eingerichtet, bestätigst du die Adresse über einen Link.
3. Entferne den Wert wieder und starte noch einmal neu. Sonst kann sich jeder registrieren, der die Seite erreicht.

Zwischen den Firmen wechselst du, indem du dich ab- und wieder anmeldest. Dein Agent braucht für jede Firma einen eigenen Token.
