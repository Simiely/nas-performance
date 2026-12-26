export const $ = (id) => document.getElementById(id);

export function setText(el, value) {
  const next = String(value);
  if (el && el.textContent !== next) el.textContent = next;
}

export function setAttr(el, name, value) {
  const next = String(value);
  if (el && el.getAttribute(name) !== next) el.setAttribute(name, next);
}
