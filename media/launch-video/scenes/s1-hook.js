// Beat 1: the viewer's problem (README: "You paste a video in Slack, and the
// first reply is 'at which minute?'"), with the product on screen from frame
// 0, then the name card. The watch page behind is the 3-comment state, so the
// comment made later in the video is not given away.
const HOOK = { bubble: 0.8, out: 3.75, name: 4.0 };

V.scene({
	id: "hook",
	start: 0,
	end: 8.6,
	fade: 0,
	build(root) {
		const { el, css } = V;
		root.classList.add("cosmic");
		this.stage = el("div", "abs", root);
		css(this.stage, {
			left: 0,
			top: 0,
			width: 1920,
			height: 1080,
			perspective: "1800px",
		});
		// 0.92 of 880 px wide, its right edge 180 px from the frame's, centred
		// on y = 540.
		this.card = el("div", "abs", this.stage);
		css(this.card, {
			left: 930,
			top: 262,
			width: 810,
			height: 556,
			borderRadius: 20,
			overflow: "hidden",
			boxShadow:
				"0 50px 120px rgb(0 0 0 / 65%), 0 0 0 1.5px rgb(255 255 255 / 16%), 0 0 0 12px rgb(139 133 255 / 8%)",
			transformOrigin: "50% 50%",
		});
		const img = el("img", "", this.card);
		img.src = `${V.CAPTURES}watch-open.png`;
		css(img, { width: 810, height: 556, display: "block" });

		// Problem: one line and the reply everybody knows.
		this.problem = el("div", "abs", root);
		css(this.problem, { left: 120, top: 370, width: 760 });
		this.headline = el("div", "", this.problem, "You paste a video in chat.");
		css(this.headline, {
			fontSize: 84,
			fontWeight: 800,
			lineHeight: 1.1,
			letterSpacing: "-0.03em",
		});
		this.bubble = el("div", "", this.problem, "“At which minute?”");
		css(this.bubble, {
			display: "inline-block",
			marginTop: 40,
			padding: "22px 36px",
			borderRadius: "28px 28px 28px 8px",
			background: "#2a2a33",
			border: "2px solid rgb(255 255 255 / 16%)",
			boxShadow: "0 20px 50px rgb(0 0 0 / 45%)",
			fontSize: 54,
			fontWeight: 650,
			color: "#f4f4f5",
			transformOrigin: "0 100%",
		});

		this.flash = el("div", "abs", root);
		css(this.flash, {
			left: -200,
			top: -210,
			width: 1500,
			height: 1500,
			borderRadius: "50%",
			background:
				"radial-gradient(closest-side, rgb(103 232 249 / 55%), rgb(240 171 252 / 30%) 45%, transparent 75%)",
		});

		// Name card: logo, name and three chips, centred on y = 540.
		this.brand = el("div", "abs", root);
		css(this.brand, { left: 120, top: 330, width: 820 });
		this.lockup = el(
			"div",
			"",
			this.brand,
			`<div style="display:flex;align-items:center;gap:28px">${V.logo(128)}<div style="font-size:88px;font-weight:850;letter-spacing:-0.035em;line-height:1;white-space:nowrap">Cosmoxyn Loom</div></div>`,
		);
		css(this.lockup, { transformOrigin: "0 50%" });
		this.chips = el("div", "", this.brand);
		css(this.chips, {
			display: "flex",
			flexDirection: "column",
			alignItems: "flex-start",
			gap: 16,
			marginTop: 44,
		});
		this.chipNodes = [
			"Free",
			"Videos on your own YouTube channel",
			"Watch page: company Google accounts only",
		].map((text, i) => {
			const chip = el("div", "", this.chips, text);
			css(chip, {
				padding: "12px 28px",
				borderRadius: 999,
				fontSize: 36,
				fontWeight: 700,
				color: i === 0 ? "#0b0a16" : "#fff",
				background:
					i === 0
						? "linear-gradient(90deg, #67e8f9, #a5f3fc)"
						: "rgb(255 255 255 / 10%)",
				border: i === 0 ? "none" : "2px solid rgb(255 255 255 / 22%)",
			});
			return chip;
		});
	},
	update(t) {
		const { css, show, seg, ease, spring, lerp } = V;
		// The card: a real 3D turn, easing flatter when the name lands.
		const after = ease.inOut(seg(t, HOOK.name, HOOK.name + 1.4));
		const push = lerp(1, 1.03, seg(t, 0, 8.6));
		css(this.card, {
			transform: `rotateY(${lerp(-12, -4, after)}deg) scale(${push})`,
		});
		show(this.card, lerp(0.6, 1, after));

		// Problem line, then the bubble at 0.8 s.
		const out = ease.in(seg(t, HOOK.out, HOOK.out + 0.3));
		const hin = ease.out(seg(t, -0.5, 0.5));
		css(this.problem, {
			transform: `translateY(${(1 - hin) * 20 - out * 40}px)`,
		});
		show(this.problem, hin * (1 - out));
		const b = spring(t - HOOK.bubble, 0.55, 0.3);
		css(this.bubble, { transform: `scale(${lerp(0.6, 1, b)})` });
		show(this.bubble, Math.min(1, b * 1.6));

		// Name card with a spring and a flash that is gone within 0.3 s.
		const s = spring(t - HOOK.name, 0.65, 0.38);
		css(this.lockup, { transform: `scale(${lerp(0.6, 1, s)})` });
		show(this.lockup, seg(t, HOOK.name, HOOK.name + 0.12));
		const f =
			seg(t, HOOK.name, HOOK.name + 0.06) *
			(1 - seg(t, HOOK.name + 0.06, HOOK.name + 0.3));
		show(this.flash, f * 0.85);
		this.chipNodes.forEach((chip, i) => {
			const c = spring(t - (HOOK.name + 0.35 + i * 0.16), 0.5, 0.3);
			css(chip, {
				transform: `translateY(${(1 - c) * 26}px) scale(${lerp(0.85, 1, c)})`,
			});
			show(chip, Math.min(1, c * 1.4));
		});
	},
});
