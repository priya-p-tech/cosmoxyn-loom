// Beat 5, the differentiating moment and the longest beat: on the real
// company-only watch page, a teammate clicks a transcript line, the video
// jumps, they comment on that second, a marker shows it on the timeline, and
// a reply arrives. Every pixel of the page is a capture of loom-server.
(() => {
	const CLICK_TAB = 2.6;
	const CLICK_LINE = 4.2;
	const CLICK_BOX = 7.2;
	const TYPE_FROM = 7.5;
	const TYPE_TO = 10.0;
	const CLICK_POST = 10.5;
	const MARKER = 10.7;
	const BEFORE = 13.3;
	const AFTER = 14.1;
	const PANEL_OUT = 15.9;
	const CLICK_COMMENTS = 16.4;
	const REPLY = 17.1;
	const CROP = 1.35;

	V.scene({
		id: "moment",
		start: 32.8,
		end: 55.55,
		fade: 0.35,
		captions: [
			[
				0.3,
				4.3,
				"Not a bare YouTube link: a page where your team talks about it.",
			],
			[4.4, 7.8, "Click a line in the transcript. The video jumps there."],
			[7.9, 10.6, "Comment on the exact second. It’s pinned to <em>1:12</em>."],
			[10.7, 13.25, "A marker shows it on the timeline."],
			[13.3, 15.95, "No more “At which minute?”"],
			[16.1, 22.2, "Replies show up in the same thread."],
		],
		build(root, manifest) {
			const { el, css } = V;
			const names = [
				"watch-open",
				"watch-transcript",
				"watch-jump",
				"watch-focus",
				"watch-typed",
				"watch-posted",
				"watch-comments",
				"watch-reply",
			];
			this.shot = new V.Shot(root, manifest, names);
			this.steps = JSON.parse(manifest.shots.typing.note);
			this.typing = this.steps.map((n) => {
				const img = this.shot.add(
					`type-${String(n).padStart(2, "0")}`,
					this.shot.overlay,
				);
				img.style.zIndex = "30";
				return img;
			});
			this.spotA = el("div", "spot", this.shot.overlay);
			this.spotB = el("div", "spot", this.shot.overlay);
			this.ring = el("div", "spot", this.shot.overlay);

			// Chat vs video, side by side over the slide, above the scrub bar.
			const mine = this.shot.box("watch-comments", "mine");
			const cropW = mine.w * CROP;
			const cropH = mine.h * CROP;
			this.panel = el("div", "abs", root);
			css(this.panel, {
				left: 200,
				top: 28,
				width: 1520,
				height: cropH + 40 + 44 + 26,
				borderRadius: 28,
				background: "rgb(11 10 22 / 88%)",
				backdropFilter: "blur(14px)",
				border: "1.5px solid rgb(255 255 255 / 12%)",
			});
			this.before = el(
				"div",
				"abs",
				root,
				`<div class="tag">In a chat</div><div class="bubble">“At which minute?”</div>`,
			);
			css(this.before, { left: 260, top: 48 });
			this.after = el(
				"div",
				"abs",
				root,
				`<div class="tag now">On the video</div>`,
			);
			css(this.after, { left: 1640 - cropW, top: 48 });
			const crop = el("div", "crop", this.after);
			css(crop, { width: cropW, height: cropH });
			const img = el("img", "", crop);
			img.src = `${V.CAPTURES}watch-comments.png`;
			css(img, {
				position: "absolute",
				width: 1440 * CROP,
				left: -mine.x * CROP,
				top: -mine.y * CROP,
			});
			this.flash = el("div", "abs", root);
			css(this.flash, {
				left: 800,
				top: -500,
				width: 1200,
				height: 1000,
				borderRadius: "50%",
				background:
					"radial-gradient(closest-side, rgb(103 232 249 / 45%), rgb(240 171 252 / 22%) 50%, transparent 75%)",
			});
			const style = el("style", "", root);
			style.textContent = `
.tag{display:inline-block;margin-bottom:14px;padding:6px 16px;border-radius:999px;font-size:26px;font-weight:800;letter-spacing:.06em;text-transform:uppercase;background:rgb(255 255 255 / 12%);color:#d4d4dc}
.tag.now{background:linear-gradient(90deg,#67e8f9,#f0abfc);color:#0b0a16}
.bubble{padding:20px 30px;border-radius:24px 24px 24px 6px;background:#2a2a33;border:2px solid rgb(255 255 255 / 14%);font-size:44px;font-weight:600;color:#d4d4dc;box-shadow:0 18px 50px rgb(0 0 0 / 50%)}
.crop{position:relative;overflow:hidden;border-radius:18px;background:#1b1b20;box-shadow:0 0 0 3px #67e8f9,0 0 40px rgb(103 232 249 / 40%),0 24px 60px rgb(0 0 0 / 60%)}
`;
			this.cursor = new V.Cursor(root);
		},
		update(t) {
			const { keys, css, show, seg, ease, spring, lerp, around } = V;
			const shot = this.shot;
			shot.states(
				t,
				[
					[0, "watch-open"],
					[CLICK_TAB, "watch-transcript"],
					[CLICK_LINE + 0.05, "watch-jump"],
					[CLICK_BOX, "watch-focus"],
					[TYPE_TO + 0.2, "watch-typed"],
					[CLICK_POST + 0.1, "watch-posted"],
					[CLICK_COMMENTS, "watch-comments"],
					[REPLY, "watch-reply"],
				],
				0.16,
			);

			// The comment at about 3x typing speed, in two-letter steps.
			const typed = Math.floor(lerp(0, 47, seg(t, TYPE_FROM, TYPE_TO)));
			let current = -1;
			this.steps.forEach((n, i) => {
				if (n <= typed) current = i;
			});
			const typingOn = t >= TYPE_FROM && t < TYPE_TO + 0.3;
			this.typing.forEach((img, i) => {
				show(img, typingOn && i === current ? 1 : 0);
			});

			const B = (name, key) => shot.box(name, key);
			const C = (name, key, fx, fy) => shot.center(name, key, fx, fy);
			const marker = B("watch-posted", "marker");
			// The transcript panel in full, 40 page px inside the right edge (z = 1),
			// and the title in frame.
			const panelView = { x: 720, y: 430, z: 1.0 };
			const markerView = { x: 379, y: marker.y - 100 / 2.53, z: 1.9 };
			const replyView = { x: 960, y: 560, z: 1.5 };
			const cam = keys(t, [
				[0, { x: 720, y: 405, z: 1.0 }],
				[1.7, { x: 720, y: 405, z: 1.0 }],
				[2.4, panelView],
				[CLICK_BOX - 0.4, { ...panelView, z: 1.02 }, ease.linear],
				[CLICK_BOX + 0.3, { x: 520, y: 760, z: 1.45 }],
				[CLICK_POST, { x: 520, y: 760, z: 1.47 }, ease.linear],
				[MARKER + 0.3, markerView],
				[PANEL_OUT, { ...markerView, z: 1.93 }, ease.linear],
				[CLICK_COMMENTS - 0.2, panelView],
				[REPLY + 0.6, replyView],
				[22.4, { ...replyView, z: 1.54 }, ease.linear],
			]);
			shot.setCamera(cam);

			// Rings sit 6 px off what they point at.
			const ring = (node, b, o, radius = 12) => {
				css(node, {
					left: b.x - 9,
					top: b.y - 9,
					width: b.w + 18,
					height: b.h + 18,
					borderRadius: radius,
				});
				show(node, o);
			};
			const jump =
				ease.out(seg(t, CLICK_LINE + 0.3, CLICK_LINE + 0.6)) *
				(1 - seg(t, CLICK_BOX - 0.5, CLICK_BOX - 0.2));
			const jumpTime =
				ease.out(seg(t, CLICK_LINE + 0.8, CLICK_LINE + 1.1)) *
				(1 - seg(t, CLICK_BOX - 0.5, CLICK_BOX - 0.2));
			if (t < REPLY - 0.3) {
				ring(this.spotA, B("watch-jump", "line"), jump);
				ring(this.spotB, B("watch-jump", "playerTime"), jumpTime, 10);
			} else {
				const r =
					ease.out(seg(t, REPLY + 0.6, REPLY + 0.9)) * (1 - seg(t, 21.6, 22.0));
				ring(this.spotA, B("watch-reply", "reply"), r);
				ring(this.spotB, B("watch-reply", "mineTime"), r, 10);
			}
			// The new marker, alone first.
			const pulse = 1 + 0.2 * Math.sin(Math.max(0, t - MARKER) * 6);
			const mk = {
				x: marker.x + marker.w / 2 - 7 * pulse,
				y: marker.y + marker.h / 2 - 7 * pulse,
				w: 14 * pulse,
				h: 14 * pulse,
			};
			ring(
				this.ring,
				mk,
				ease.out(seg(t, MARKER, MARKER + 0.3)) *
					(1 - seg(t, PANEL_OUT, PANEL_OUT + 0.3)),
				999,
			);

			// Chat vs video: the chat line lands first, the comment 0.8 s later
			// with a spring and a flash.
			const out = 1 - ease.in(seg(t, PANEL_OUT - 0.2, PANEL_OUT + 0.1));
			show(this.panel, seg(t, BEFORE - 0.15, BEFORE + 0.1) * out);
			const b = spring(t - BEFORE, 0.5, 0.2);
			css(this.before, {
				transform: `translateX(${(1 - b) * -50}px)`,
				filter: `grayscale(1) brightness(${lerp(1, 0.75, seg(t, AFTER, AFTER + 0.3))})`,
			});
			show(this.before, Math.min(1, b * 1.5) * out);
			const a = spring(t - AFTER, 0.6, 0.38);
			css(this.after, {
				transform: `translateY(${(1 - a) * 30}px) scale(${lerp(0.75, 1, a)})`,
				transformOrigin: "50% 0",
			});
			show(this.after, seg(t, AFTER, AFTER + 0.12) * out);
			show(
				this.flash,
				seg(t, AFTER, AFTER + 0.06) * (1 - seg(t, AFTER + 0.06, AFTER + 0.3)),
			);

			this.cursor.update(
				t,
				[
					[0, { x: 1150, y: 300 }],
					[1.9, { x: 1150, y: 300 }],
					[CLICK_TAB - 0.15, C("watch-open", "tabTranscript")],
					[3.3, { x: 1250, y: 420 }],
					[CLICK_LINE - 0.15, C("watch-transcript", "line", 0.35, 0.5)],
					[5.0, { x: 1180, y: 640 }],
					[6.6, { x: 900, y: 760 }],
					[CLICK_BOX - 0.15, C("watch-jump", "composerInput", 0.32, 0.4)],
					[TYPE_TO, { x: 700, y: 860 }],
					[CLICK_POST - 0.15, C("watch-typed", "composerSubmit")],
					[11.2, { x: 860, y: 860 }],
					[15.8, { x: 1050, y: 300 }],
					[CLICK_COMMENTS - 0.15, C("watch-posted", "tabComments")],
					[17.2, { x: 1000, y: 330 }],
				],
				[CLICK_TAB, CLICK_LINE, CLICK_BOX, CLICK_POST, CLICK_COMMENTS],
				(x, y) => shot.toFrame(x, y),
				around(t, [
					[1.9, CLICK_LINE + 0.5],
					[6.6, CLICK_BOX + 0.3],
					[TYPE_TO - 0.1, CLICK_POST + 0.4],
					[15.8, CLICK_COMMENTS + 0.5],
				]),
			);
		},
	});
})();
