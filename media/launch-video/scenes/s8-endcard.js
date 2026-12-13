// Beat 8: endcard. One headline (the owner's tagline) and one CTA.
V.scene({
	id: "endcard",
	start: 71.2,
	end: 78.4,
	fade: 0.5,
	build(root) {
		const { el, css } = V;
		root.classList.add("cosmic");
		// The logo's woven threads, clear of the logo and the button: the cyan
		// one peaks at y 420, the pink one dips to y 1000, both run 60 px past
		// the edges, faint behind the text.
		this.threads = el(
			"div",
			"abs",
			root,
			`<svg width="2040" height="1080" viewBox="-60 0 2040 1080"><path d="M-60 660 C 420 660, 520 420, 960 420 C 1400 420, 1500 660, 1980 660" stroke="#67E8F9" stroke-width="5" fill="none" opacity=".25"/><path d="M-60 330 C 260 330, 560 1000, 960 1000 C 1360 1000, 1660 330, 1980 330" stroke="#F0ABFC" stroke-width="5" fill="none" opacity=".25"/></svg>`,
		);
		css(this.threads, { left: -60, top: 0 });
		this.logo = el("div", "abs", root, V.logo(170));
		css(this.logo, {
			left: 875,
			top: 110,
			filter: "drop-shadow(0 24px 60px rgb(192 38 211 / 50%))",
		});
		this.name = el("div", "abs", root, "Cosmoxyn Loom");
		css(this.name, {
			left: 0,
			right: 0,
			top: 300,
			textAlign: "center",
			fontSize: 44,
			fontWeight: 700,
			color: "rgb(255 255 255 / 80%)",
		});
		this.head = el(
			"div",
			"abs",
			root,
			"Record. Share to YouTube.<br>Talk about it in context.",
		);
		css(this.head, {
			left: 0,
			right: 0,
			top: 380,
			textAlign: "center",
			fontSize: 88,
			fontWeight: 850,
			lineHeight: 1.12,
			letterSpacing: "-0.03em",
		});
		this.cta = el(
			"div",
			"abs",
			root,
			`<span style="display:inline-flex;align-items:center;gap:18px;padding:24px 48px;border-radius:999px;background:linear-gradient(90deg,#5B21B6,#C026D3);box-shadow:0 20px 60px rgb(192 38 211 / 45%),inset 0 1px 0 rgb(255 255 255 / 25%);font-size:46px;font-weight:750">${V.icon("download", 40, "#fff")}Download Cosmoxyn Loom</span>`,
		);
		css(this.cta, { left: 0, right: 0, top: 640, textAlign: "center" });
		this.url = el(
			"div",
			"abs",
			root,
			"github.com/priya-p-tech/cosmoxyn-loom/releases/latest",
		);
		css(this.url, {
			left: 0,
			right: 0,
			top: 790,
			textAlign: "center",
			fontSize: 40,
			fontWeight: 600,
			color: "#a5f3fc",
		});
		this.needs = el(
			"div",
			"abs",
			root,
			"Needs Google Workspace · one admin sets up the free server (see the README)",
		);
		css(this.needs, {
			left: 0,
			right: 0,
			top: 862,
			textAlign: "center",
			fontSize: 32,
			fontWeight: 550,
			color: "rgb(255 255 255 / 78%)",
		});
		this.sub = el(
			"div",
			"abs",
			root,
			"Free · Mac (Apple Silicon or Intel) · Windows (x64)",
		);
		css(this.sub, {
			left: 0,
			right: 0,
			top: 920,
			textAlign: "center",
			fontSize: 32,
			fontWeight: 550,
			color: "rgb(255 255 255 / 65%)",
		});
	},
	update(t) {
		const { css, show, seg, ease, spring, lerp } = V;
		const g = spring(t - 0.3, 0.8, 0.3);
		css(this.logo, { transform: `scale(${lerp(0.5, 1, g)})` });
		show(this.logo, Math.min(1, g * 1.5));
		show(this.name, ease.out(seg(t, 0.6, 1.0)));
		const h = ease.out(seg(t, 0.8, 1.4));
		css(this.head, { transform: `translateY(${(1 - h) * 30}px)` });
		show(this.head, h);
		const c = spring(t - 1.6, 0.6, 0.35);
		css(this.cta, { transform: `scale(${lerp(0.8, 1, c)})` });
		show(this.cta, Math.min(1, c * 1.5));
		show(this.url, ease.out(seg(t, 2.1, 2.6)));
		show(this.needs, ease.out(seg(t, 2.4, 2.9)));
		show(this.sub, ease.out(seg(t, 2.7, 3.2)));
		css(this.threads, { transform: `translateX(${Math.sin(t * 0.5) * 12}px)` });
	},
});
