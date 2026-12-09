export type Child = Node | string | null | undefined | false;

export type Attributes = Record<string, string | number | boolean | undefined>;

export function h<K extends keyof HTMLElementTagNameMap>(
	tag: K,
	attributes: Attributes = {},
	...children: Child[]
): HTMLElementTagNameMap[K] {
	const node = document.createElement(tag);
	for (const [name, value] of Object.entries(attributes)) {
		if (value === undefined || value === false) continue;
		node.setAttribute(name, value === true ? "" : String(value));
	}
	for (const child of children) {
		if (child === null || child === undefined || child === false) continue;
		node.append(child);
	}
	return node;
}

export function byTestId<T extends HTMLElement>(
	testId: string,
	root: ParentNode = document,
): T {
	const node = root.querySelector<T>(`[data-testid="${testId}"]`);
	if (node === null) throw new Error(`missing element ${testId}`);
	return node;
}
