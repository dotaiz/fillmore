import { readFileSync } from "node:fs";
import path from "node:path";

export function loadFixture(name: string): void {
  // vitest runs from the project root.
  const html = readFileSync(path.resolve("test/fixtures", name), "utf8");
  const parsed = new DOMParser().parseFromString(html, "text/html");
  document.title = parsed.title;
  document.body.innerHTML = parsed.body.innerHTML;
}

/**
 * Gives a role="combobox" input the behaviour of a dropdown library: the menu
 * opens on mousedown once focused, filters as you type, closes on Escape or
 * blur, and a click on an option shows it beside the input.
 */
export function wireCombobox(
  input: HTMLInputElement,
  options: string[],
  behaviour: { display?: (option: string) => string; ignoreClicks?: boolean } = {},
): { opens: () => number } {
  const control = input.parentElement!;
  let menu: HTMLElement | null = null;
  let focused = false;
  let opens = 0;

  const closeMenu = () => {
    menu?.remove();
    menu = null;
    input.setAttribute("aria-expanded", "false");
  };
  const render = () => {
    menu?.remove();
    menu = document.createElement("div");
    menu.setAttribute("role", "listbox");
    menu.id = `${input.id}-listbox`;
    input.setAttribute("aria-controls", menu.id);
    input.setAttribute("aria-expanded", "true");
    const query = input.value.toLowerCase();
    for (const text of options.filter((o) => o.toLowerCase().includes(query))) {
      const option = document.createElement("div");
      option.setAttribute("role", "option");
      option.textContent = text;
      option.addEventListener("click", () => {
        if (behaviour.ignoreClicks) return;
        control.querySelector(".select__single-value")?.remove();
        const shown = document.createElement("div");
        shown.className = "select__single-value";
        shown.textContent = behaviour.display ? behaviour.display(text) : text;
        control.prepend(shown);
        input.value = "";
        closeMenu();
      });
      menu.appendChild(option);
    }
    control.parentElement!.appendChild(menu);
  };

  input.addEventListener("focusin", () => (focused = true));
  input.addEventListener("focusout", () => {
    focused = false;
    closeMenu();
  });
  input.addEventListener("mousedown", () => {
    if (focused && !menu) {
      opens++;
      render();
    }
  });
  input.addEventListener("input", render);
  input.addEventListener("keydown", (e) => {
    if (e.key === "Escape") closeMenu();
  });
  return { opens: () => opens };
}
