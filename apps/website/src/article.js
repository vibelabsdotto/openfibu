for (const button of document.querySelectorAll(".vb-copy")) {
  let timer;
  button.onclick = async () => {
    const code = button.closest("figure").querySelector("code");
    try {
      await navigator.clipboard.writeText(code.textContent);
    } catch {
      getSelection()?.selectAllChildren(code);
      return;
    }
    button.previousElementSibling.textContent = "Kopiert";
    button.toggleAttribute("data-copied", true);
    clearTimeout(timer);
    timer = setTimeout(() => {
      button.previousElementSibling.textContent = "";
      button.removeAttribute("data-copied");
    }, 2000);
  };
}
const links = [...document.querySelectorAll(".vb-toc a")];
function update() {
  const end = scrollY + innerHeight >= document.documentElement.scrollHeight - 2;
  const active = end ? links.at(-1) : links.findLast(link =>
    document.getElementById(decodeURIComponent(link.hash.slice(1)))?.getBoundingClientRect().top <= 120);
  for (const link of links) {
    if (link === active) link.setAttribute("aria-current", "location");
    else link.removeAttribute("aria-current");
  }
}
addEventListener("scroll", update, { passive: true });
addEventListener("resize", update);
update();
