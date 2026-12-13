// Beat 4: the watch link is company-only. The real signed-out watch page:
// the sign-in card centred, one ring on Sign in with Google, the click, and a
// dip to the page colour before the watch page.
(() => {
	const CLICK = 2.4;
	const DIP = 4.1;

	V.scene({
		id: "gate",
		start: 28.4,
		end: 33.15,
		fade: 0.35,
		captions: [
			[0.2, 4.1, "Only your company’s Google accounts can open this link."],
		],
		build(root, manifest) {
			this.shot = new V.Shot(root, manifest, ["signed-out"]);
			this.spot = V.el("div", "spot", this.shot.overlay);
			this.dip = V.el("div", "abs", root);
			V.css(this.dip, {
				left: 0,
				top: 0,
				width: 1920,
				height: 1080,
				background: "var(--web-bg)",
				zIndex: 60,
			});
			this.cursor = new V.Cursor(root);
		},
		update(t) {
			const { keys, css, show, seg, ease, around } = V;
			const shot = this.shot;
			shot.states(t, [[0, "signed-out"]]);
			// The card itself, centred, with its bottom well above the captions.
			const card = shot.box("signed-out", "card");
			const z = 1.55;
			const scale = (1920 / shot.width) * z;
			const cy = card.y + card.h - (800 - 540) / scale;
			const cam = keys(t, [
				[0, { x: 720, y: 405, z: 1.0 }],
				[1.0, { x: card.x + card.w / 2, y: cy, z }],
				[4.4, { x: card.x + card.w / 2, y: cy, z: z * 1.04 }, ease.linear],
			]);
			shot.setCamera(cam);
			const b = shot.box("signed-out", "button");
			css(this.spot, {
				left: b.x - 9,
				top: b.y - 9,
				width: b.w + 18,
				height: b.h + 18,
				borderRadius: 14,
			});
			show(this.spot, ease.out(seg(t, 1.3, 1.6)));
			show(this.dip, seg(t, DIP, DIP + 0.3));
			const button = shot.center("signed-out", "button");
			this.cursor.update(
				t,
				[
					[0, { x: button.x + 220, y: button.y + 120 }],
					[1.4, { x: button.x + 220, y: button.y + 120 }],
					[CLICK - 0.15, button],
					[4.4, { x: button.x + 30, y: button.y + 40 }],
				],
				[CLICK],
				(x, y) => shot.toFrame(x, y),
				around(t, [[1.4, 3.6]]),
			);
		},
	});
})();
