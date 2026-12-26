/** Copy buttons and the current heading in the table of contents of a blog post. */
for (const button of document.querySelectorAll<HTMLButtonElement>(".vb-copy")) {
  const status = button.previousElementSibling!;
  let timer = 0;
  button.addEventListener("click", async () => {
    const code = button.closest("figure")!.querySelector("code")!;
    try {
      await navigator.clipboard.writeText(code.textContent);
    } catch {
      getSelection()?.selectAllChildren(code);
      return;
    }
    status.textContent = "Kopiert";
    button.toggleAttribute("data-copied", true);
    clearTimeout(timer);
    timer = window.setTimeout(() => {
      status.textContent = "";
      button.removeAttribute("data-copied");
    }, 2000);
  });
}

const links = [...document.querySelectorAll<HTMLAnchorElement>(".vb-toc a")];
const topOf = (link: HTMLAnchorElement) =>
  document.getElementById(decodeURIComponent(link.hash.slice(1)))?.getBoundingClientRect().top ?? Infinity;

function update() {
  const atEnd = scrollY + innerHeight >= document.documentElement.scrollHeight - 2;
  const active = atEnd ? links.at(-1) : links.findLast((link) => topOf(link) <= 120);
  for (const link of links) {
    if (link === active) link.setAttribute("aria-current", "location");
    else link.removeAttribute("aria-current");
  }
}

addEventListener("scroll", update, { passive: true });
addEventListener("resize", update);
update();
