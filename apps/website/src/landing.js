const motion = matchMedia("(prefers-reduced-motion: reduce)");
const video = document.querySelector("#ablauf video");
const toggle = video.nextElementSibling;
const chapters = [...document.querySelectorAll("[data-start]")];

function play() {
  video.play().catch(updateButton);
}
function updateButton() {
  toggle.setAttribute("aria-label", video.paused ? "Film abspielen" : "Film anhalten");
  toggle.firstElementChild.classList.toggle("hidden", video.paused);
  toggle.lastElementChild.classList.toggle("hidden", !video.paused);
}
function updateChapter() {
  const active = chapters.findLast(button => video.currentTime >= Number(button.dataset.start));
  for (const button of chapters) {
    if (button === active) button.setAttribute("aria-current", "step");
    else button.removeAttribute("aria-current");
  }
}
video.onplay = video.onpause = updateButton;
video.ontimeupdate = updateChapter;
video.onerror = () => {
  video.closest("figure").hidden = true;
  chapters.forEach(button => {
    button.disabled = true;
    button.removeAttribute("aria-current");
  });
};
toggle.onclick = () => video.paused ? play() : video.pause();
for (const button of chapters) {
  button.onclick = () => {
    video.currentTime = Number(button.dataset.start);
    updateChapter();
    play();
  };
}
if (!motion.matches) play();
motion.onchange = () => motion.matches ? video.pause() : play();

const matrix = document.querySelector("#matrix");
const choices = matrix.querySelectorAll("button");
const summary = matrix.querySelector("p");
const before = summary.textContent;
let touched = false;

function select(after) {
  matrix.toggleAttribute("data-after", after);
  choices.forEach((button, i) => button.setAttribute("aria-pressed", String(i === Number(after))));
  matrix.querySelector("caption").textContent = after ? "Aufgaben eines Monats mit OpenFibu" : "Aufgaben eines Monats bisher";
  matrix.querySelectorAll('[data-owner="agent"] .sr-only').forEach(label => {
    label.textContent = after ? "Dein Agent" : "Du";
  });
  summary.textContent = after ? summary.dataset.after : before;
}
choices.forEach((button, i) => {
  button.onclick = () => {
    touched = true;
    select(i === 1);
  };
  button.onkeydown = event => {
    if (["ArrowLeft", "ArrowRight"].includes(event.key)) choices[1 - i].focus();
  };
});
if (!motion.matches) {
  const observer = new IntersectionObserver(([entry]) => {
    if (!entry.isIntersecting) return;
    observer.disconnect();
    setTimeout(() => {
      if (!touched && !motion.matches) select(true);
    }, 900);
  }, { threshold: 0.6 });
  observer.observe(matrix);
}
