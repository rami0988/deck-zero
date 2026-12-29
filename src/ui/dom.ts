type Kid = Node | string | null | false | undefined;
type Props = Record<string, unknown> & { class?: string };
/** Tiny element builder. Text always goes in as text, so player names can never become markup. */
export function el<K extends keyof HTMLElementTagNameMap>(tag: K, props: Props = {}, ...kids: Kid[]): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v === undefined || v === false) continue;
    if (k.startsWith('on')) e.addEventListener(k.slice(2), v as EventListener);
    else if (k === 'class') e.className = v as string;
    else if (k === 'value') (e as HTMLInputElement).value = v as string;
    else e.setAttribute(k, v === true ? '' : String(v));
  }
  for (const c of kids) if (c !== null && c !== undefined && c !== false) e.append(c);
  return e;
}
/** Row of exclusive choices. */
export function choice<T extends string | number>(label: string, value: T, opts: [T, string][], pick: (v: T) => void, disabled = false) {
  return el('div', { class: 'field' }, el('span', { class: 'lab' }, label), el('div', { class: 'seg', role: 'group', 'aria-label': label },
    ...opts.map(([v, t]) => el('button', { type: 'button', 'aria-pressed': String(v === value), disabled, onclick: () => pick(v) }, t))));
}
