# Fremde Bestandteile

Der Quellcode von OpenFibu steht unter der [MIT-Lizenz](LICENSE). Die folgenden Bestandteile behalten ihre eigene Lizenz. Alle übrigen npm-Abhängigkeiten stehen unter MIT, ISC, Apache-2.0, BSD oder einer ähnlich freien Lizenz; die genaue Lizenz steht im jeweiligen Paket.

| Bestandteil | Verwendung | Lizenz |
| --- | --- | --- |
| [lib-fints](https://www.npmjs.com/package/lib-fints) 1.5.0 | Bankabruf in `apps/api`, unverändert; Quelltext und Lizenz in `apps/api/vendor/lib-fints` | LGPL-2.1-or-later |
| [@stackforge-eu/factur-x](https://www.npmjs.com/package/@stackforge-eu/factur-x) | ZUGFeRD-Rechnungen in `apps/api` | EUPL-1.2 |
| sharp-libvips | Bildverarbeitung, optionale Abhängigkeit | LGPL-3.0-or-later |
| lightningcss, axe-core | Build und Prüfung im Web | MPL-2.0 |
| caniuse-lite | Build-Daten | CC-BY-4.0 |
| Schriften in `apps/api/assets/fonts` | PDF-Rechnungen | siehe Lizenzdatei im Ordner |
| [Inter](https://www.npmjs.com/package/@fontsource-variable/inter) | Schrift der Website und des Handbuchs | OFL-1.1 |
| Farbprofil in `apps/api/assets/icc` | PDF/A-Rechnungen | siehe README im Ordner |
| [KoSIT Validator](https://github.com/itplr-kosit/validator) und XRechnung-Konfiguration | wird beim Bau des API-Images geladen, nicht im Repository enthalten | siehe Projektseite |

## uBuchhaltung

`apps/api/src/money.ts` sowie `tax_keys.json`, `asset_categories.json` und Teile von `chart_of_accounts_skr04.json` unter `apps/api/src/seed` gehen auf [uBuchhaltung](https://github.com/NobseVomBerg/uBuchhaltung) zurück, Stand [`e264a88`](https://github.com/NobseVomBerg/uBuchhaltung/tree/e264a880e5034032abf968a1b53f58c23a8882ef). Dieser Stand steht unter der MIT-Lizenz:

```text
MIT License

Copyright (c) 2026 Norbert Schroeder (NobseVomBerg), unsix IT Engineering (unsix.com)

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## T3 Code

Aufbau, Layout und Teile des Codes von `apps/website` und `apps/docs` gehen auf [T3 Code](https://github.com/pingdotgg/t3code) zurück, Stand `4c4b9c6`, Ordner `apps/marketing` und `apps/docs`. T3 Code steht unter der MIT-Lizenz:

```text
MIT License

Copyright (c) 2026 T3 Tools Inc.

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## Kontenrahmen

Kontonummern und Kontenbezeichnungen folgen dem von der DATEV eG veröffentlichten Standardkontenrahmen SKR04 (Art.-Nr. 11175). OpenFibu ist kein Produkt der DATEV eG und nicht mit ihr verbunden.

## Nicht von der MIT-Lizenz umfasst

Name und Logo „OpenFibu“ sowie persönliche Bilder und die Unterschrift (`max-headshot.*`, `max-signature.*`) unter `apps/website/src/assets`. Wer eine eigene Version veröffentlicht, ersetzt diese Bestandteile.

Die Logos unter `apps/website/public/harnesses` gehören ihren Anbietern und zeigen nur, mit welchen Agenten OpenFibu arbeitet.
