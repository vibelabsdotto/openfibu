const redirects = new Map([
  ["/datenschutz", "https://vibelabs.to/de/privacy#openfibu"],
  ["/privacy", "https://vibelabs.to/privacy#openfibu"],
]);

export function contentSecurityPolicy(clientId) {
  return "connect-src 'self'" + (clientId?.trim() ? " https://openpanel.vibelabs.to/api/track" : "");
}

export function websiteRoutes(csp) {
  return (req, res, next) => {
    res.setHeader("Content-Security-Policy", csp);
    const [path, query] = (req.url || "/").split(/\?(.*)/s);
    const destination = redirects.get(path);
    if (destination) {
      const url = new URL(destination);
      if (query) url.search = query;
      res.writeHead(308, { Location: url.href, Refresh: "0;url=" + url.href });
      return res.end();
    }
    if (path === "/opengraph-image") req.url = "/opengraph-image.png";
    next();
  };
}
