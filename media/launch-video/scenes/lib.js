// The video's time engine. Nothing here reads the clock: every frame is a
// pure function of t (seconds), set by window.__setTime(t). The renderer
// (render/render.mjs) calls it once per frame and takes a screenshot.
(() => {
	const FPS = 30;
	const W = 1920;
	const H = 1080;
	const BASE = "/media/launch-video/";
	const CAPTURES = `${BASE}out/captures/`;
	const ICONS = "/apps/desktop-gpui/assets/icons/";
	const LOGO_URL = "/loom-server/public/favicon.svg";

	const clamp = (v, a = 0, b = 1) => Math.min(b, Math.max(a, v));
	const lerp = (a, b, p) => a + (b - a) * p;
	const seg = (t, a, b) => clamp((t - a) / (b - a));
	const ease = {
		linear: (p) => p,
		inOut: (p) => (p < 0.5 ? 4 * p * p * p : 1 - (-2 * p + 2) ** 3 / 2),
		out: (p) => 1 - (1 - p) ** 3,
		in: (p) => p * p * p,
		outQuint: (p) => 1 - (1 - p) ** 5,
		outBack: (p) => {
			const c1 = 1.70158;
			const c3 = c1 + 1;
			return 1 + c3 * (p - 1) ** 3 + c1 * (p - 1) ** 2;
		},
	};
	// Damped spring from 0 to 1 that overshoots, settles in about `dur` s.
	function spring(t, dur = 0.7, bounce = 0.32) {
		if (t <= 0) return 0;
		if (t >= dur * 1.6) return 1;
		const zeta = 1 - bounce;
		const w = 9 / dur;
		const wd = w * Math.sqrt(1 - zeta * zeta);
		return (
			1 -
			Math.exp(-zeta * w * t) *
				(Math.cos(wd * t) + ((zeta * w) / wd) * Math.sin(wd * t))
		);
	}

	// Keyframes: [[t, value], ...] where value is a number or a flat object of
	// numbers. Each span eases with `fn` (default inOut).
	function keys(t, frames, fn = ease.inOut) {
		if (t <= frames[0][0]) return frames[0][1];
		for (let i = 1; i < frames.length; i++) {
			const [t1, v1, f1] = frames[i];
			const [t0, v0] = frames[i - 1];
			if (t <= t1) {
				const p = (f1 || fn)(seg(t, t0, t1));
				if (typeof v0 === "number") return lerp(v0, v1, p);
				const out = {};
				for (const k of Object.keys(v0)) out[k] = lerp(v0[k], v1[k], p);
				return out;
			}
		}
		return frames[frames.length - 1][1];
	}

	// Picks the last state whose start time is <= t: [[t, value], ...].
	function step(t, list) {
		let v = list[0][1];
		for (const [at, value] of list) if (t >= at) v = value;
		return v;
	}

	function el(tag, className, parent, html) {
		const node = document.createElement(tag);
		if (className) node.className = className;
		if (html !== undefined) node.innerHTML = html;
		if (parent) parent.appendChild(node);
		return node;
	}
	function css(node, styles) {
		for (const [k, v] of Object.entries(styles)) {
			const value =
				typeof v === "number" &&
				!/opacity|zIndex|scale|fontWeight|lineHeight|flex/.test(k)
					? `${v}px`
					: String(v);
			if (node.style[k] !== value) node.style[k] = value;
		}
	}
	function show(node, opacity) {
		const o = clamp(opacity);
		const v = o <= 0.001 ? "hidden" : "visible";
		if (node.style.visibility !== v) node.style.visibility = v;
		const s = String(Math.round(o * 1000) / 1000);
		if (node.style.opacity !== s) node.style.opacity = s;
	}

	const icons = {};
	function icon(name, size, color, extra = "") {
		const svg = icons[name];
		if (!svg) throw new Error(`icon ${name} not loaded`);
		return `<span class="icon" style="width:${size}px;height:${size}px;color:${color};${extra}">${svg}</span>`;
	}
	let logoSvgText = "";
	let logoCount = 0;
	// The logo with its gradient and clip ids made unique per copy.
	function logo(size) {
		logoCount += 1;
		const svg = logoSvgText
			.replace(/id="bg"/g, `id="bg${logoCount}"`)
			.replace(/url\(#bg\)/g, `url(#bg${logoCount})`)
			.replace(/id="right"/g, `id="right${logoCount}"`)
			.replace(/url\(#right\)/g, `url(#right${logoCount})`)
			.replace("<svg ", `<svg width="${size}" height="${size}" `);
		return svg;
	}

	const CURSOR_SVG = `<svg viewBox="0 0 26 32" width="40" height="50"><path d="M2 2 L2 26 L8.2 20.4 L12.6 30 L17 28 L12.7 18.6 L21 18.6 Z" fill="#fff" stroke="#111" stroke-width="1.8" stroke-linejoin="round"/></svg>`;

	// A cursor that glides between points (frame coordinates come from a
	// mapping function, so it follows a camera) and ripples on clicks.
	class Cursor {
		constructor(parent) {
			this.node = el("div", "cursor", parent, CURSOR_SVG);
			this.ripple = el("div", "ripple", parent);
			show(this.ripple, 0);
		}
		// path: [[t, {x, y}], ...] in the scene's own coordinates;
		// clicks: [t, ...]; map: (x, y) -> {x, y} in frame px.
		update(t, path, clicks, map = (x, y) => ({ x, y }), visible = 1) {
			const p = keys(t, path, ease.inOut);
			const f = map(p.x, p.y);
			let press = 0;
			let ring = null;
			let at = f;
			for (const c of clicks) {
				const d = t - c;
				if (d >= -0.08 && d < 0.1) press = 1;
				if (d >= 0 && d < 0.55) {
					ring = d / 0.55;
					const p0 = keys(c, path, ease.inOut);
					at = map(p0.x, p0.y);
				}
			}
			css(this.node, {
				transform: `translate(${f.x - 3}px, ${f.y - 3}px) scale(${press ? 0.86 : 1})`,
			});
			show(this.node, visible);
			if (ring !== null && visible > 0) {
				css(this.ripple, {
					left: at.x,
					top: at.y,
					transform: `scale(${lerp(0.3, 1.35, ease.out(ring))})`,
				});
				show(this.ripple, (1 - ring) * visible);
			} else show(this.ripple, 0);
		}
	}

	// A real web page capture with a camera. The page is in CSS px of the
	// capture viewport (1440 wide); the camera is {x, y, z}: the page point at
	// the frame's centre and a zoom where z = 1 fits the page width.
	class Shot {
		constructor(parent, manifest, names) {
			this.root = el("div", "shot", parent);
			this.page = el("div", "page cap", this.root);
			this.manifest = manifest;
			this.imgs = {};
			this.width = manifest.viewport.width;
			this.height = 0;
			for (const name of names) this.add(name);
			this.overlay = el("div", "abs", this.page);
			css(this.overlay, {
				left: 0,
				top: 0,
				width: this.width,
				height: this.height,
			});
		}
		add(name, parent = this.page) {
			const shot = this.manifest.shots[name];
			if (!shot) throw new Error(`no capture ${name}`);
			const img = el("img", "", parent);
			img.src = CAPTURES + shot.file;
			img.dataset.preload = "1";
			const clip = shot.boxes.clip;
			css(img, {
				width: shot.width,
				height: shot.height,
				left: clip ? clip.x : 0,
				top: clip ? clip.y : 0,
			});
			show(img, 0);
			this.imgs[name] = img;
			if (!clip) this.height = Math.max(this.height, shot.height);
			return img;
		}
		box(name, key) {
			const b = this.manifest.shots[name].boxes[key];
			if (!b) throw new Error(`no box ${key} in ${name}`);
			return b;
		}
		center(name, key, fx = 0.5, fy = 0.5) {
			const b = this.box(name, key);
			return { x: b.x + b.w * fx, y: b.y + b.h * fy };
		}
		scale(cam) {
			return (W / this.width) * cam.z;
		}
		setCamera(want) {
			// Keep the view inside the page sideways and at the top. Below the
			// page the shot's background (the page colour) carries on, so a
			// camera may look lower to keep the action above the captions.
			const vw = this.width / want.z;
			const vh = vw * (H / W);
			const cam = {
				z: want.z,
				x:
					vw >= this.width
						? this.width / 2
						: clamp(want.x, vw / 2, this.width - vw / 2),
				y: Math.max(want.y, vh / 2),
			};
			const s = this.scale(cam);
			const tx = W / 2 - cam.x * s;
			const ty = H / 2 - cam.y * s;
			this.cam = cam;
			css(this.page, { transform: `translate(${tx}px, ${ty}px) scale(${s})` });
		}
		toFrame(x, y) {
			const s = this.scale(this.cam);
			return {
				x: W / 2 + (x - this.cam.x) * s,
				y: H / 2 + (y - this.cam.y) * s,
			};
		}
		// states: [[t, name], ...]; crossfades `fade` s into each new state.
		states(t, list, fade = 0.18) {
			const opacity = {};
			for (const name of Object.keys(this.imgs)) opacity[name] = 0;
			let current = null;
			for (let i = 0; i < list.length; i++) {
				const [at, name] = list[i];
				if (t < at) break;
				const p = i === 0 ? 1 : seg(t, at, at + fade);
				if (current) opacity[current] = Math.max(opacity[current], 1);
				opacity[name] = p;
				current = name;
			}
			// Earlier states stay opaque under a fading-in one (no double fade).
			for (let i = 0; i < list.length; i++) {
				const [, name] = list[i];
				const node = this.imgs[name];
				node.style.zIndex = String(i);
			}
			for (const [name, o] of Object.entries(opacity)) show(this.imgs[name], o);
		}
	}

	// A fixed-size HTML stage (an app mock) with the same camera as Shot.
	class Stage {
		constructor(parent, width, height, className = "") {
			this.root = el("div", "shot", parent);
			this.root.style.background = "transparent";
			this.page = el("div", `page ${className}`, this.root);
			this.width = width;
			this.height = height;
			css(this.page, { width, height });
		}
		scale(cam) {
			return (W / this.width) * cam.z;
		}
		setCamera(cam) {
			const s = this.scale(cam);
			this.cam = cam;
			css(this.page, {
				transform: `translate(${W / 2 - cam.x * s}px, ${H / 2 - cam.y * s}px) scale(${s})`,
			});
		}
		toFrame(x, y) {
			const s = this.scale(this.cam);
			return {
				x: W / 2 + (x - this.cam.x) * s,
				y: H / 2 + (y - this.cam.y) * s,
			};
		}
	}

	// Centre of `node` in the coordinates of `ancestor` (layout boxes, so it
	// ignores CSS transforms). Null while the node is not laid out.
	function centerIn(node, ancestor) {
		if (node.offsetParent === null && node !== ancestor) return null;
		let x = node.offsetWidth / 2;
		let y = node.offsetHeight / 2;
		let n = node;
		while (n && n !== ancestor) {
			x += n.offsetLeft;
			y += n.offsetTop;
			n = n.offsetParent;
		}
		return { x, y };
	}

	// Cursor opacity: shown around its moves, hidden while it would idle.
	// spans: [[from, to], ...] in scene seconds.
	function around(t, spans) {
		let o = 0;
		for (const [a, b] of spans) {
			o = Math.max(o, Math.min(seg(t, a - 0.25, a), 1 - seg(t, b, b + 0.3)));
		}
		return o;
	}

	// Dims and blurs everything on a stage except one box (four panels
	// around a hole), to point at one control.
	class Focus {
		constructor(parent) {
			this.parts = [0, 1, 2, 3].map(() => {
				const node = el("div", "abs", parent);
				css(node, {
					background: "rgb(8 8 12 / 82%)",
					backdropFilter: "blur(4px)",
					zIndex: 45,
				});
				return node;
			});
		}
		update(box, opacity, width, height, pad = 10) {
			const x0 = box.x - pad;
			const y0 = box.y - pad;
			const x1 = box.x + box.w + pad;
			const y1 = box.y + box.h + pad;
			const rects = [
				[0, 0, width, y0],
				[0, y1, width, height - y1],
				[0, y0, x0, y1 - y0],
				[x1, y0, width - x1, y1 - y0],
			];
			this.parts.forEach((node, i) => {
				const [left, top, w, h] = rects[i];
				css(node, { left, top, width: Math.max(0, w), height: Math.max(0, h) });
				show(node, opacity);
			});
		}
	}

	// A view's camera when it should frame a page box (x, y, w, h) with
	// `margin` px of page space around it.
	function frameBox(width, b, margin = 40) {
		const zx = width / (b.w + margin * 2);
		const zy = (width * (H / W)) / (b.h + margin * 2);
		return { x: b.x + b.w / 2, y: b.y + b.h / 2, z: Math.min(zx, zy) };
	}

	async function loadAssets() {
		const manifest = await (await fetch(`${CAPTURES}manifest.json`)).json();
		logoSvgText = await (await fetch(LOGO_URL)).text();
		const names = [
			"link",
			"folder",
			"copy",
			"check",
			"video",
			"monitor-outline",
			"gauge",
			"gem",
			"upload-arrow",
			"move-left",
			"film-cut",
			"screen",
			"window",
			"area",
			"camera",
			"microphone",
			"stop-circle",
			"pause-circle",
			"restart",
			"trash",
			"settings",
			"flag",
			"instant",
			"screenshot",
			"image",
			"play-circle",
			"more-vertical",
			"grip-vertical",
			"download",
			"chevron-down",
			"volume-x",
			"audio-on",
		];
		await Promise.all(
			names.map(async (name) => {
				const response = await fetch(`${ICONS}${name}.svg`);
				if (!response.ok) throw new Error(`icon ${name}: ${response.status}`);
				icons[name] = (await response.text()).replace(/<\?xml[^>]*>/, "");
			}),
		);
		return manifest;
	}

	window.V = {
		FPS,
		W,
		H,
		BASE,
		CAPTURES,
		clamp,
		lerp,
		seg,
		ease,
		spring,
		keys,
		step,
		el,
		css,
		show,
		icon,
		logo,
		Cursor,
		Shot,
		Stage,
		centerIn,
		frameBox,
		around,
		Focus,
		loadAssets,
	};
})();
