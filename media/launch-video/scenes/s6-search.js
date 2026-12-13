// Beat 6: Team videos search finds a word that is in no title, only in what
// was said. Real captures of the web home page and the watch page.
(() => {
	const WORD = "invoice";
	const CLICK_SEARCH = 0.6;
	const TYPE_FROM = 0.9;
	const TYPE_TO = 2.2;
	const RESULTS = 2.6;
	const CLICK_CARD = 4.6;

	V.scene({
		id: "search",
		start: 55.2,
		end: 65.15,
		fade: 0.35,
		captions: [
			[0.2, 2.9, "Search every team video by what was said."],
			[
				3.0,
				9.5,
				"“invoice” isn’t in any title. Search found it in what was said.",
			],
		],
		build(root, manifest) {
			this.shot = new V.Shot(root, manifest, [
				"home-team",
				"home-results",
				"billing-transcript",
			]);
			this.typing = [];
			for (let n = 0; n <= WORD.length; n++) {
				const img = this.shot.add(`search-${n}`, this.shot.overlay);
				img.style.zIndex = "30";
				this.typing.push(img);
			}
			this.mark = V.el("div", "abs", this.shot.overlay);
			V.css(this.mark, {
				background: "rgb(103 232 249 / 30%)",
				borderBottom: "2px solid #67e8f9",
				borderRadius: 3,
				zIndex: 31,
			});
			this.spot = V.el("div", "spot", this.shot.overlay);
			this.cursor = new V.Cursor(root);
		},
		update(t) {
			const { keys, css, show, seg, ease, lerp, around } = V;
			const shot = this.shot;
			shot.states(
				t,
				[
					[0, "home-team"],
					[RESULTS, "home-results"],
					[CLICK_CARD + 0.15, "billing-transcript"],
				],
				0.22,
			);
			const n = Math.floor(
				lerp(0, WORD.length + 0.999, seg(t, TYPE_FROM, TYPE_TO)),
			);
			const typingOn = t >= CLICK_SEARCH && t < RESULTS + 0.25;
			this.typing.forEach((img, i) => {
				show(img, typingOn && i === Math.min(n, WORD.length) ? 1 : 0);
			});

			// Three columns with equal 20 px margins and no header; then 1.3x on
			// the single result; then the watch page with its player controls
			// above the captions.
			const grid = { x: 572, y: 364, z: 1440 / 905 };
			const result = { x: 390, y: 355, z: grid.z * 1.3 };
			const watch = { x: 720, y: 440, z: 1.05 };
			const word = shot.box("billing-transcript", "word");
			const line = shot.box("billing-transcript", "spoken");
			const cam = keys(t, [
				[0, grid],
				[RESULTS, { ...grid, z: grid.z * 1.02 }, ease.linear],
				[RESULTS + 0.8, result],
				[CLICK_CARD, { ...result, z: result.z * 1.02 }, ease.linear],
				[CLICK_CARD + 0.15, watch, (p) => (p >= 1 ? 1 : 0)],
				[6.0, { ...watch, z: 1.07 }, ease.linear],
				[7.0, { x: 1000, y: 460, z: 1.5 }],
				[9.95, { x: 1010, y: 460, z: 1.56 }, ease.linear],
			]);
			shot.setCamera(cam);
			css(this.mark, {
				left: word.x - 3,
				top: word.y - 2,
				width: (word.w + 6) * ease.out(seg(t, 6.2, 6.6)),
				height: word.h + 4,
			});
			show(this.mark, seg(t, 6.2, 6.3));
			css(this.spot, {
				left: line.x - 9,
				top: line.y - 9,
				width: line.w + 18,
				height: line.h + 18,
			});
			show(this.spot, ease.out(seg(t, 5.6, 6.0)));

			this.cursor.update(
				t,
				[
					[0, { x: 560, y: 300 }],
					[CLICK_SEARCH - 0.15, shot.center("home-team", "search", 0.3, 0.5)],
					[2.9, { x: 420, y: 300 }],
					[CLICK_CARD - 0.15, shot.center("home-results", "card", 0.5, 0.4)],
					[5.4, { x: 600, y: 420 }],
				],
				[CLICK_SEARCH, CLICK_CARD],
				(x, y) => shot.toFrame(x, y),
				around(t, [
					[0.1, 1.0],
					[3.6, CLICK_CARD + 0.4],
				]),
			);
		},
	});
})();
