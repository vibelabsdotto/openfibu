# OpenFibu-Handbuch

Baut die Texte aus [`docs/user`](../../docs/user) mit [Blume](https://useblume.dev) zu https://openfibu.io/docs. Die Seitenleiste entsteht aus dem Inhaltsverzeichnis in `docs/user/README.md`; fehlt dort eine Seite, bricht der Build ab.

```sh
npm run dev --workspace apps/docs
npm run build --workspace apps/docs
npm run check --workspace apps/docs
```

`check` sucht kaputte Links. Der Website-Build nimmt `dist` mit und liefert es unter `/docs` aus.
