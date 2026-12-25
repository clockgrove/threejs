type Child = Node | string | undefined;

/** An element with its properties and children. */
export function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  properties: Partial<HTMLElementTagNameMap[K]> = {},
  ...children: Child[]
): HTMLElementTagNameMap[K] {
  const element = Object.assign(document.createElement(tag), properties);
  element.append(...children.filter((child) => child !== undefined));
  return element;
}

export const button = (label: string, onclick: () => void, main = false) =>
  el("button", { type: "button", onclick, className: main ? "main" : "" }, label);

export const row = (...children: Child[]) => el("div", { className: "row" }, ...children);

/**
 * Shows one step. A screen reader announces its title and `say`; the heading takes the focus when the
 * player's own press led here, so a keyboard never loses its place. A step the app comes to by
 * itself takes it only when what had it is gone, and never from the rest of the chat.
 */
export function show(title: string, say: string, ...body: Child[]): void {
  const heading = document.querySelector<HTMLElement>("#title")!;
  const step = document.querySelector("#step")!;
  const held = step.contains(document.activeElement);
  heading.textContent = title;
  document.querySelector("#say")!.textContent = say;
  step.replaceChildren(...body.filter((child) => child !== undefined));
  if (held) heading.focus();
}
