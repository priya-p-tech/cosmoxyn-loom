// Beat 7: proof. Real facts only, from README.md ("The proof" and "What the
// app does not need"). Static lines, no count-up.
V.scene({
	id: "proof",
	start: 64.8,
	end: 71.6,
	fade: 0.4,
	captions: [[0.3, 6.4, "Free to run. Open source."]],
	build(root) {
		const { el, css } = V;
		root.classList.add("cosmic");
		const TOP = 300;
		const rows = [
			["$0 per person", "#67e8f9", 72, 850],
			[
				"Runs on free server and database plans (Render, MongoDB Atlas)",
				"#f0abfc",
				44,
				650,
			],
			["Open source (AGPL-3.0), built on Cap", "#a5a0ff", 44, 650],
			["4,743 automated tests pass", "#fcd34d", 44, 650],
		];
		let y = TOP;
		this.rows = rows.map(([text, color, size, weight], i) => {
			const row = el(
				"div",
				"abs",
				root,
				`<span style="width:22px;height:22px;border-radius:50%;background:${color};box-shadow:0 0 24px ${color};flex:none"></span><span>${text}</span>`,
			);
			css(row, {
				left: 150,
				top: y,
				height: i === 0 ? 96 : 64,
				display: "flex",
				alignItems: "center",
				gap: 28,
				fontSize: size,
				fontWeight: weight,
				letterSpacing: i === 0 ? "-0.03em" : "-0.01em",
				color: "#fff",
			});
			y += i === 0 ? 140 : 100;
			return row;
		});
		// The logo's top lines up with the first row.
		this.logo = el("div", "abs", root, V.logo(260));
		css(this.logo, {
			left: 1510,
			top: TOP,
			filter: "drop-shadow(0 30px 80px rgb(192 38 211 / 45%))",
		});
	},
	update(t) {
		const { css, show, spring, lerp } = V;
		this.rows.forEach((row, i) => {
			const p = spring(t - (0.3 + i * 0.45), 0.55, 0.2);
			css(row, { transform: `translateX(${(1 - p) * -50}px)` });
			show(row, Math.min(1, p * 1.4));
		});
		const g = spring(t - 0.2, 0.9, 0.25);
		css(this.logo, { transform: `scale(${lerp(0.8, 1, g)})` });
		show(this.logo, Math.min(1, g));
	},
});
