# Verkäuferangaben und Rechnungsdarstellung

Beauftragter Zusatz zur Rechnungserstellung. Firmenkontakt, Verkäufer-Snapshot und PDF müssen Geschäftsführer, Satzungssitz und vorhandene Registerangaben unverändert übertragen. Die folgenden Grenzen sind keine Zusage vollständiger Rechnungs- oder Steuerkonformität.

## Felder

- `company_details.managing_director` enthält die vollständigen Namen aller tatsächlich bestellten Geschäftsführer. Ein Textfeld darf mehrere Namen enthalten.
- `company_details.registered_office` enthält den bestätigten Satzungssitz. Die Stadt der Postanschrift ist kein automatischer Ersatz.
- Das bestehende `company_details.commercial_register` bleibt ein kombiniertes Textfeld für Registergericht und tatsächlich erteilte Nummer. Kein zweites konkurrierendes Registermodell.
- Der Verkäufer-Snapshot verwendet dieselben Feldnamen. Das PDF liest ausschließlich diesen Snapshot. Leere Angaben erhalten keine erfundenen Ersatzwerte und keine leeren Beschriftungen.
- Die vollständige bestätigte Firma bleibt in `legal_name` und im daraus erzeugten Snapshot-Namen. Die Anwendung ergänzt oder entfernt `i.G.` nicht automatisch und erklärt keinen Registerstatus als amtlich bestätigt.

Ein vorhandenes leeres Registerfeld sagt nichts darüber aus, ob eine Gesellschaft noch in Gründung oder bereits eingetragen ist. Dieser Auftrag baut keinen Registerprüfdienst und keine neue gesellschaftsrechtliche Freigabemaschine. Verantwortliche müssen den tatsächlichen Status und die Vollständigkeit vor Ausstellung prüfen. Bestehende steuerliche Finalisierungssperren bleiben bestehen.

## Rechtliche Einordnung

Für die eingetragene UG gelten dieselben Geschäftsbriefangaben wie für die GmbH. Rechnungen gehören grundsätzlich zum Geschäftsbriefverkehr.[1][6] § 35a Abs. 1 GmbHG verlangt Rechtsform, Sitz, Registergericht, Registernummer und alle Geschäftsführer mit Familiennamen und mindestens einem ausgeschriebenen Vornamen.[1] Bei vorhandenem Aufsichtsrat mit Vorsitzendem verlangt die Vorschrift auch dessen Namen; die drei Felder dieses Tickets decken diesen Sonderfall nicht ab.[1]

Der Satzungssitz ergibt sich aus dem Gesellschaftsvertrag und kann vom tatsächlichen Verwaltungssitz abweichen.[2][6] Deshalb ist `registered_office` ein eigenes Feld ohne Migration aus `city`.

Die Firma muss den Zusatz `UG (haftungsbeschränkt)` oder `Unternehmergesellschaft (haftungsbeschränkt)` enthalten.[3] Für die nach notarieller Beurkundung entstandene Vorgesellschaft nennt die IHK den Zusatz `in Gründung` oder `i.G.`; ihre Darstellung gilt ausdrücklich auch für die UG.[7] Eine noch nicht erteilte Handelsregisternummer wird nicht erfunden. Ein bekanntes Gericht für das Anmeldeverfahren darf nicht als abgeschlossene Eintragung ausgegeben werden.

Vor Eintragung besteht die GmbH als solche nicht; § 11 GmbHG regelt außerdem die persönliche und solidarische Haftung bei Handeln vor Eintragung.[4] Die genaue Anwendung sämtlicher §-35a-Einzelpflichten auf die Vor-UG ist in den ausgewerteten Quellen nicht abschließend geklärt. Geschäftsführer und bestätigten Satzungssitz auch dort auszugeben ist eine vorsichtige Produkteinstellung, keine universelle rechtliche Freigabe. Eine konkrete Freigaberegel für die eigene UG i.G. gehört zur zuständigen IHK beziehungsweise Rechtsberatung.

Name und Anschrift sowie steuerliche Nummern sind gesonderte umsatzsteuerliche Anforderungen. Registerangaben ersetzen sie nicht.[5] Kleinbetrags-, E-Rechnungs- und sonstige Sonderregeln werden durch dieses Ticket nicht erweitert.

## Historie und Darstellung

Neue Entwürfe verwenden die aktuellen ausgewählten eigenen Stammdaten. Änderungen am Firmenkontakt verändern weder vorhandene Rechnungssnapshots noch archivierte PDF-Originalbytes, Hashes, Beträge oder Buchungen. Explizite Verkäufer-Snapshots bleiben darstellbar, ohne sie durch aktuelle Kontaktdaten zu überschreiben.

Die PDF-Vorschau muss klar als Entwurf gekennzeichnet sein, ohne technische UUID als Rechnungsnummer. Separate Ansprechpartner dürfen nicht zusammen mit einem doppelt ausgegebenen Firmennamen verschwinden. Deutsche Zahlenformate verändern ausschließlich die Darstellung, nicht Minor-Units, Rundung oder Kontenwirkung. Mehrzeilige Beschreibungen und lange Verkäuferangaben müssen vollständig über Seiten umbrechen. Ein fehlgeschlagener Renderer darf kein scheinbar erfolgreiches, inhaltlich unvollständiges Rechnungsoriginal liefern.

Rechnungsentwürfe heißen in PDF und PDF-Metadaten `Rechnungsentwurf`, Angebote entsprechend `Angebotsentwurf`. Finale Dokumente behalten ihre tatsächliche Nummer. Sichtbare Daten verwenden `TT.MM.JJJJ`, Mengen behalten nur notwendige Nachkommastellen, Einzelpreise zwei bis vier Stellen und Geldsummen zwei Stellen. Die deutsche Darstellung entsteht aus exakten Dezimalstrings, nicht durch erneute Float-Rundung. Bei seitenübergreifenden Positionen erscheinen wiederholte Tabellenköpfe und Fortsetzungskennzeichnungen; die numerischen Zellen beginnen neben der ersten Beschreibungszeile. Dedupliziert werden ausschließlich gleiche Empfänger-Identitätszeilen, keine Anschriftenzeilen oder abweichenden Ansprechpartner.

## Briefbogen und Logo

Neue PDF-Vorschauen und neu archivierte Originale verwenden einen A4-Briefbogen. Ein kleines Logo steht oben rechts, darunter die Unternehmensanschrift rechtsbündig an der rechten Logokante. Der Empfängerblock links ist als `Rechnungsempfänger` beziehungsweise `Angebotsempfänger` bezeichnet. Vorhandene Datumsangaben stehen rechts unter den Unternehmensdaten. Ein fehlendes Datum wird nicht erfunden. Eine reine Layoutänderung vergibt keine Rechnungsnummer und ändert keine Buchung.

Der Summenblock enthält den Nettobetrag, genau eine Umsatzsteuerzeile je Steuersatz und den Rechnungsbetrag. Nur bei mehreren Steuersätzen nennt jede Steuerzeile zusätzlich ihre Bemessungsgrundlage. Eine zusätzliche, bereits enthaltene Gesamt-Umsatzsteuerzeile entfällt. Angebote und Stornorechnungen behalten eigene Bezeichnungen. Die bestehende Berechnung und Rundung bleiben unverändert.

Unternehmens-, Kontakt-/Register- und Bankangaben stehen in drei Spalten am unteren Seitenrand, auf jeder Seite wiederholt. Der Renderer misst die Fußzeile vor dem Hauptinhalt und reserviert deren Platz auch für Notizen, Summen und Seitenumbrüche. Lange reguläre Angaben vergrößern die Fußzeile. Außergewöhnlich lange Spalten werden vollständig in einem bezeichneten Anhang ausgegeben; die Fußzeile verweist auf dessen Seite. Es werden keine Pflichtangaben abgeschnitten.

Ein Firmenlogo wird über den Firmenkontakt hochgeladen, nicht über eine frei abrufbare URL oder einen lokalen Dateipfad. Unterstützt sind PNG und JPEG. Der bestehende lokale/R2-Speicher bleibt privat und mandantengebunden. Der Verkäufer-Snapshot übernimmt die Logo-Referenz als `logo_path`; der Renderer erhält geprüfte Bildbytes. Ersetzte Logos ändern keine vorhandenen Snapshots oder eingebetteten PDF-Originale. Legacy-Pfadwerte werden nicht als frei lesbare Dateireferenzen interpretiert.

### Upload und Betrieb

`POST /v1/contacts/:id/logo` nimmt ein Multipart-Feld `file` entgegen; `GET` derselben Route liefert die private Vorschau nur authentifiziert. Uploads sind nur für eigene Firmenkontakte erlaubt. API-Tokens benötigen dafür den Scope `write`. Die Limits betragen 2 MiB, höchstens 2048 Pixel je Seite und 4.000.000 Pixel insgesamt. Leere, beschädigte oder nicht unterstützte Bilder werden abgewiesen. Upload und Austausch verbrauchen keine Rechnungs-/Belegnummer; ältere Bilddateien bleiben für bestehende Snapshots erhalten.

Ein vorhandener Entwurf übernimmt das neue Logo mit dem nächsten expliziten Speichern seiner Absenderdaten. Ein bloßes Lesen aktualisiert keine Snapshots. Ein gesetztes, aber fehlendes, manipuliertes oder mandantenfremdes Upload-Logo bricht die PDF-Erzeugung ab; es wird kein scheinbar erfolgreiches Original ohne das gewählte Logo erzeugt.

Die Logo-Dateien liegen im konfigurierten R2-Bucket unter `<tenant>/<uuid>` beziehungsweise lokal unter `UPLOAD_DIR/<uuid>`. Die signierte Referenz bindet die Datei an ihren Mandanten. Ihre Referenzen sind mit `BETTER_AUTH_SECRET` signiert. Bei einem ausdrücklich von Max beauftragten Backup Bucket/Upload-Verzeichnis und diesen Schlüssel im vereinbarten Sicherungsumfang berücksichtigen. Beim Restore müssen die Originalbytes und der passende Schlüssel erhalten bleiben; ein Schlüsselwechsel benötigt eine geplante Referenzmigration. Diese Abhängigkeit ist kein Auftrag, selbstständig ein Backup zu erstellen. Der bisherige dokumentbasierte Datei-Backup-Export enthält diese zusätzlich gespeicherten Logo-Objekte noch nicht. Bestehende PDF-Originale enthalten ihr Logo bereits als Bild und benötigen den Logo-Speicher beim Download nicht. Eine Live-R2-Abnahme sowie eine Erweiterung des dateibasierten Backup-/Restore-Pfads sind getrennte Release-Prüfungen; die hier ausgeführte Upload-End-to-End-Prüfung verwendet isolierten lokalen Speicher und PostgreSQL.

## Quellen und Prüfgrenze

Recherche vom 09.09.2026. Vollständiges Rechercheprotokoll und wörtliche Belege liegen im lokalen Bericht `.hermes/reports/report-invoice-seller-legal-2026-09-09.md`, mit Ledger unter `.hermes/reports/evidence-invoice-seller-legal-2026-09-09/`. Tatsächliche Gesellschaftsunterlagen und Registerdaten wurden nicht geprüft. Keine Produktionsmigration, kein Deployment und keine Änderung bestehender Originale durch diesen Implementierungsauftrag.

## Sources

[1] https://www.gesetze-im-internet.de/gmbhg/__35a.html
    > "Auf allen Geschäftsbriefen gleichviel welcher Form, die an einen bestimmten Empfänger gerichtet werden, müssen die Rechtsform und der Sitz der Gesellschaft, das Registergericht des Sitzes der Gesellschaft und die Nummer, unter der die Gesellschaft in das Handelsregister eingetragen ist, sowie alle Geschäftsführer und, sofern die Gesellschaft einen Aufsichtsrat gebildet und dieser einen Vorsitzenden hat, der Vorsitzende des Aufsichtsrats mit dem Familiennamen und mindestens einem ausgeschriebenen Vornamen angegeben werden."
    > "Der Angaben nach Absatz 1 Satz 1 bedarf es nicht bei Mitteilungen oder Berichten, die im Rahmen einer bestehenden Geschäftsverbindung ergehen und für die üblicherweise Vordrucke verwendet werden, in denen lediglich die im Einzelfall erforderlichen besonderen Angaben eingefügt zu werden brauchen."
[2] https://www.gesetze-im-internet.de/gmbhg/__4a.html
    > "Sitz der Gesellschaft ist der Ort im Inland, den der Gesellschaftsvertrag bestimmt."
[3] https://www.gesetze-im-internet.de/gmbhg/__5a.html
    > "Eine Gesellschaft, die mit einem Stammkapital gegründet wird, das den Betrag des Mindeststammkapitals nach § 5 Abs. 1 unterschreitet, muss in der Firma abweichend von § 4 die Bezeichnung "Unternehmergesellschaft (haftungsbeschränkt)" oder "UG (haftungsbeschränkt)" führen."
[4] https://www.gesetze-im-internet.de/gmbhg/__11.html
    > "Vor der Eintragung in das Handelsregister des Sitzes der Gesellschaft besteht die Gesellschaft mit beschränkter Haftung als solche nicht."
    > "Ist vor der Eintragung im Namen der Gesellschaft gehandelt worden, so haften die Handelnden persönlich und solidarisch."
[5] https://www.gesetze-im-internet.de/ustg_1980/__14.html
    > "den vollständigen Namen und die vollständige Anschrift des leistenden Unternehmers und des Leistungsempfängers,"
    > "die dem leistenden Unternehmer vom Finanzamt erteilte Steuernummer oder die ihm vom Bundeszentralamt für Steuern erteilte Umsatzsteuer-Identifikationsnummer,"
[6] https://www.frankfurt-main.ihk.de/recht/uebersicht-alle-rechtsthemen/handelsrecht/angaben-auf-geschaeftsbriefen-5279818
    > "Der Satzungssitz und der tatsächliche Verwaltungssitz einer GmbH können auseinanderfallen."
    > "Für die UG (haftungsbeschränkt) müssen die gleichen Angaben wie für eine GmbH gemacht werden."
    > "Dies trifft beispielsweise auf Angebots- und Annahmeschreiben, Auftragsbestätigungen, Rechnungen, Quittungen, Mängelrügen etc. zu."
[7] https://www.ihk.de/halle/recht/handels-und-gesellschaftsrecht/rechtsformen/gruendung-gmbh-ug-3467148
    > "Da die UG (haftungsbeschränkt) bis auf wenige Ausnahmen denselben Regelungen wie die GmbH unterliegt, gelten die folgenden Ausführungen für die UG (haftungsbeschränkt) entsprechend."
    > "Eine Vor-GmbH entsteht mit der notariellen Beurkundung des Gesellschaftsvertrages."
    > "Allerdings muss der Firma dann der Zusatz "in Gründung" oder "i.G." beigestellt werden, sonst wäre der Firmengebrauch unzulässig."
    > "Mit dem Druck der Geschäftsbriefe sollte bis zur Handelsregistereintragung abgewartet werden, da vielfach zuvor die Zulässigkeit des Firmennamens noch nicht feststeht und im Übrigen die Handelsregisternummer, die aus den Geschäftsbriefen hervorgehen muss, noch nicht bekannt ist."
