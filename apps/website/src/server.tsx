import { getSsrStatus } from "@tanstack/react-router/ssr/server";
import { createServerEntry, createStartHandler, StartServer } from "@tanstack/react-start/server";
import { renderToStaticMarkup } from "react-dom/server";

// All route data is ready here. Emit one complete document without a hydration stream.
export default createServerEntry({
  fetch: createStartHandler(({ router, responseHeaders }) => {
    const html = renderToStaticMarkup(<StartServer router={router} />);
    return new Response("<!DOCTYPE html>" + html, {
      status: getSsrStatus(router),
      headers: responseHeaders,
    });
  }),
});
