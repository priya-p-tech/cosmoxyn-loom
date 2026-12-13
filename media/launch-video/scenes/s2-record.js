// Beat 2: Record. An HTML mock of the desktop app (it cannot be captured
// automatically). Strings are from apps/desktop-gpui/locales/en.toml; the
// header row follows main_window.rs (28 px mark, 6 px gap, 14 px weight 500
// name, the mode pill of 34 x 28 px buttons with the 9 px mode title under
// it; Instant is hidden, so Studio and Screenshot), the start pill
// target_overlay.rs, the recording bar controls_window.rs, colours theme.rs.
(() => {
	const MAIN = { x: 70, y: 150, s: 1.55 }; // recorder window, 330 px wide in the app
	const OVERLAY = { x: 984, y: 340, s: 1.6 }; // target overlay card, 320 x 150
	const BAR = { x: 960, y: 812, s: 1.8 }; // recording bar, 40 px tall in the app
	const DISPLAY_TILE = {
		x: MAIN.x + (13 + 74) * MAIN.s,
		y: MAIN.y + (96 + 33) * MAIN.s,
	};
	const START_PILL = {
		x: OVERLAY.x + (16 + 120) * OVERLAY.s,
		y: OVERLAY.y + (86 + 22) * OVERLAY.s,
	};
	const STOP = { x: BAR.x + 42 * BAR.s, y: BAR.y + 20 * BAR.s };
	const CLICK_DISPLAY = 1.0;
	const CLICK_START = 2.3;
	const REC = CLICK_START + 0.25;
	const CLICK_STOP = 5.2;

	function tile(icon, label, x, y, on) {
		return `<div class="rtile${on ? " on" : ""}" style="left:${x}px;top:${y}px">${V.icon(icon, 20, on ? "#fff" : "var(--gray-11)")}<span>${label}</span></div>`;
	}
	function device(icon, label, y, on) {
		return `<div class="rdev" style="top:${y}px">${V.icon(icon, 16, "var(--gray-11)")}<span class="lbl">${label}</span><span class="pill${on ? " on" : ""}">${on ? "On" : "Off"}</span></div>`;
	}

	V.scene({
		id: "record",
		start: 8.2,
		end: 14.95,
		fade: 0.22,
		captions: [[0.3, 6.3, "Record your screen, camera and mic in one go."]],
		build(root) {
			const { el, css, icon } = V;
			const style = el("style", "", root);
			style.textContent = `
.desk{background:radial-gradient(70% 90% at 20% 10%,#312e81 0%,transparent 60%),radial-gradient(60% 80% at 90% 100%,#6b21a8 0%,transparent 60%),linear-gradient(140deg,#0f1029,#17123a 55%,#0c0a1d)}
.menubar{position:absolute;left:0;top:0;right:0;height:30px;background:rgb(20 18 36 / 70%);border-bottom:1px solid rgb(255 255 255 / 6%)}
.deck{position:absolute;left:640px;top:96px;width:1200px;height:715px;border-radius:12px;overflow:hidden;background:#0b0a14;box-shadow:0 30px 80px rgb(0 0 0 / 55%),0 0 0 1px rgb(255 255 255 / 10%)}
.deck .tb{height:40px;display:flex;align-items:center;padding:0 16px;background:#1d1c24;border-bottom:1px solid rgb(255 255 255 / 6%)}
.deck img{position:absolute;left:0;top:40px;width:1200px;height:675px}
.rwin{position:absolute;width:330px;height:396px;border-radius:14px;background:rgb(24 24 27 / 96%);box-shadow:0 30px 80px rgb(0 0 0 / 60%),0 0 0 1px rgb(255 255 255 / 12%);transform-origin:0 0;font-size:14px;color:var(--gray-12)}
.rwin .tb{position:absolute;left:0;right:0;top:0;height:36px;display:flex;align-items:center;padding:0 13px;gap:10px}
.rwin .tb .acts{margin-left:auto;display:flex;gap:12px}
.rwin .hd{position:absolute;left:13px;right:13px;top:40px;display:flex;align-items:center;justify-content:space-between}
.rwin .mark{display:flex;align-items:center;gap:6px;font-size:14px;font-weight:500}
.rwin .modes{display:flex;flex-direction:column;align-items:center;gap:4px}
.rwin .mpill{display:flex;gap:2px;padding:3px;border-radius:999px;background:rgb(255 255 255 / 7%)}
.rwin .mpill span{width:34px;height:28px;border-radius:999px;display:grid;place-items:center}
.rwin .mpill span.on{background:rgb(255 255 255 / 24%);box-shadow:0 1px 3px rgb(0 0 0 / 12%)}
.rwin .mtitle{font-size:9px;line-height:11px;color:var(--gray-11)}
.rtile{position:absolute;width:148px;height:66px;border-radius:10px;background:rgb(255 255 255 / 5%);border:1px solid rgb(255 255 255 / 9%);display:flex;flex-direction:column;align-items:center;justify-content:center;gap:6px;font-size:12px;font-weight:600;color:var(--gray-12)}
.rtile.on{background:#0d2847;border-color:var(--blue-9)}
.rdev{position:absolute;left:13px;width:304px;height:40px;border-radius:10px;background:rgb(255 255 255 / 5%);border:1px solid rgb(255 255 255 / 9%);display:flex;align-items:center;gap:10px;padding:0 6px 0 12px}
.rdev .lbl{flex:1;font-weight:500;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.pill{height:24px;min-width:40px;padding:0 10px;border-radius:999px;display:grid;place-items:center;font-size:11px;font-weight:600;background:rgb(255 255 255 / 8%);color:var(--gray-11)}
.pill.on{background:var(--blue-9);color:#fff}
.dim{position:absolute;inset:0;background:rgb(0 0 0 / 46%)}
.ocard{position:absolute;width:320px;height:150px;transform-origin:0 0;border-radius:16px;background:rgb(28 28 32 / 88%);backdrop-filter:blur(18px);box-shadow:0 20px 60px rgb(0 0 0 / 55%),0 0 0 1px rgb(255 255 255 / 14%)}
.ocard .nm{position:absolute;left:0;right:0;top:22px;display:flex;flex-direction:column;align-items:center;gap:6px;font-size:13px;font-weight:600;color:var(--gray-12)}
.start{position:absolute;left:16px;top:86px;width:288px;height:44px;border-radius:999px;display:flex;color:#fff;background:linear-gradient(90deg,var(--blue-9) 50%,var(--blue-10))}
.start .act{flex:1;display:flex;align-items:center;padding:4px 0 4px 16px}
.start .lb{display:flex;flex-direction:column;margin:0 8px 0 12px;min-width:0}
.start .l1{font-size:15.2px;font-weight:500;line-height:1.25}
.start .l2{font-size:11px;margin-top:-2px;color:rgb(255 255 255 / 90%);white-space:nowrap}
.start .car{display:flex;align-items:center;padding:0 12px 0 10px;border-left:1px solid rgb(255 255 255 / 20%);background:rgb(255 255 255 / 5%);border-radius:0 22px 22px 0}
.rbar{position:absolute;height:40px;transform-origin:0 0;border-radius:16px;background:#141416;box-shadow:0 1px 3px rgb(0 0 0 / 40%),0 0 0 1px rgb(255 255 255 / 12%);display:flex;align-items:center;padding:4px;gap:4px;color:var(--gray-12)}
.rbar .stop{display:flex;align-items:center;gap:4px;padding:4px 6px;border-radius:8px;font-size:14px;font-weight:600;font-variant-numeric:tabular-nums}
.rbar .btn{width:28px;height:32px;display:grid;place-items:center;border-radius:8px}
.rbar .sep{width:1px;height:20px;background:rgb(255 255 255 / 12%);margin:0 2px}
.rbar .grip{width:24px;height:40px;display:grid;place-items:center;margin-right:-4px;border-left:1px solid rgb(255 255 255 / 8%)}
`;
			this.stage = new V.Stage(root, 1920, 1080, "desk");
			const desk = this.stage.page;
			el("div", "menubar", desk);
			const deck = el("div", "deck", desk);
			el(
				"div",
				"tb",
				deck,
				`<span class="lights"><i></i><i></i><i></i></span><span style="margin-left:auto;margin-right:auto;font-size:15px;font-weight:600;color:#c9c9d4;padding-right:60px">Q4 roadmap</span>`,
			);
			this.slides = [0, 26, 57].map((at) => {
				const img = el("img", "", deck);
				img.src = `${V.CAPTURES}slides/roadmap-${at}.png`;
				return img;
			});

			this.win = el("div", "rwin", desk);
			css(this.win, {
				left: MAIN.x,
				top: MAIN.y,
				transform: `scale(${MAIN.s})`,
			});
			this.win.innerHTML = `
<div class="tb"><span class="lights"><i></i><i></i><i></i></span><span class="acts">${icon("image", 16, "var(--gray-11)")}${icon("play-circle", 16, "var(--gray-11)")}${icon("settings", 16, "var(--gray-11)")}</span></div>
<div class="hd"><span class="mark">${V.logo(28)}<span>Cosmoxyn Loom</span></span><span class="modes"><span class="mpill"><span class="on">${icon("film-cut", 16, "var(--gray-12)")}</span><span>${icon("screenshot", 16, "var(--gray-12)")}</span></span><span class="mtitle">Studio Mode</span></span></div>
<div class="tiles"></div>
${device("camera", "MacBook Pro Camera", 248, true)}
${device("microphone", "MacBook Pro Microphone", 296, true)}
${device("volume-x", "No System Audio", 344, false)}`;
			this.tilesOff = el(
				"div",
				"",
				this.win.querySelector(".tiles"),
				tile("screen", "Display", 13, 96, false) +
					tile("window", "Window", 169, 96, false) +
					tile("area", "Area", 13, 170, false) +
					tile("camera", "Camera Only", 169, 170, false),
			);
			this.tilesOn = el(
				"div",
				"",
				this.win.querySelector(".tiles"),
				tile("screen", "Display", 13, 96, true),
			);

			this.dim = el("div", "dim", desk);
			this.card = el("div", "ocard", desk);
			css(this.card, {
				left: OVERLAY.x,
				top: OVERLAY.y,
				transform: `scale(${OVERLAY.s})`,
			});
			this.card.innerHTML = `
<div class="nm">${icon("screen", 22, "var(--gray-12)")}<span>Built-in Retina Display</span></div>
<div class="start"><div class="act">${icon("film-cut", 16, "#fff")}<div class="lb"><span class="l1">Start Recording</span><span class="l2">Studio Mode — Record and edit locally</span></div></div><div class="car">${icon("chevron-down", 14, "#fff")}</div></div>`;

			this.bar = el("div", "rbar", desk);
			css(this.bar, {
				left: BAR.x,
				top: BAR.y,
				transform: `scale(${BAR.s})`,
			});
			this.bar.innerHTML = `
<div class="stop">${icon("stop-circle", 20, "var(--red-9)")}<span class="time">0:00</span></div>
<span class="sep"></span>
<span class="btn">${icon("microphone", 20, "var(--gray-12)")}</span>
<span class="btn">${icon("flag", 20, "var(--gray-12)")}</span>
<span class="btn">${icon("pause-circle", 20, "var(--gray-12)")}</span>
<span class="btn">${icon("restart", 20, "var(--gray-12)")}</span>
<span class="btn">${icon("trash", 20, "var(--gray-12)")}</span>
<span class="btn">${icon("settings", 20, "var(--gray-12)")}</span>
<span class="grip">${icon("more-vertical", 16, "var(--gray-11)")}</span>`;
			this.time = this.bar.querySelector(".time");
			this.cursor = new V.Cursor(root);
		},
		update(t) {
			const { css, show, keys, seg, spring, lerp, around } = V;
			// The recorder is in full while the target is picked; the app hides
			// it once recording starts, and only then does the camera move in.
			const cam = keys(t, [
				[0, { x: 960, y: 540, z: 1.0 }],
				[2.55, { x: 960, y: 540, z: 1.0 }],
				[3.3, { x: 1200, y: 700, z: 1.35 }],
				[5.6, { x: 1200, y: 700, z: 1.38 }, V.ease.linear],
				[6.75, { x: 960, y: 540, z: 1.05 }],
			]);
			this.stage.setCamera(cam);
			show(this.win, 1 - seg(t, CLICK_START + 0.1, CLICK_START + 0.3));

			show(this.tilesOn, seg(t, CLICK_DISPLAY, CLICK_DISPLAY + 0.12));
			const overlay =
				seg(t, CLICK_DISPLAY + 0.1, CLICK_DISPLAY + 0.35) *
				(1 - seg(t, CLICK_START + 0.05, CLICK_START + 0.3));
			show(this.dim, overlay);
			const pop = spring(t - CLICK_DISPLAY - 0.1, 0.5, 0.2);
			css(this.card, {
				transform: `scale(${OVERLAY.s * lerp(0.92, 1, pop)})`,
			});
			show(this.card, overlay);

			const barIn = spring(t - REC, 0.5, 0.2);
			css(this.bar, {
				transform: `translateY(${(1 - barIn) * 30}px) scale(${BAR.s})`,
			});
			const barOpacity =
				t < REC
					? 0
					: t < CLICK_STOP + 0.1
						? Math.min(1, barIn * 1.5)
						: 1 - seg(t, CLICK_STOP + 0.1, CLICK_STOP + 0.35);
			show(this.bar, barOpacity);
			const elapsed = Math.max(0, Math.floor(Math.min(t, CLICK_STOP) - REC));
			const label = `0:${String(elapsed).padStart(2, "0")}`;
			if (this.time.textContent !== label) this.time.textContent = label;
			show(this.slides[0], 1);
			show(this.slides[1], seg(t, 3.4, 3.65));
			show(this.slides[2], seg(t, 4.5, 4.75));

			this.cursor.update(
				t,
				[
					[0, { x: 520, y: 560 }],
					[0.4, { x: 520, y: 560 }],
					[CLICK_DISPLAY - 0.15, DISPLAY_TILE],
					[1.5, { x: DISPLAY_TILE.x + 300, y: DISPLAY_TILE.y + 100 }],
					[CLICK_START - 0.15, START_PILL],
					[CLICK_START + 0.6, { x: START_PILL.x + 160, y: START_PILL.y + 200 }],
					[4.4, { x: STOP.x + 200, y: STOP.y - 110 }],
					[CLICK_STOP - 0.15, STOP],
					[6.75, { x: STOP.x + 120, y: STOP.y + 60 }],
				],
				[CLICK_DISPLAY, CLICK_START, CLICK_STOP],
				(x, y) => this.stage.toFrame(x, y),
				around(t, [
					[0.3, CLICK_START + 0.4],
					[4.4, CLICK_STOP + 0.4],
				]),
			);
		},
	});
})();
