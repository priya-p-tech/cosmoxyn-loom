// Beat 3: Export -> YouTube -> Share to YouTube, the share progress and
// Copy link. An HTML mock of the editor's Export screen: strings from
// en.toml (editor.export.*, loom.share.*), layout from editor_export.rs
// (header, preview pane, 340 px sidebar, CTA, the progress overlay with an
// 80 px ring), colours from EditorPalette::dark, icons from the app.
(() => {
	const W = 1440;
	const H = 810;
	const SIDE_X = 1100;
	const YT = { x: 1371, y: 102 };
	const CTA = { x: 1270, y: 772 };
	const DEST_BOX = { x: 1116, y: 58, w: 308, h: 62 };
	const CTA_BOX = { x: 1116, y: 752, w: 308, h: 40 };
	const CLICK_YT = 1.3;
	const SHOT_CTA = 2.6;
	const CLICK_SHARE = 4.2;
	const T_UPLOAD = 7.6;
	const T_DONE = 10.6;
	const CLICK_COPY = 11.6;
	let copyBtn = { x: 640, y: 520 };

	function segmented(options, active, extra = "") {
		return `<div class="seg" ${extra}>${options
			.map(
				([label, icon], i) =>
					`<span class="${i === active ? "on" : ""}" data-i="${i}">${icon ? V.icon(icon, 14, "currentColor") : ""}${label}</span>`,
			)
			.join("")}</div>`;
	}
	function section(name, icon, control) {
		return `<div class="sec"><div class="sh">${V.icon(icon, 14, "var(--ed-text-2)")}<span>${name}</span></div>${control}</div>`;
	}

	V.scene({
		id: "export",
		start: 14.6,
		end: 28.75,
		fade: 0.35,
		captions: [
			[0.15, 2.6, "Export it, and pick YouTube as the destination."],
			[2.7, 5.6, "Then click Share to YouTube. That’s the only step."],
			[5.7, 8.2, "First the transcript is made on your computer."],
			[
				8.3,
				11.3,
				"It uploads to your own YouTube channel as an unlisted video.",
			],
			[11.4, 13.75, "Copy the watch link, then paste it anywhere."],
		],
		build(root) {
			const { el, icon } = V;
			const style = el("style", "", root);
			style.textContent = `
.ex{background:var(--ed-window);color:var(--ed-text-1);font-size:13px}
.ex .hdr{position:absolute;left:0;top:0;width:${W}px;height:44px;display:flex;align-items:center;padding:0 16px;border-bottom:1px solid var(--ed-line)}
.ex .back{margin-left:20px;height:28px;display:flex;align-items:center;gap:6px;padding:0 10px 0 8px;border-radius:8px;font-size:12px;font-weight:500;color:var(--ed-text-2)}
.ex .ttl{position:absolute;left:0;right:0;text-align:center;font-size:13px;font-weight:500;pointer-events:none}
.ex .pane{position:absolute;left:0;top:44px;width:${SIDE_X}px;height:${H - 44}px;background:var(--ed-stage)}
.ex .plabel{position:absolute;left:32px;top:20px;font-size:12px;font-weight:500;color:var(--ed-text-2)}
.ex .prev{position:absolute;left:66px;top:46px;width:968px;height:545px;border-radius:10px;overflow:hidden;box-shadow:0 12px 40px rgb(0 0 0 / 50%),0 0 0 1px var(--ed-line-strong)}
.ex .prev img{width:100%;height:100%;display:block}
.ex .stats{position:absolute;left:66px;top:614px;display:flex;gap:44px}
.ex .stat{display:flex;flex-direction:column;gap:3px}
.ex .stat b{font-size:11px;font-weight:500;color:var(--ed-text-2)}
.ex .stat span{font-size:13px;font-weight:500}
.ex .side{position:absolute;left:${SIDE_X}px;top:44px;width:${W - SIDE_X}px;height:${H - 44}px;background:var(--ed-card);border-left:1px solid var(--ed-line)}
.ex .sec{padding:16px 16px 4px}
.ex .sh{display:flex;align-items:center;gap:8px;font-size:12px;font-weight:500;color:var(--ed-text-2);margin-bottom:8px}
.ex .seg{display:flex;gap:2px;padding:2px;border-radius:9px;background:var(--ed-ctl)}
.ex .seg > span{flex:1;height:28px;display:flex;align-items:center;justify-content:center;gap:6px;border-radius:7px;font-size:12px;font-weight:500;color:var(--ed-text-2)}
.ex .seg > span.on{background:var(--ed-ctl-active);color:var(--ed-text-1);box-shadow:0 1px 2px rgb(0 0 0 / 40%)}
.ex .foot{position:absolute;left:0;right:0;bottom:0;padding:12px 16px 16px;border-top:1px solid var(--ed-line)}
.ex .cta{height:40px;border-radius:10px;display:flex;align-items:center;justify-content:center;gap:8px;font-size:13px;font-weight:500;color:#fff;background:var(--ed-accent);box-shadow:inset 0 1px 0 rgb(255 255 255 / 18%)}
.ex .ov{position:absolute;left:0;top:44px;width:${W}px;height:${H - 44}px;background:rgb(19 19 21 / 80%);backdrop-filter:blur(14px);display:flex;flex-direction:column;align-items:center;justify-content:center;gap:16px}
.ex .ring{position:relative;width:80px;height:80px}
.ex .ring svg{position:absolute;inset:0}
.ex .ring .pct{position:absolute;inset:0;display:grid;place-items:center;font-size:14px;font-weight:500;font-variant-numeric:tabular-nums}
.ex .heads{display:flex;flex-direction:column;align-items:center;gap:4px}
.ex .h1{font-size:16px;font-weight:500}
.ex .h2{font-size:12px;color:var(--ed-text-2);font-variant-numeric:tabular-nums}
.ex .row{display:flex;gap:8px}
.ex .btn{height:32px;padding:0 12px;border-radius:8px;display:flex;align-items:center;gap:6px;font-size:13px;font-weight:500;background:var(--ed-ctl);color:var(--ed-text-1)}
.ex .btn.primary{background:var(--ed-accent);color:#fff}
.ex .note{max-width:320px;text-align:center;font-size:12px;color:var(--ed-text-2)}
`;
			this.stage = new V.Stage(root, W, H, "ex");
			const page = this.stage.page;
			page.innerHTML = `
<div class="hdr"><span class="lights"><i></i><i></i><i></i></span><span class="back">${icon("move-left", 14, "var(--ed-text-2)")}Back to editor</span><span class="ttl">Export</span></div>
<div class="pane"><span class="plabel">Preview</span><div class="prev"><img src="${V.CAPTURES}slides/roadmap-0.png"></div>
<div class="stats"><div class="stat"><b>Duration</b><span>5:04</span></div><div class="stat"><b>Output</b><span>1920×1080 · 30 fps</span></div></div></div>
<div class="side">
${section(
	"Destination",
	"upload-arrow",
	`<div class="dest">${segmented(
		[
			["File", "folder"],
			["Clipboard", "copy"],
			["YouTube", "link"],
		],
		0,
	)}</div>`,
)}
${section("Format", "video", segmented([["MP4"], ["GIF"]], 0))}
${section("Resolution", "monitor-outline", segmented([["720p"], ["1080p"], ["4K"]], 1))}
${section("Frame rate", "gauge", segmented([["30 FPS"], ["60 FPS"]], 0))}
${section("Quality", "gem", segmented([["Potato"], ["Web"], ["Social"], ["Maximum"]], 3))}
<div class="foot"><div class="cta"><span class="cta-file" style="display:flex;align-items:center;gap:8px">${icon("folder", 16, "#fff")}Export to File</span><span class="cta-yt" style="display:none;align-items:center;gap:8px">${icon("link", 16, "#fff")}Share to YouTube</span></div></div>
</div>
<div class="ov">
<div class="ring"><svg viewBox="0 0 80 80"><circle cx="40" cy="40" r="37" fill="none" stroke="rgb(255 255 255 / 13%)" stroke-width="6"/><circle class="arc" cx="40" cy="40" r="37" fill="none" stroke="var(--ed-accent)" stroke-width="6" stroke-linecap="round" transform="rotate(-90 40 40)" stroke-dasharray="232.5" stroke-dashoffset="232.5"/></svg><span class="pct"></span></div>
<div class="heads"><span class="h1"></span><span class="h2"></span></div>
<div class="row r-busy"><span class="btn">Cancel</span></div>
<div class="row r-up"><span class="btn b-cancel-up">Cancel upload</span><span class="btn">Back to editor</span></div>
<div class="note n-up">The upload keeps going if you close this.</div>
<div class="row r-done"><span class="btn b-copy"><span class="c0" style="display:flex;align-items:center;gap:6px">${icon("copy", 16, "var(--ed-text-1)")}Copy link</span><span class="c1" style="display:none;align-items:center;gap:6px">${icon("check", 16, "var(--ed-text-1)")}Link copied</span></span><span class="btn primary">${icon("link", 16, "#fff")}Open link</span><span class="btn">Back to editor</span></div>
</div>`;
			const q = (s) => page.querySelector(s);
			this.destOn = [...q(".dest .seg").children];
			this.ctaFile = q(".cta-file");
			this.ctaYt = q(".cta-yt");
			this.cta = q(".cta");
			this.ov = q(".ov");
			this.arc = q(".arc");
			this.pct = q(".pct");
			this.h1 = q(".h1");
			this.h2 = q(".h2");
			this.rBusy = q(".r-busy");
			this.rUp = q(".r-up");
			this.bCancelUp = q(".b-cancel-up");
			this.nUp = q(".n-up");
			this.rDone = q(".r-done");
			this.c0 = q(".c0");
			this.c1 = q(".c1");
			// Copy link sits left of Open link and Back to editor in a centred row:
			// 98 + 8 + 101 + 8 + 116 = 331 px wide, centred at x 720.
			copyBtn = { x: 720 - 331 / 2 + 49, y: 44 + (H - 44) / 2 + 74 };
			this.focus = new V.Focus(page);
			this.cursor = new V.Cursor(root);
		},
		update(t) {
			const { show, keys, seg, ease, around } = V;
			const cam = keys(t, [
				[0, { x: 1100, y: 330, z: 1.3 }],
				[0.6, { x: 1080, y: 175, z: 2.0 }],
				[SHOT_CTA, { x: 1080, y: 175, z: 2.0 }, ease.linear],
				[SHOT_CTA + 0.55, { x: 1080, y: 685, z: 2.0 }],
				[CLICK_SHARE + 0.15, { x: 1080, y: 685, z: 2.0 }],
				[CLICK_SHARE + 0.9, { x: 720, y: 440, z: 1.6 }],
				[13.8, { x: 720, y: 440, z: 1.7 }, ease.linear],
			]);
			this.stage.setCamera(cam);

			// Point at Destination, then at the button; the rest is dimmed and
			// blurred so only the control being used reads.
			const onCta = t >= SHOT_CTA + 0.2;
			const focusOn =
				seg(t, 0.3, 0.6) * (1 - seg(t, CLICK_SHARE + 0.1, CLICK_SHARE + 0.4));
			this.focus.update(onCta ? CTA_BOX : DEST_BOX, focusOn, W, H, 10);

			const yt = t >= CLICK_YT;
			this.destOn.forEach((node, i) => {
				node.classList.toggle("on", yt ? i === 2 : i === 0);
			});
			this.ctaFile.style.display = yt ? "none" : "flex";
			this.ctaYt.style.display = yt ? "flex" : "none";
			this.cta.style.filter =
				t >= CLICK_SHARE - 0.08 && t < CLICK_SHARE + 0.1
					? "brightness(1.25)"
					: "none";

			// Share progress (ExportPhase + SharePhase in editor_export.rs):
			// Transcribing…, then Creating shareable link with the ring, then
			// Upload complete.
			show(this.ov, seg(t, CLICK_SHARE + 0.1, CLICK_SHARE + 0.3));
			let heading = "";
			let sub = "";
			let fraction = null;
			if (t < T_UPLOAD) heading = "Transcribing…";
			else if (t < T_DONE) {
				fraction = ease.inOut(seg(t, T_UPLOAD, T_DONE - 0.1));
				heading = "Creating shareable link";
			} else {
				fraction = 1;
				heading = "Upload complete";
				sub = "Your video has been uploaded successfully";
			}
			if (this.h1.textContent !== heading) this.h1.textContent = heading;
			if (this.h2.textContent !== sub) this.h2.textContent = sub;
			this.h2.style.display = sub ? "block" : "none";
			const C = 232.5;
			if (fraction === null) {
				this.arc.setAttribute("stroke-dasharray", `${C * 0.25} ${C}`);
				this.arc.setAttribute("stroke-dashoffset", "0");
				this.arc.setAttribute("transform", `rotate(${-90 + t * 300} 40 40)`);
				this.pct.textContent = "";
			} else {
				this.arc.setAttribute("stroke-dasharray", `${C}`);
				this.arc.setAttribute("stroke-dashoffset", String(C * (1 - fraction)));
				this.arc.setAttribute("transform", "rotate(-90 40 40)");
				const label = `${Math.floor(fraction * 100)}%`;
				if (this.pct.textContent !== label) this.pct.textContent = label;
			}
			const phase = t < T_UPLOAD ? "busy" : t < T_DONE ? "up" : "done";
			this.rBusy.style.display = phase === "busy" ? "flex" : "none";
			this.rUp.style.display = phase === "up" ? "flex" : "none";
			this.bCancelUp.style.display = "flex";
			this.nUp.style.display = phase === "up" ? "block" : "none";
			this.rDone.style.display = phase === "done" ? "flex" : "none";
			const copied = t >= CLICK_COPY;
			this.c0.style.display = copied ? "none" : "flex";
			this.c1.style.display = copied ? "flex" : "none";

			const page = this.stage.page;
			const ytPos = V.centerIn(this.destOn[2], page) ?? YT;
			const ctaPos = V.centerIn(this.cta, page) ?? CTA;
			const copyPos =
				V.centerIn(this.rDone.querySelector(".b-copy"), page) ?? copyBtn;
			this.cursor.update(
				t,
				[
					[0, { x: ytPos.x - 150, y: ytPos.y + 120 }],
					[0.7, { x: ytPos.x - 150, y: ytPos.y + 120 }],
					[CLICK_YT - 0.15, ytPos],
					[SHOT_CTA + 0.6, { x: ctaPos.x - 120, y: ctaPos.y - 110 }],
					[CLICK_SHARE - 0.15, ctaPos],
					[11.0, { x: copyPos.x + 140, y: copyPos.y + 90 }],
					[CLICK_COPY - 0.15, copyPos],
					[13.8, { x: copyPos.x + 60, y: copyPos.y + 70 }],
				],
				[CLICK_YT, CLICK_SHARE, CLICK_COPY],
				(x, y) => this.stage.toFrame(x, y),
				around(t, [
					[0.6, CLICK_YT + 0.3],
					[SHOT_CTA + 0.6, CLICK_SHARE + 0.4],
					[11.0, CLICK_COPY + 0.6],
				]),
			);
		},
	});
})();
