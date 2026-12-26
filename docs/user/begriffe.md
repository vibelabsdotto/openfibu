# Begriffe

Hier stehen die Wörter, die dir in OpenFibu und in Briefen vom Finanzamt begegnen, kurz und in Alltagssprache. Die genauen Festlegungen für Entwickler und Agenten stehen im [Fachglossar](https://github.com/vibelabsdotto/openfibu/blob/main/docs/GLOSSARY.md).

## Belege, Umsätze und Buchungen

**Beleg.** Der Nachweis für einen Vorgang, zum Beispiel eine Rechnung, ein Kassenbon oder ein Vertrag. Er kann ein PDF, ein Foto oder eine E-Rechnung sein. Siehe [Belege](./belege.md).

**Umsatz.** Eine Bewegung auf deinem Bankkonto, also ein Eingang oder ein Abgang. Der Umsatz zeigt, dass Geld geflossen ist, aber nicht wofür. Siehe [Umsätze](./umsaetze.md).

**Buchung.** Der Eintrag in deiner Buchhaltung, der einen Vorgang mit Betrag, Konten und Steuer festhält. Ein Umsatz und ein Beleg sind noch keine Buchung. Siehe [Buchungen](./buchungen.md).

**Buchungskonto.** Eine Schublade für gleichartige Vorgänge, etwa „Miete“ oder „Software“. Mit deinem Bankkonto hat das nichts zu tun. Jede Buchung nennt zwei solche Konten.

**Kontenrahmen.** Die Liste aller Buchungskonten mit ihren Nummern. OpenFibu benutzt den SKR04, einen in Deutschland verbreiteten Standard.

**Kontierung.** Die Entscheidung, auf welche Konten und mit welcher Steuer ein Vorgang gebucht wird.

**Zuordnung.** Die Verbindung zwischen Umsatz, Beleg, Rechnung und Buchung. Einen Beleg zu verknüpfen heißt noch nicht, dass etwas gebucht ist.

**Offener Posten.** Eine Rechnung, die noch nicht oder nicht ganz bezahlt ist. Das kann Geld sein, das du bekommst, oder Geld, das du schuldest.

**Eigenbeleg.** Ein Nachweis, den du selbst schreibst, wenn es keinen fremden gibt, zum Beispiel nach einem verlorenen Kassenbon.

## Entwurf und endgültig

**Entwurf.** Eine Buchung oder Rechnung, die du noch ändern und löschen kannst. Alles, was dein Agent anlegt, beginnt als Entwurf.

**Festschreiben.** Buchungen endgültig machen. In OpenFibu passiert das für einen ganzen Monat, wenn du ihn sperrst. Siehe [Monat festschreiben](./monat-festschreiben.md).

**Ausstellen.** Aus einem Rechnungsentwurf wird die echte Rechnung mit Nummer. Danach lässt sie sich nicht mehr ändern.

**Storno.** Eine Gegenbuchung, die einen festgeschriebenen Vorgang aufhebt. Der alte Eintrag bleibt sichtbar. So sieht jeder, was wann korrigiert wurde.

## Umsatzsteuer

**Umsatzsteuer.** Die 19 % oder 7 %, die du auf deinen Rechnungen berechnest und ans Finanzamt weitergibst.

**Vorsteuer.** Die Umsatzsteuer, die du selbst an andere bezahlst. Mit einer ordentlichen Rechnung bekommst du sie meist vom Finanzamt zurück.

**Zahllast.** Umsatzsteuer minus Vorsteuer. Diesen Betrag überweist du. Ist er negativ, bekommst du Geld zurück.

**Voranmeldung.** Die Meldung, mit der du dem Finanzamt jeden Monat oder jedes Vierteljahr deine Umsatzsteuer nennst. Oft steht dafür die Abkürzung UStVA. Siehe [Umsatzsteuer](./umsatzsteuer.md).

**Kennzahl.** Die Nummer eines Felds im Steuerformular, abgekürzt Kz. In Kennzahl 81 stehen zum Beispiel deine Umsätze mit 19 %.

**Soll- und Istbesteuerung.** Bei Soll schuldest du die Umsatzsteuer, sobald die Leistung erbracht ist. Bei Ist erst, wenn dein Kunde bezahlt hat.

**Kleinunternehmer.** Wer wenig Umsatz macht, darf auf Umsatzsteuer verzichten. Dafür gibt es auch keine Vorsteuer zurück. Es ist eine Steuerregel und keine Rechtsform.

**Dauerfristverlängerung.** Ein Antrag, mit dem du für jede Voranmeldung einen Monat mehr Zeit bekommst.

**ELSTER.** Das Portal der Finanzverwaltung. Dort gibst du Voranmeldungen und Steuererklärungen ab.

## Gewinn und Jahresende

**EÜR.** Die Einnahmenüberschussrechnung: Einnahmen minus Ausgaben ergibt den Gewinn. Sie reicht für Freiberufler und viele Einzelunternehmer. Siehe [EÜR](./euer.md).

**Bilanz.** Eine Aufstellung zu einem Stichtag: was dem Unternehmen gehört und woher das Geld dafür kommt. GmbH und UG müssen sie erstellen.

**GuV.** Die Gewinn- und Verlustrechnung. Sie zeigt, wie der Gewinn im Lauf des Jahres entstanden ist, und gehört zur Bilanz.

**Abschreibung.** Teure Anschaffungen wie ein Auto zählen nicht auf einmal als Ausgabe, sondern verteilt über mehrere Jahre. Das Finanzamt nennt das AfA. Siehe [Anlagen](./anlagen.md).

**Einlage und Entnahme.** Geld, das du privat ins Unternehmen steckst oder herausnimmst. Beides verändert den Gewinn nicht.

**E-Bilanz.** Bilanz und GuV als Datei in dem Format, das das Finanzamt verlangt. Siehe [E-Bilanz](./e-bilanz.md).

**Z3-Export.** Eine Datei mit allen Buchhaltungsdaten und Originalen für eine Prüfung durch das Finanzamt. Siehe [Export](./export.md).

## Agent und Technik

**MCP.** Der Standard, über den Agenten fremde Programme bedienen. OpenFibu hat einen [MCP-Server](./mcp.md) eingebaut.

**CLI.** Ein Programm, das du mit getippten Befehlen bedienst. Bei OpenFibu heißt es `openfibu`, und dein Agent arbeitet damit. Siehe [CLI](./cli.md).

**Token.** Der Schlüssel, mit dem sich dein Agent anmeldet. Du legst fest, was er darf und wie lange er gilt. Siehe [Tokens und Rechte](./tokens-und-rechte.md).

**TAN.** Die Freigabe deiner Bank, etwa in der Banking-App. Dein Agent kann sie nicht für dich eingeben.
