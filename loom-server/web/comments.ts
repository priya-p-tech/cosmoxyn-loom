import { h } from "./dom.js";
import { formatDate, formatRelative } from "./format.js";

export interface UserJson {
	id: string;
	email: string;
	name: string | null;
	pictureUrl: string | null;
}

export interface CommentJson {
	id: string;
	videoId: string;
	parentId: string | null;
	timeSec: number | null;
	body: string;
	author: UserJson | null;
	isAuthor: boolean;
	createdAt: string;
	editedAt: string | null;
	deleted: boolean;
}

export interface CommentThread {
	comment: CommentJson;
	replies: CommentJson[];
}

export const COMMENT_MAX = 2000;

function byCreated(a: CommentJson, b: CommentJson): number {
	return a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id);
}

export function threads(items: CommentJson[]): CommentThread[] {
	const replies = new Map<string, CommentJson[]>();
	for (const item of items) {
		if (item.parentId === null) continue;
		const list = replies.get(item.parentId) ?? [];
		list.push(item);
		replies.set(item.parentId, list);
	}
	return items
		.filter((item) => item.parentId === null)
		.sort((a, b) => {
			const at = a.timeSec ?? -1;
			const bt = b.timeSec ?? -1;
			return at - bt || byCreated(a, b);
		})
		.map((comment) => ({
			comment,
			replies: (replies.get(comment.id) ?? []).sort(byCreated),
		}));
}

export function removeComment(items: CommentJson[], id: string): CommentJson[] {
	const target = items.find((item) => item.id === id);
	if (!target) return items;
	const hasReplies = items.some((item) => item.parentId === id);
	let next: CommentJson[] = hasReplies
		? items.map((item) =>
				item.id === id
					? {
							...item,
							body: "",
							author: null,
							isAuthor: false,
							editedAt: null,
							deleted: true,
						}
					: item,
			)
		: items.filter((item) => item.id !== id);
	const parentId = target.parentId;
	if (parentId !== null) {
		const parent = next.find((item) => item.id === parentId);
		const parentHasReplies = next.some((item) => item.parentId === parentId);
		if (parent?.deleted && !parentHasReplies) {
			next = next.filter((item) => item.id !== parentId);
		}
	}
	return next;
}

export function upsertComment(
	items: CommentJson[],
	comment: CommentJson,
): CommentJson[] {
	const index = items.findIndex((item) => item.id === comment.id);
	if (index === -1) return [...items, comment];
	return items.map((item) => (item.id === comment.id ? comment : item));
}

export interface CommentActions {
	seek(sec: number): void;
	reply(parentId: string, body: string): Promise<void>;
	edit(id: string, body: string): Promise<void>;
	remove(id: string): Promise<void>;
}

interface UiState {
	replyFor: string | null;
	replyDraft: string;
	editing: string | null;
	editDraft: string;
	confirmDelete: string | null;
	busy: string | null;
	error: { id: string; message: string } | null;
	highlighted: string | null;
}

function displayName(user: UserJson | null): string {
	if (user === null) return "Deleted";
	return user.name ?? user.email;
}

function initials(user: UserJson | null): string {
	const source = user === null ? "?" : (user.name ?? user.email);
	const parts = source
		.replace(/@.*/, "")
		.split(/[\s._-]+/)
		.filter((part) => part !== "");
	const letters = parts
		.slice(0, 2)
		.map((part) => [...part][0] ?? "")
		.join("");
	return letters.toUpperCase() || "?";
}

function errorMessage(error: unknown): string {
	return error instanceof Error ? error.message : "Something went wrong.";
}

export class CommentsView {
	private items: CommentJson[] = [];
	private readonly ui: UiState = {
		replyFor: null,
		replyDraft: "",
		editing: null,
		editDraft: "",
		confirmDelete: null,
		busy: null,
		error: null,
		highlighted: null,
	};
	private highlightTimer: ReturnType<typeof setTimeout> | null = null;

	constructor(
		private readonly list: HTMLOListElement,
		private readonly empty: HTMLElement,
		private readonly format: (sec: number) => string,
		private readonly actions: CommentActions,
		private readonly onChange: (items: CommentJson[]) => void,
	) {}

	get all(): CommentJson[] {
		return this.items;
	}

	setItems(items: CommentJson[]) {
		if (JSON.stringify(items) === JSON.stringify(this.items)) return;
		this.items = items;
		this.render();
		this.onChange(items);
	}

	highlightAt(sec: number) {
		const first = threads(this.items).find(
			(thread) => !thread.comment.deleted && thread.comment.timeSec === sec,
		);
		if (!first) return;
		this.ui.highlighted = first.comment.id;
		if (this.highlightTimer !== null) clearTimeout(this.highlightTimer);
		this.highlightTimer = setTimeout(() => {
			this.ui.highlighted = null;
			this.list
				.querySelector(".is-highlighted")
				?.classList.remove("is-highlighted");
		}, 2000);
		this.render();
		this.list
			.querySelector(`[data-comment-id="${first.comment.id}"]`)
			?.scrollIntoView({ block: "nearest" });
	}

	render() {
		const focus = this.captureFocus();
		const all = threads(this.items);
		this.empty.hidden = all.length > 0;
		this.list.replaceChildren(
			...all.map((thread) =>
				this.renderComment(thread.comment, thread.replies),
			),
		);
		this.restoreFocus(focus);
	}

	private captureFocus() {
		const active = document.activeElement;
		if (!(active instanceof HTMLElement) || !this.list.contains(active)) {
			return null;
		}
		const holder = active.closest<HTMLElement>("[data-comment-id]");
		return {
			testId: active.dataset.testid ?? "",
			commentId: holder?.dataset.commentId ?? "",
			start:
				active instanceof HTMLTextAreaElement ? active.selectionStart : null,
			end: active instanceof HTMLTextAreaElement ? active.selectionEnd : null,
		};
	}

	private restoreFocus(focus: ReturnType<CommentsView["captureFocus"]>) {
		if (focus === null || focus.testId === "") return;
		const holder = this.list.querySelector(
			`[data-comment-id="${focus.commentId}"]`,
		);
		const target = holder?.querySelector<HTMLElement>(
			`[data-testid="${focus.testId}"]`,
		);
		if (!target) return;
		target.focus({ preventScroll: true });
		if (
			target instanceof HTMLTextAreaElement &&
			focus.start !== null &&
			focus.end !== null
		) {
			target.setSelectionRange(focus.start, focus.end);
		}
	}

	private async run(id: string, task: () => Promise<void>) {
		this.ui.busy = id;
		this.ui.error = null;
		this.render();
		try {
			await task();
		} catch (error) {
			this.ui.error = { id, message: errorMessage(error) };
		} finally {
			this.ui.busy = null;
			this.render();
		}
	}

	private renderComment(
		comment: CommentJson,
		replies: CommentJson[],
	): HTMLLIElement {
		const isTop = comment.parentId === null;
		const busy = this.ui.busy === comment.id;
		const classes = ["comment"];
		if (comment.deleted) classes.push("is-deleted");
		if (this.ui.highlighted === comment.id) classes.push("is-highlighted");

		const time =
			isTop && comment.timeSec !== null
				? h(
						"button",
						{
							type: "button",
							class: "time-chip",
							"data-testid": "comment-time",
							"aria-label": `Jump to ${this.format(comment.timeSec)}`,
						},
						this.format(comment.timeSec),
					)
				: isTop
					? h("span", { class: "time-chip is-static" }, "General")
					: null;
		const timeSec = comment.timeSec;
		if (time instanceof HTMLButtonElement && timeSec !== null) {
			time.addEventListener("click", () => this.actions.seek(timeSec));
		}

		const head = h(
			"div",
			{ class: "comment-head" },
			h(
				"span",
				{ class: "avatar", "aria-hidden": "true" },
				initials(comment.author),
			),
			h(
				"span",
				{ class: "author", title: comment.author?.email },
				comment.deleted ? "Deleted comment" : displayName(comment.author),
			),
			time,
			h(
				"time",
				{
					class: "when",
					datetime: comment.createdAt,
					title: formatDate(comment.createdAt),
				},
				formatRelative(comment.createdAt),
			),
			comment.editedAt !== null &&
				h(
					"span",
					{
						class: "edited",
						"data-testid": "comment-edited",
						title: `Edited ${formatDate(comment.editedAt)}`,
					},
					"(edited)",
				),
		);

		const body =
			this.ui.editing === comment.id
				? this.renderEditor(comment, busy)
				: h(
						"p",
						{
							class: comment.deleted ? "comment-body is-muted" : "comment-body",
							"data-testid": "comment-body",
						},
						comment.deleted ? "This comment was deleted." : comment.body,
					);

		const item = h(
			"li",
			{
				class: classes.join(" "),
				"data-testid": "comment",
				"data-comment-id": comment.id,
				"aria-busy": busy ? "true" : undefined,
			},
			h(
				"article",
				{ "aria-label": `Comment by ${displayName(comment.author)}` },
				head,
				body,
				this.renderActions(comment, busy),
				this.ui.error?.id === comment.id &&
					h("p", { class: "form-error", role: "alert" }, this.ui.error.message),
			),
		);

		if (isTop) {
			const replyList = h(
				"ol",
				{ class: "replies" },
				...replies.map((reply) => this.renderComment(reply, [])),
			);
			if (replies.length > 0) item.append(replyList);
			if (this.ui.replyFor === comment.id) {
				item.append(this.renderReplyForm(comment, busy));
			}
		}
		return item;
	}

	private renderActions(comment: CommentJson, busy: boolean) {
		if (comment.deleted) return null;
		if (this.ui.confirmDelete === comment.id) {
			const confirm = h(
				"button",
				{
					type: "button",
					class: "button-danger",
					"data-testid": "comment-delete-confirm",
					disabled: busy,
				},
				busy ? "Deleting…" : "Delete",
			);
			const cancel = h(
				"button",
				{ type: "button", class: "button-quiet" },
				"Cancel",
			);
			confirm.addEventListener("click", () =>
				this.run(comment.id, async () => {
					await this.actions.remove(comment.id);
					this.ui.confirmDelete = null;
				}),
			);
			cancel.addEventListener("click", () => {
				this.ui.confirmDelete = null;
				this.render();
			});
			queueMicrotask(() => confirm.isConnected && confirm.focus());
			return h(
				"div",
				{ class: "comment-actions is-confirm", role: "group" },
				h("span", { class: "confirm-text" }, "Delete this comment?"),
				confirm,
				cancel,
			);
		}
		if (this.ui.editing === comment.id) return null;

		const buttons: HTMLButtonElement[] = [];
		if (comment.parentId === null) {
			const reply = h(
				"button",
				{
					type: "button",
					class: "link-button",
					"data-testid": "comment-reply",
				},
				"Reply",
			);
			reply.addEventListener("click", () => {
				this.ui.replyFor = comment.id;
				this.ui.replyDraft = "";
				this.render();
				this.list
					.querySelector<HTMLTextAreaElement>(
						`[data-comment-id="${comment.id}"] [data-testid="reply-input"]`,
					)
					?.focus();
			});
			buttons.push(reply);
		}
		if (comment.isAuthor) {
			const edit = h(
				"button",
				{ type: "button", class: "link-button", "data-testid": "comment-edit" },
				"Edit",
			);
			edit.addEventListener("click", () => {
				this.ui.editing = comment.id;
				this.ui.editDraft = comment.body;
				this.render();
				const input = this.list.querySelector<HTMLTextAreaElement>(
					`[data-comment-id="${comment.id}"] [data-testid="edit-input"]`,
				);
				input?.focus();
				input?.setSelectionRange(input.value.length, input.value.length);
			});
			const remove = h(
				"button",
				{
					type: "button",
					class: "link-button",
					"data-testid": "comment-delete",
				},
				"Delete",
			);
			remove.addEventListener("click", () => {
				this.ui.confirmDelete = comment.id;
				this.render();
			});
			buttons.push(edit, remove);
		}
		if (buttons.length === 0) return null;
		return h("div", { class: "comment-actions" }, ...buttons);
	}

	private textArea(
		testId: string,
		label: string,
		value: string,
		onInput: (value: string) => void,
		onSubmit: () => void,
		onCancel: () => void,
	) {
		const input = h("textarea", {
			class: "inline-input",
			"data-testid": testId,
			name: testId,
			"aria-label": label,
			maxlength: COMMENT_MAX,
			rows: 2,
			autocomplete: "off",
		});
		input.value = value;
		input.addEventListener("input", () => onInput(input.value));
		input.addEventListener("keydown", (event) => {
			if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
				event.preventDefault();
				onSubmit();
			} else if (event.key === "Escape") {
				event.preventDefault();
				onCancel();
			}
		});
		return input;
	}

	private renderEditor(comment: CommentJson, busy: boolean) {
		const cancel = () => {
			this.ui.editing = null;
			this.render();
		};
		const save = () => {
			const body = this.ui.editDraft.trim();
			if (body === "") {
				this.ui.error = {
					id: comment.id,
					message: "A comment can't be empty.",
				};
				this.render();
				return;
			}
			void this.run(comment.id, async () => {
				await this.actions.edit(comment.id, body);
				this.ui.editing = null;
			});
		};
		const input = this.textArea(
			"edit-input",
			"Edit comment",
			this.ui.editDraft,
			(value) => {
				this.ui.editDraft = value;
			},
			save,
			cancel,
		);
		input.readOnly = busy;
		const saveButton = h(
			"button",
			{ type: "submit", class: "button", disabled: busy },
			busy ? "Saving…" : "Save",
		);
		const cancelButton = h(
			"button",
			{ type: "button", class: "button-quiet" },
			"Cancel",
		);
		cancelButton.addEventListener("click", cancel);
		const form = h(
			"form",
			{ class: "inline-form" },
			input,
			h("div", { class: "inline-foot" }, saveButton, cancelButton),
		);
		form.addEventListener("submit", (event) => {
			event.preventDefault();
			save();
		});
		return form;
	}

	private renderReplyForm(comment: CommentJson, busy: boolean) {
		const cancel = () => {
			this.ui.replyFor = null;
			this.ui.replyDraft = "";
			this.render();
		};
		const send = () => {
			const body = this.ui.replyDraft.trim();
			if (body === "") {
				this.ui.error = { id: comment.id, message: "Write a reply first." };
				this.render();
				return;
			}
			void this.run(comment.id, async () => {
				await this.actions.reply(comment.id, body);
				this.ui.replyFor = null;
				this.ui.replyDraft = "";
			});
		};
		const input = this.textArea(
			"reply-input",
			`Reply to ${displayName(comment.author)}`,
			this.ui.replyDraft,
			(value) => {
				this.ui.replyDraft = value;
			},
			send,
			cancel,
		);
		input.readOnly = busy;
		input.placeholder = "Write a reply…";
		const sendButton = h(
			"button",
			{ type: "submit", class: "button", disabled: busy },
			busy ? "Replying…" : "Reply",
		);
		const cancelButton = h(
			"button",
			{ type: "button", class: "button-quiet" },
			"Cancel",
		);
		cancelButton.addEventListener("click", cancel);
		const form = h(
			"form",
			{ class: "inline-form reply-form" },
			input,
			h("div", { class: "inline-foot" }, sendButton, cancelButton),
		);
		form.addEventListener("submit", (event) => {
			event.preventDefault();
			send();
		});
		return form;
	}
}
