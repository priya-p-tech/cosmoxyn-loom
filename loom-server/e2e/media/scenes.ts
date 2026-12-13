export type SlideSpec =
	| { kind: "title"; eyebrow: string; title: string; subtitle: string }
	| {
			kind: "cards";
			title: string;
			cards: { label: string; text: string }[];
			active: number;
	  }
	| { kind: "timeline" }
	| {
			kind: "list";
			eyebrow: string;
			title: string;
			items: { text: string; done: boolean }[];
			warn?: boolean;
	  }
	| { kind: "app"; variant: "youtube" | "export" }
	| { kind: "code" }
	| { kind: "chart" }
	| { kind: "quotes" }
	| { kind: "wireframe" };

export const TAGLINE = "Record. Share to YouTube. Talk about it in context.";

const FONT = `-apple-system, BlinkMacSystemFont, "SF Pro Display", "Segoe UI", system-ui, sans-serif`;
const MONO = `"SF Mono", ui-monospace, Menlo, Consolas, monospace`;

const GRADIENTS = [
	"radial-gradient(120% 140% at 0% 0%, #4c1d95 0%, #1e1b4b 55%, #0b0a1f 100%)",
	"radial-gradient(120% 140% at 100% 0%, #0e7490 0%, #1e1b4b 55%, #0b0a1f 100%)",
	"radial-gradient(120% 140% at 0% 100%, #a21caf 0%, #3b0764 50%, #0f0a1f 100%)",
	"radial-gradient(120% 140% at 100% 100%, #4338ca 0%, #1e1b4b 55%, #09091a 100%)",
	"linear-gradient(135deg, #1e1b4b 0%, #5b21b6 60%, #c026d3 130%)",
	"radial-gradient(120% 140% at 50% 0%, #155e75 0%, #172554 55%, #0a0a1a 100%)",
];

let logoCount = 0;

export function logoSvg(source: string): string {
	logoCount += 1;
	const suffix = `l${logoCount}`;
	return source
		.replace(/<\?xml[^>]*>/, "")
		.replaceAll('id="bg"', `id="bg-${suffix}"`)
		.replaceAll("url(#bg)", `url(#bg-${suffix})`)
		.replaceAll('id="right"', `id="right-${suffix}"`)
		.replaceAll("url(#right)", `url(#right-${suffix})`);
}

function esc(value: string): string {
	return value
		.replaceAll("&", "&amp;")
		.replaceAll("<", "&lt;")
		.replaceAll(">", "&gt;")
		.replaceAll('"', "&quot;");
}

function waves(opacity: number, width = 1280, height = 720): string {
	const top = height * 0.22;
	const bottom = height * 0.78;
	const mid = width / 2;
	const a = `M-40 ${bottom} C ${width * 0.25} ${bottom}, ${width * 0.23} ${top}, ${mid} ${top} C ${width * 0.77} ${top}, ${width * 0.75} ${bottom}, ${width + 40} ${bottom}`;
	const b = `M-40 ${top} C ${width * 0.25} ${top}, ${width * 0.23} ${bottom}, ${mid} ${bottom} C ${width * 0.77} ${bottom}, ${width * 0.75} ${top}, ${width + 40} ${top}`;
	return `<svg class="waves" style="opacity:${opacity}" viewBox="0 0 ${width} ${height}" preserveAspectRatio="none" aria-hidden="true"><path d="${a}" stroke="#67E8F9" stroke-width="10" fill="none" stroke-linecap="round"/><path d="${b}" stroke="#F0ABFC" stroke-width="10" fill="none" stroke-linecap="round"/></svg>`;
}

const BASE_CSS = `*{box-sizing:border-box;margin:0;padding:0}
html,body{overflow:hidden}
body{font-family:${FONT};color:#f5f3ff;-webkit-font-smoothing:antialiased;position:relative}
.waves{position:absolute;inset:0;width:100%;height:100%;pointer-events:none}`;

const SLIDE_CSS = `${BASE_CSS}
html,body{width:1280px;height:720px}
.content{position:absolute;inset:80px 88px 120px}
.mark{position:absolute;right:30px;top:22px;width:50px;height:50px;opacity:.92}
.mark svg{width:100%;height:100%}
.eyebrow{display:inline-block;align-self:flex-start;font-size:24px;font-weight:650;letter-spacing:.08em;text-transform:uppercase;color:#a5f3fc;background:rgb(103 232 249/.12);border:1.5px solid rgb(103 232 249/.4);padding:8px 20px;border-radius:999px}
h1{font-size:112px;line-height:1;font-weight:800;letter-spacing:-.035em}
h2{font-size:66px;line-height:1.05;font-weight:780;letter-spacing:-.025em}
.sub{font-size:38px;line-height:1.3;color:rgb(255 255 255/.78)}
.stack{display:flex;flex-direction:column;gap:30px;justify-content:center;height:100%}
.cards{display:flex;gap:30px;margin-top:54px}
.card{flex:1;height:330px;padding:38px 36px;border-radius:26px;background:rgb(255 255 255/.06);border:2px solid rgb(255 255 255/.12);opacity:.5;display:flex;flex-direction:column;gap:16px}
.card.on{opacity:1;background:rgb(255 255 255/.13);border-color:#67e8f9;box-shadow:0 0 0 6px rgb(103 232 249/.15),0 24px 60px rgb(0 0 0/.35)}
.card .n{font:700 28px ${MONO};color:#67e8f9}
.card .l{font-size:44px;font-weight:750;letter-spacing:-.02em}
.card .t{font-size:28px;line-height:1.35;color:rgb(255 255 255/.75)}
.list{list-style:none;display:flex;flex-direction:column;gap:26px;margin-top:46px}
.list li{display:flex;align-items:center;gap:24px;font-size:40px;font-weight:550}
.tick{flex:none;width:48px;height:48px;border-radius:50%;border:3px solid rgb(255 255 255/.4);display:grid;place-items:center;font-size:28px;font-weight:800}
.tick.done{background:#67e8f9;border-color:#67e8f9;color:#0b0a1f}
.tick.warn{border-color:#fbbf24;color:#fbbf24;border-radius:12px}
.list li.todo{color:rgb(255 255 255/.7)}
.tl{margin-top:44px;display:grid;grid-template-columns:300px 1fr;row-gap:14px;font-size:28px;font-weight:600}
.tl .months{display:grid;grid-template-columns:repeat(3,1fr);font-size:26px;color:rgb(255 255 255/.55);border-bottom:2px solid rgb(255 255 255/.15);padding-bottom:10px}
.tl .track{position:relative;height:44px;background:repeating-linear-gradient(90deg,transparent 0 calc(33.333% - 2px),rgb(255 255 255/.1) calc(33.333% - 2px) 33.333%)}
.tl .bar{position:absolute;top:4px;bottom:4px;border-radius:999px}
.tl .label{align-self:center;color:rgb(255 255 255/.88)}
.win{position:absolute;left:110px;right:110px;top:64px;bottom:64px;border-radius:22px;background:#17161f;border:1.5px solid rgb(255 255 255/.14);box-shadow:0 40px 90px rgb(0 0 0/.5);overflow:hidden;display:flex;flex-direction:column}
.bar-top{height:54px;display:flex;align-items:center;gap:10px;padding:0 22px;background:#1f1d2a;border-bottom:1.5px solid rgb(255 255 255/.08);font-size:22px;font-weight:600;color:rgb(255 255 255/.7)}
.dot{width:15px;height:15px;border-radius:50%;background:rgb(255 255 255/.22)}
.bar-top .name{margin-left:16px}
.win-body{flex:1;display:flex;min-height:0}
.side{width:250px;padding:22px 16px;background:#1a1924;border-right:1.5px solid rgb(255 255 255/.07);display:flex;flex-direction:column;gap:8px;font-size:24px;color:rgb(255 255 255/.66)}
.side div{padding:10px 16px;border-radius:10px}
.side .on{background:rgb(139 133 255/.2);color:#fff;font-weight:650}
.main{flex:1;padding:34px 40px;display:flex;flex-direction:column;gap:22px}
.main h3{font-size:38px;font-weight:750}
.panel{background:#211f2d;border:1.5px solid rgb(255 255 255/.08);border-radius:16px;padding:22px 26px;display:flex;align-items:center;gap:18px;font-size:26px}
.av{width:54px;height:54px;border-radius:50%;background:linear-gradient(135deg,#8b85ff,#c026d3);display:grid;place-items:center;font-weight:750;font-size:22px;color:#fff;flex:none}
.badge{margin-left:auto;font-size:21px;font-weight:700;padding:7px 16px;border-radius:999px;background:rgb(74 222 128/.15);color:#86efac}
.pill{font-size:22px;font-weight:650;padding:8px 18px;border-radius:999px;background:rgb(139 133 255/.22);color:#c7c4ff;margin-left:auto}
.muted{color:rgb(255 255 255/.6)}
.progress{height:22px;border-radius:999px;background:rgb(255 255 255/.1);overflow:hidden;flex:1}
.progress i{display:block;height:100%;border-radius:999px;background:linear-gradient(90deg,#8b85ff,#67e8f9)}
.log{font:22px/1.6 ${MONO};background:#0e0d14;border-radius:14px;padding:18px 22px;color:rgb(255 255 255/.7)}
.log .w{color:#fbbf24}
.code{font:26px/1.62 ${MONO};padding:26px 30px;color:#e4e4ee;white-space:pre}
.code .ln{display:inline-block;width:44px;color:rgb(255 255 255/.28)}
.k{color:#c4b5fd}.s{color:#86efac}.f{color:#67e8f9}.c{color:rgb(255 255 255/.38)}.n2{color:#f0abfc}
.kpis{display:flex;gap:24px;margin-top:34px}
.kpi{flex:1;background:rgb(255 255 255/.07);border:1.5px solid rgb(255 255 255/.12);border-radius:20px;padding:22px 26px}
.kpi b{display:block;font-size:56px;font-weight:800;letter-spacing:-.02em}
.kpi span{font-size:24px;color:rgb(255 255 255/.65)}
.kpi em{font-style:normal;color:#86efac;font-weight:700;margin-left:8px}
.bars{display:flex;align-items:flex-end;gap:22px;height:190px;margin-top:30px;padding:0 6px;border-bottom:2px solid rgb(255 255 255/.15)}
.bars i{flex:1;border-radius:10px 10px 0 0;background:linear-gradient(180deg,#67e8f9,#8b85ff)}
.quotes{display:flex;gap:26px;margin-top:46px}
.quote{flex:1;padding:34px;border-radius:24px;background:rgb(255 255 255/.08);border:1.5px solid rgb(255 255 255/.12);font-size:32px;line-height:1.35;font-weight:600;display:flex;flex-direction:column;justify-content:space-between;height:330px}
.quote small{font-size:24px;font-weight:600;color:#a5f3fc}
.wf{position:absolute;inset:60px 80px 110px;border-radius:22px;background:#f4f2ff;background-image:radial-gradient(#d9d5f5 2px,transparent 2px);background-size:28px 28px;overflow:hidden}
.wf .b{position:absolute;border:3px solid #4c4a6e;border-radius:12px;background:#fff}
.wf .fill{background:#e8e5ff}
.wf .ln2{position:absolute;height:12px;border-radius:6px;background:#c9c5ea}
.note{position:absolute;padding:16px 20px;font-size:24px;line-height:1.3;font-weight:650;color:#2b2140;border-radius:6px;box-shadow:0 10px 24px rgb(40 20 80/.25);width:240px}`;

function slideBody(spec: SlideSpec): string {
	switch (spec.kind) {
		case "title":
			return `<div class="content stack"><span class="eyebrow">${esc(spec.eyebrow)}</span><h1>${esc(spec.title)}</h1><p class="sub">${esc(spec.subtitle)}</p></div>`;
		case "cards":
			return `<div class="content"><h2>${esc(spec.title)}</h2><div class="cards">${spec.cards
				.map(
					(card, index) =>
						`<div class="card${index === spec.active ? " on" : ""}"><span class="n">0${index + 1}</span><span class="l">${esc(card.label)}</span><span class="t">${esc(card.text)}</span></div>`,
				)
				.join("")}</div></div>`;
		case "timeline": {
			const rows: [string, number, number, string][] = [
				["Resumable uploads", 2, 31, "#67e8f9"],
				["Upload queue", 12, 46, "#67e8f9"],
				["Search filters", 35, 64, "#8b85ff"],
				["Offline beta (flag)", 40, 86, "#f0abfc"],
				["Windows performance", 67, 94, "#a78bfa"],
				["0.2 release", 90, 98, "#fbbf24"],
			];
			return `<div class="content"><h2>Q4 timeline</h2><div class="tl"><span></span><div class="months"><span>October</span><span>November</span><span>December</span></div>${rows
				.map(
					([label, from, to, color]) =>
						`<span class="label">${esc(label)}</span><div class="track"><i class="bar" style="left:${from}%;width:${to - from}%;background:${color}"></i></div>`,
				)
				.join("")}</div></div>`;
		}
		case "list":
			return `<div class="content"><span class="eyebrow">${esc(spec.eyebrow)}</span><h2 style="margin-top:22px">${esc(spec.title)}</h2><ul class="list">${spec.items
				.map((item) => {
					const tick = spec.warn
						? `<span class="tick warn">!</span>`
						: `<span class="tick${item.done ? " done" : ""}">${item.done ? "✓" : ""}</span>`;
					return `<li class="${item.done || spec.warn ? "" : "todo"}">${tick}${esc(item.text)}</li>`;
				})
				.join("")}</ul></div>`;
		case "app":
			return spec.variant === "youtube"
				? `<div class="win"><div class="bar-top"><i class="dot"></i><i class="dot"></i><i class="dot"></i><span class="name">Settings</span></div><div class="win-body"><div class="side"><div>General</div><div>Recordings</div><div class="on">YouTube</div><div>Shortcuts</div><div>Account</div></div><div class="main"><h3>YouTube</h3><div class="panel"><span class="av">PP</span><span><b>Priya Patel</b><br><span class="muted">Your channel</span></span><span class="badge">Connected</span></div><div class="panel">New shares upload as<span class="pill">Unlisted</span></div><div class="panel muted">Videos go to your own channel. Only people with the link can find them.</div></div></div></div>`
				: `<div class="win"><div class="bar-top"><i class="dot"></i><i class="dot"></i><i class="dot"></i><span class="name">Export</span></div><div class="win-body"><div class="main"><h3>Exporting recording…</h3><div class="panel"><div class="progress"><i style="width:99%"></i></div><b>99%</b></div><div class="log">[export] encoded 5,412 / 5,412 frames<br>[export] video track finished<br><span class="w">[mux] waiting for audio track…</span><br><span class="w">[mux] waiting for audio track…</span><br><span class="w">[mux] waiting for audio track…</span></div></div></div></div>`;
		case "code":
			return `<div class="win"><div class="bar-top"><i class="dot"></i><i class="dot"></i><i class="dot"></i><span class="name">upload-queue.ts</span></div><div class="code">${[
				`<span class="k">export async function</span> <span class="f">drain</span>(queue: UploadQueue) {`,
				`  <span class="k">for await</span> (<span class="k">const</span> chunk <span class="k">of</span> queue.pending()) {`,
				`    <span class="k">try</span> {`,
				`      <span class="k">await</span> <span class="f">putChunk</span>(chunk);`,
				`      queue.<span class="f">markDone</span>(chunk.id);`,
				`    } <span class="k">catch</span> (error) {`,
				`      <span class="c">// offline: keep it and retry with backoff</span>`,
				`      <span class="k">await</span> <span class="f">backoff</span>(chunk.attempts++, <span class="n2">30_000</span>);`,
				`    }`,
				`  }`,
				`}`,
			]
				.map((line, index) => `<span class="ln">${index + 1}</span>${line}`)
				.join("\n")}</div></div>`;
		case "chart":
			return `<div class="content"><h2>Weekly metrics</h2><div class="kpis"><div class="kpi"><b>64%</b><span>Activation<em>+6 pts</em></span></div><div class="kpi"><b>41%</b><span>Week-4 retention<em>+3 pts</em></span></div><div class="kpi"><b>312</b><span>Videos shared<em>+18%</em></span></div></div><div class="bars">${[
				38, 44, 41, 52, 49, 58, 61, 72,
			]
				.map((value) => `<i style="height:${value * 1.3}%"></i>`)
				.join("")}</div></div>`;
		case "quotes":
			return `<div class="content"><h2>What pilot teams said</h2><div class="quotes"><div class="quote">“Comments on the exact second saved us a meeting.”<small>Support team</small></div><div class="quote">“Search found the call where we decided it.”<small>Sales team</small></div><div class="quote">“Setup took two minutes.”<small>Design team</small></div></div></div>`;
		case "wireframe":
			return `<div class="wf"><div class="b fill" style="left:30px;top:26px;right:30px;height:54px"></div><div class="b fill" style="left:30px;top:104px;width:640px;height:330px;display:grid;place-items:center"><svg width="90" height="90" viewBox="0 0 24 24"><path d="M8 5v14l11-7z" fill="#4c4a6e"/></svg></div><div class="ln2" style="left:40px;top:456px;width:620px;background:#dcd8f6"></div><i style="position:absolute;left:150px;top:450px;width:24px;height:24px;border-radius:50%;background:#8b85ff;border:3px solid #fff"></i><i style="position:absolute;left:380px;top:450px;width:24px;height:24px;border-radius:50%;background:#8b85ff;border:3px solid #fff"></i><div class="b" style="left:30px;top:492px;width:640px;height:60px"></div><div class="b" style="left:700px;top:104px;right:30px;height:448px"></div><div class="ln2" style="left:724px;top:128px;width:150px;background:#8b85ff"></div><div class="ln2" style="left:890px;top:128px;width:130px"></div>${[
				170, 220, 270, 320, 370, 420, 470,
			]
				.map(
					(top, index) =>
						`<div class="ln2" style="left:${index % 2 ? 760 : 724}px;top:${top}px;width:${index % 3 === 0 ? 300 : 250}px"></div>`,
				)
				.join(
					"",
				)}<div class="note" style="left:330px;top:300px;background:#fde68a;transform:rotate(-2deg)">Markers: 16 px, grow on hover</div><div class="note" style="right:60px;top:60px;background:#f5d0fe;transform:rotate(2deg)">Tabs: Comments · Transcript</div><div class="note" style="left:470px;top:500px;background:#a5f3fc;transform:rotate(-1deg)">Typing pauses the video</div></div>`;
	}
}

export function slideHtml(spec: SlideSpec, logo: string, tone: number): string {
	const gradient = GRADIENTS[tone % GRADIENTS.length] ?? GRADIENTS[0];
	const quiet = spec.kind === "title" ? 0.16 : 0.06;
	return `<!doctype html><html><head><meta charset="utf-8"><style>${SLIDE_CSS}</style></head><body style="background:${gradient}">${waves(quiet)}${slideBody(spec)}<div class="mark">${logoSvg(logo)}</div></body></html>`;
}

export const FAKE_PLAYER_JS = `(function () {
	var frames = window.__loomMediaFrames || {};
	var state = { time: 0, duration: 0, playerState: -1, ready: false };
	function data() {
		try { return JSON.parse(document.getElementById("loom-data").textContent); } catch (e) { return null; }
	}
	function fmt(s) {
		s = Math.max(0, Math.floor(s));
		var m = Math.floor(s / 60), r = s % 60;
		return m + ":" + (r < 10 ? "0" : "") + r;
	}
	function css() {
		if (document.getElementById("fp-style")) return;
		var style = document.createElement("style");
		style.id = "fp-style";
		style.textContent = [
			".fp{position:absolute;inset:0;background:#0b0a14;overflow:hidden;font-family:system-ui,-apple-system,sans-serif}",
			".fp-frame{position:absolute;inset:0;width:100%;height:100%;object-fit:cover;transition:opacity .18s ease}",
			".fp-shade{position:absolute;left:0;right:0;bottom:0;height:20%;background:linear-gradient(180deg,transparent,rgba(5,4,12,.78))}",
			".fp-big{position:absolute;left:50%;top:50%;width:76px;height:76px;margin:-38px 0 0 -38px;border-radius:50%;background:rgba(17,17,20,.72);border:2px solid rgba(255,255,255,.35);display:grid;place-items:center;transition:opacity .2s,transform .2s}",
			".fp.started .fp-big{opacity:0;transform:scale(1.25)}",
			".fp-controls{position:absolute;left:16px;right:16px;bottom:12px;display:flex;align-items:center;gap:14px;color:#fff;font-size:14px;font-weight:600;font-variant-numeric:tabular-nums}",
			".fp-btn{width:30px;height:30px;display:grid;place-items:center;flex:none}",
			".fp-track{position:relative;flex:1;height:6px;border-radius:999px;background:rgba(255,255,255,.25);cursor:pointer}",
			".fp-fill{position:absolute;left:0;top:0;bottom:0;border-radius:999px;background:linear-gradient(90deg,#8b85ff,#67e8f9)}",
			".fp-knob{position:absolute;top:50%;width:14px;height:14px;margin:-7px 0 0 -7px;border-radius:50%;background:#fff;box-shadow:0 0 0 4px rgba(139,133,255,.35)}",
			".fp-time{min-width:96px;text-align:right;opacity:.92}"
		].join("");
		document.head.appendChild(style);
	}
	var PLAY = '<svg width="22" height="22" viewBox="0 0 24 24"><path d="M7 4.5v15l12.5-7.5z" fill="#fff"/></svg>';
	var PAUSE = '<svg width="22" height="22" viewBox="0 0 24 24"><rect x="6" y="4.5" width="4" height="15" rx="1" fill="#fff"/><rect x="14" y="4.5" width="4" height="15" rx="1" fill="#fff"/></svg>';
	var BIG = '<svg width="34" height="34" viewBox="0 0 24 24"><path d="M8 5v14l11-7z" fill="#fff"/></svg>';
	function Player(target, options) {
		css();
		var el = typeof target === "string" ? document.getElementById(target) : target;
		var root = document.createElement("div");
		root.className = "fp";
		root.id = el.id;
		root.setAttribute("data-testid", "fake-player");
		root.innerHTML = '<img class="fp-frame" alt=""><div class="fp-shade"></div><div class="fp-big">' + BIG + '</div><div class="fp-controls"><span class="fp-btn">' + PLAY + '</span><div class="fp-track"><div class="fp-fill"></div><div class="fp-knob"></div></div><span class="fp-time"></span></div>';
		el.replaceWith(root);
		this._events = options.events || {};
		this._id = options.videoId;
		var d = data();
		state.duration = (d && d.video && d.video.durationSec) || 300;
		state.time = (options.playerVars && options.playerVars.start) || 0;
		var img = root.querySelector(".fp-frame");
		var fill = root.querySelector(".fp-fill");
		var knob = root.querySelector(".fp-knob");
		var time = root.querySelector(".fp-time");
		var btn = root.querySelector(".fp-btn");
		var list = frames[options.videoId] || [{ at: 0, src: "https://i.ytimg.com/vi/" + options.videoId + "/mqdefault.jpg" }];
		var self = this;
		var shown = "";
		this._render = function () {
			var src = list[0].src;
			for (var i = 0; i < list.length; i++) if (list[i].at <= state.time) src = list[i].src;
			if (src !== shown) { img.src = src; shown = src; }
			var pct = Math.min(100, (state.time / state.duration) * 100);
			fill.style.width = pct + "%";
			knob.style.left = pct + "%";
			time.textContent = fmt(state.time) + " / " + fmt(state.duration);
			var playing = state.playerState === 1;
			root.classList.toggle("playing", playing);
			if (state.playerState !== -1 || state.time > 0) root.classList.add("started");
			var icon = playing ? PAUSE : PLAY;
			if (btn.getAttribute("data-icon") !== String(playing)) { btn.innerHTML = icon; btn.setAttribute("data-icon", String(playing)); }
		};
		root.querySelector(".fp-track").addEventListener("click", function (event) {
			var box = event.currentTarget.getBoundingClientRect();
			self.seekTo(((event.clientX - box.left) / box.width) * state.duration, true);
		});
		btn.addEventListener("click", function () {
			if (state.playerState === 1) self.pauseVideo(); else self.playVideo();
		});
		var last = performance.now();
		setInterval(function () {
			var now = performance.now();
			if (state.playerState === 1) {
				state.time = Math.min(state.duration, state.time + (now - last) / 1000);
				if (state.time >= state.duration) state.playerState = 0;
			}
			last = now;
			self._render();
		}, 100);
		this._render();
		setTimeout(function () {
			state.ready = true;
			if (self._events.onReady) self._events.onReady({ target: self });
		}, 0);
	}
	Player.prototype.getCurrentTime = function () { return state.time; };
	Player.prototype.seekTo = function (s) { state.time = Math.max(0, Math.min(state.duration, s)); this._render(); };
	Player.prototype.playVideo = function () { state.playerState = 1; this._render(); };
	Player.prototype.pauseVideo = function () { if (state.playerState === 1) state.playerState = 2; this._render(); };
	Player.prototype.getDuration = function () { return state.duration; };
	Player.prototype.getPlayerState = function () { return state.playerState; };
	window.YT = { Player: Player, PlayerState: { UNSTARTED: -1, ENDED: 0, PLAYING: 1, PAUSED: 2, BUFFERING: 3, CUED: 5 } };
	window.__fakePlayer = state;
	if (typeof window.onYouTubeIframeAPIReady === "function") window.onYouTubeIframeAPIReady();
})();
`;

export const CURSOR_JS = `(function () {
	var KEY = "loom-media-cursor";
	function install() {
		if (document.getElementById("media-cursor")) return;
		var style = document.createElement("style");
		style.textContent = "#media-cursor{position:fixed;left:0;top:0;z-index:2147483647;pointer-events:none;width:26px;height:32px;filter:drop-shadow(0 2px 3px rgba(0,0,0,.45));will-change:transform}" +
			".media-ripple{position:fixed;z-index:2147483646;pointer-events:none;width:44px;height:44px;margin:-22px 0 0 -22px;border-radius:50%;border:3px solid #67e8f9;background:rgba(103,232,249,.18);animation:media-ripple .5s ease-out forwards}" +
			"@keyframes media-ripple{from{transform:scale(.3);opacity:1}to{transform:scale(1.25);opacity:0}}";
		document.head.appendChild(style);
		var cursor = document.createElement("div");
		cursor.id = "media-cursor";
		cursor.innerHTML = '<svg width="26" height="32" viewBox="0 0 26 32"><path d="M2 2 L2 26 L8.2 20.4 L12.6 30 L17 28 L12.7 18.6 L21 18.6 Z" fill="#fff" stroke="#111" stroke-width="1.8" stroke-linejoin="round"/></svg>';
		document.documentElement.appendChild(cursor);
		function place(x, y) {
			cursor.style.transform = "translate(" + (x - 2) + "px," + (y - 2) + "px)";
		}
		var saved = null;
		try { saved = JSON.parse(sessionStorage.getItem(KEY) || "null"); } catch (e) {}
		place(saved ? saved.x : innerWidth * 0.62, saved ? saved.y : innerHeight * 0.55);
		document.addEventListener("mousemove", function (event) {
			place(event.clientX, event.clientY);
			try { sessionStorage.setItem(KEY, JSON.stringify({ x: event.clientX, y: event.clientY })); } catch (e) {}
		}, true);
		document.addEventListener("mousedown", function (event) {
			var ring = document.createElement("div");
			ring.className = "media-ripple";
			ring.style.left = event.clientX + "px";
			ring.style.top = event.clientY + "px";
			document.documentElement.appendChild(ring);
			setTimeout(function () { ring.remove(); }, 600);
		}, true);
	}
	if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", install);
	else install();
})();
`;

const BRAND_CSS = `${BASE_CSS}
body{background:radial-gradient(90% 120% at 0% 0%,#3b0764 0%,#1e1b4b 45%,#0b0a1a 100%)}
.text{position:absolute;display:flex;flex-direction:column}
.logo-row{display:flex;align-items:center;gap:22px}
.name{font-weight:800;letter-spacing:-.03em;line-height:1}
.tag{color:rgb(255 255 255/.82);font-weight:550;line-height:1.3}
.chips{display:flex;flex-wrap:wrap;gap:12px}
.chip{font-weight:650;padding:8px 18px;border-radius:999px;background:rgb(255 255 255/.08);border:1.5px solid rgb(255 255 255/.16);color:rgb(255 255 255/.85)}
.shot{position:absolute;border-radius:18px;overflow:hidden;border:1.5px solid rgb(255 255 255/.18);box-shadow:0 40px 100px rgb(0 0 0/.6),0 0 0 10px rgb(139 133 255/.08)}
.shot img{display:block;width:100%}`;

export function socialHtml(logo: string, shot: string): string {
	return `<!doctype html><html><head><meta charset="utf-8"><style>${BRAND_CSS}
html,body{width:1280px;height:640px}
.text{left:72px;top:0;bottom:0;width:560px;justify-content:center;gap:30px}
.logo-row svg{width:92px;height:92px}
.name{font-size:66px}
.tag{font-size:36px}
.chip{font-size:21px}
.shot{left:690px;top:92px;width:760px}</style></head><body>${waves(0.1, 1280, 640)}<div class="text"><div class="logo-row">${logoSvg(logo)}</div><div class="name">Cosmoxyn Loom</div><div class="tag">${esc(TAGLINE).replace("YouTube. ", "YouTube.<br>")}</div><div class="chips"><span class="chip">Mac · Windows</span><span class="chip">Unlisted on your channel</span><span class="chip">Transcripts</span></div></div><div class="shot"><img src="${shot}" alt=""></div></body></html>`;
}

export function bannerHtml(logo: string, shot: string): string {
	return `<!doctype html><html><head><meta charset="utf-8"><style>${BRAND_CSS}
html,body{width:1720px;height:600px}
.text{left:96px;top:0;bottom:0;width:760px;justify-content:center;gap:30px}
.logo-row svg{width:104px;height:104px}
.name{font-size:84px}
.tag{font-size:42px}
.chip{font-size:24px}
.shot{left:930px;top:70px;width:900px}</style></head><body>${waves(0.1, 1720, 600)}<div class="text"><div class="logo-row">${logoSvg(logo)}<div class="name">Cosmoxyn Loom</div></div><div class="tag">${esc(TAGLINE).replace("YouTube. ", "YouTube.<br>")}</div><div class="chips"><span class="chip">Mac · Windows</span><span class="chip">Unlisted on your YouTube channel</span><span class="chip">Transcripts and timestamped comments</span></div></div><div class="shot"><img src="${shot}" alt=""></div></body></html>`;
}

const DIAGRAM_CSS = `${BASE_CSS}
html,body{width:1280px;height:720px}
body{background:radial-gradient(80% 90% at 0% 0%,#2e1065 0%,#141225 50%,#0d0c16 100%)}
.head{position:absolute;left:64px;top:46px;right:64px;display:flex;align-items:center;gap:20px}
.head svg{width:58px;height:58px}
.step{font-size:24px;font-weight:750;letter-spacing:.06em;text-transform:uppercase;color:#a5f3fc}
.head h1{font-size:46px;font-weight:800;letter-spacing:-.02em}
.stage{position:absolute;left:56px;right:56px;top:150px;bottom:40px;display:flex;align-items:flex-start;justify-content:center;gap:18px}
.col{display:flex;flex-direction:column;gap:20px;align-items:stretch}
.box{background:#1b1b22;border:1.5px solid #34343f;border-radius:22px;padding:26px;display:flex;flex-direction:column;gap:16px;box-shadow:0 24px 60px rgb(0 0 0/.35)}
.cap{display:flex;gap:14px;align-items:flex-start;font-size:25px;line-height:1.3;font-weight:600;color:#e7e7ef}
.num{flex:none;width:38px;height:38px;border-radius:50%;background:#8b85ff;color:#111114;display:grid;place-items:center;font-weight:800;font-size:22px}
.arrow{align-self:center;flex:none;margin-top:-60px}
.btn{display:inline-flex;align-items:center;justify-content:center;gap:10px;font-size:25px;font-weight:700;padding:15px 26px;border-radius:14px;background:#8b85ff;color:#111114}
.btn.quiet{background:#2a2a33;color:#f1f1f4}
.btn.rec{background:#f43f5e;color:#fff}
.hl{box-shadow:0 0 0 4px #111114,0 0 0 8px #67e8f9,0 0 28px 8px rgb(103 232 249/.45)}
.row{display:flex;align-items:center;gap:14px;font-size:24px;padding:14px 16px;border-radius:14px;background:#25252d}
.row .r{margin-left:auto}
.lbl{font-size:20px;font-weight:700;letter-spacing:.05em;text-transform:uppercase;color:#8e8ea0}
.t{font-size:24px;color:#a3a3ae;line-height:1.35}
.big{font-size:30px;font-weight:750}
.toggle{width:62px;height:36px;border-radius:999px;background:#3a3a45;position:relative;flex:none}
.toggle::after{content:"";position:absolute;top:4px;left:4px;width:28px;height:28px;border-radius:50%;background:#fff}
.toggle.on{background:#4ade80}
.toggle.on::after{left:30px}
.seg{display:flex;background:#25252d;border-radius:14px;padding:5px;gap:4px}
.seg span{flex:1;text-align:center;font-size:22px;font-weight:650;padding:10px 0;border-radius:10px;color:#a3a3ae}
.seg .on{background:#3b3a52;color:#fff}
.progress{height:16px;border-radius:999px;background:#33333d;overflow:hidden}
.progress i{display:block;height:100%;background:linear-gradient(90deg,#8b85ff,#67e8f9);border-radius:999px}
.badge{font-size:20px;font-weight:750;padding:6px 14px;border-radius:999px;background:rgb(74 222 128/.15);color:#86efac}
.badge.up{background:rgb(139 133 255/.2);color:#c7c4ff}
.av{width:48px;height:48px;border-radius:50%;background:linear-gradient(135deg,#8b85ff,#c026d3);display:grid;place-items:center;font-weight:800;font-size:19px;color:#fff;flex:none}
.av.alt{background:#3a3a45}
.win{background:#1b1b22;border:1.5px solid #34343f;border-radius:22px;overflow:hidden;box-shadow:0 24px 60px rgb(0 0 0/.35);display:flex;flex-direction:column}
.wbar{height:48px;display:flex;align-items:center;gap:9px;padding:0 18px;background:#23232b;border-bottom:1.5px solid #30303a;font-size:21px;font-weight:650;color:#b4b4c0}
.wbar i{width:13px;height:13px;border-radius:50%;background:#4a4a55}
.wbar span{margin-left:12px}
.wbody{display:flex;flex:1}
.wside{width:270px;padding:18px 12px;background:#1f1f27;border-right:1.5px solid #2d2d37;display:flex;flex-direction:column;gap:6px;font-size:22px;color:#a3a3ae}
.wside div{padding:10px 14px;border-radius:10px}
.wside .on{background:#3b3a52;color:#fff;font-weight:700}
.wmain{flex:1;padding:26px 30px;display:flex;flex-direction:column;gap:16px}
.shotbox{border-radius:16px;overflow:hidden;border:1.5px solid #34343f}
.shotbox img{display:block;width:100%}
.link{color:#8fb7ff;text-decoration:underline;font-size:19px;overflow-wrap:anywhere}
.cursor{position:absolute;width:30px;height:38px;filter:drop-shadow(0 2px 3px rgb(0 0 0/.5))}`;

const ARROW = `<svg class="arrow" width="54" height="40" viewBox="0 0 54 40" aria-hidden="true"><path d="M4 20 H44 M32 7 L46 20 L32 33" stroke="#67e8f9" stroke-width="5" fill="none" stroke-linecap="round" stroke-linejoin="round"/></svg>`;

function cap(n: number, text: string): string {
	return `<div class="cap"><span class="num">${n}</span><span>${esc(text)}</span></div>`;
}

function diagram(
	logo: string,
	step: string,
	title: string,
	stage: string,
): string {
	return `<!doctype html><html><head><meta charset="utf-8"><style>${DIAGRAM_CSS}</style></head><body>${waves(0.05)}<div class="head">${logoSvg(logo)}<div><div class="step">${esc(step)}</div><h1>${esc(title)}</h1></div></div><div class="stage">${stage}</div></body></html>`;
}

function win(title: string, side: string[], active: string, main: string) {
	return `<div class="win"><div class="wbar"><i></i><i></i><i></i><span>${esc(title)}</span></div><div class="wbody"><div class="wside">${side
		.map(
			(item) =>
				`<div${item === active ? ' class="on"' : ""}>${esc(item)}</div>`,
		)
		.join("")}</div><div class="wmain">${main}</div></div></div>`;
}

export type DiagramName =
	| "how-it-works/1-record"
	| "how-it-works/2-share"
	| "how-it-works/3-paste"
	| "install/mac-open-anyway"
	| "install/windows-run-anyway"
	| "install/mac-permissions"
	| "install/sign-in"
	| "install/connect-youtube"
	| "install/first-share";

export const DIAGRAMS: DiagramName[] = [
	"how-it-works/1-record",
	"how-it-works/2-share",
	"how-it-works/3-paste",
	"install/mac-open-anyway",
	"install/windows-run-anyway",
	"install/mac-permissions",
	"install/sign-in",
	"install/connect-youtube",
	"install/first-share",
];

const MAC_SIDE = [
	"Wi-Fi",
	"Bluetooth",
	"Network",
	"General",
	"Appearance",
	"Privacy & Security",
	"Desktop & Dock",
];

const LOOM_SIDE = ["General", "Recordings", "YouTube", "Shortcuts", "Account"];

export function diagramHtml(
	name: DiagramName,
	logo: string,
	assets: { watchShot: string; slide: string },
): string {
	const mark = (size: number) =>
		logoSvg(logo).replace("<svg ", `<svg width="${size}" height="${size}" `);
	switch (name) {
		case "how-it-works/1-record":
			return diagram(
				logo,
				"Step 1",
				"Record your screen",
				`<div class="col" style="width:520px"><div class="box"><div class="seg"><span class="on">Display</span><span>Window</span><span>Area</span></div><div class="row">Display<span class="r t">Built-in display</span></div><div class="row">Camera<span class="r toggle on"></span></div><div class="row">Microphone<span class="r t">Built-in mic</span></div><span class="btn rec hl">● Start Recording</span></div>${cap(1, "Pick a screen or window, camera and microphone")}</div>${ARROW}<div class="col" style="width:560px"><div class="box" style="padding:18px"><div class="shotbox" style="position:relative"><img src="${assets.slide}" alt=""><div style="position:absolute;left:50%;bottom:18px;transform:translateX(-50%);display:flex;align-items:center;gap:16px;background:rgb(17 17 20/.9);border:1.5px solid #3a3a45;border-radius:999px;padding:10px 22px;font-size:24px;font-weight:700"><span style="color:#f43f5e">●</span>02:14<span class="btn quiet" style="padding:8px 14px;font-size:20px">❚❚</span><span class="btn rec hl" style="padding:8px 16px;font-size:20px">■ Stop</span></div></div></div>${cap(2, "Stop when you are done, then trim in the editor if you need to")}</div>`,
			);
		case "how-it-works/2-share":
			return diagram(
				logo,
				"Step 2",
				"Share to your YouTube channel",
				`<div class="col" style="width:360px"><div class="box"><div class="shotbox"><img src="${assets.slide}" alt=""></div><div style="display:flex;gap:12px"><span class="btn quiet" style="flex:1">Export</span><span class="btn hl" style="flex:1">Share</span></div></div>${cap(1, "Click Share in the editor")}</div>${ARROW}<div class="col" style="width:380px"><div class="box"><div class="lbl">Settings › Recordings</div><div class="big" style="font-size:26px">Q4 roadmap walkthrough</div><div style="display:flex;align-items:center;gap:12px"><span class="badge up">Uploading 64%</span></div><div class="progress"><i style="width:64%"></i></div><div class="t">You can keep working while it uploads.</div></div>${cap(2, "Watch the progress in Settings › Recordings")}</div>${ARROW}<div class="col" style="width:330px"><div class="box"><div class="lbl">Your YouTube channel</div><div class="row" style="flex-direction:column;align-items:flex-start;gap:8px"><b style="font-size:24px">Q4 roadmap walkthrough</b><span class="t">Visibility</span><span class="badge up">Unlisted</span></div><div style="display:flex;align-items:center;gap:12px"><span class="badge">Shared</span><span class="t">Ready to copy</span></div></div>${cap(3, "It lands on your channel as Unlisted")}</div>`,
			);
		case "how-it-works/3-paste":
			return diagram(
				logo,
				"Step 3",
				"Paste the watch link",
				`<div class="col" style="width:300px"><div class="box"><div class="big" style="font-size:24px">Q4 roadmap walkthrough</div><div style="display:flex;gap:10px;align-items:center"><span class="badge">Shared</span></div><span class="btn hl">Copy link</span><div class="t">Link copied</div></div>${cap(1, "Click Copy link")}</div>${ARROW}<div class="col" style="width:410px"><div class="box"><div class="lbl"># product</div><div style="display:flex;gap:14px"><span class="av">PP</span><div style="display:flex;flex-direction:column;gap:8px"><b style="font-size:22px">Priya Patel <span class="t" style="font-size:18px;font-weight:500">10:42</span></b><span style="font-size:22px">Roadmap notes, comments welcome</span><span class="link">cosmoxyn-loom-api.onrender.com/v/7fQ2kZ1pXa9L</span><div class="row" style="border-left:4px solid #8b85ff;border-radius:6px;font-size:20px;padding:10px 14px">Cosmoxyn Loom: sign in to watch</div></div></div></div>${cap(2, "Paste it in Slack")}</div>${ARROW}<div class="col" style="width:380px"><div class="shotbox"><img src="${assets.watchShot}" alt=""></div>${cap(3, "Teammates watch, read the transcript and comment")}</div>`,
			);
		case "install/mac-open-anyway":
			return diagram(
				logo,
				"Install on a Mac",
				"Allow Cosmoxyn Loom to open",
				`<div class="col" style="width:1080px">${win(
					"System Settings",
					MAC_SIDE,
					"Privacy & Security",
					`<div class="big">Privacy &amp; Security</div><div class="lbl" style="margin-top:6px">Security</div><div class="row">Allow applications from<span class="r t">App Store &amp; Known Developers</span></div><div class="row" style="padding:20px">${mark(44)}<span style="font-size:24px">“Cosmoxyn Loom” was blocked to protect your Mac.</span><span class="r btn hl">Open Anyway</span></div><div class="t">Then confirm with your password or Touch ID, and click Open Anyway again.</div>`,
				)}</div>`,
			);
		case "install/windows-run-anyway":
			return diagram(
				logo,
				"Install on Windows",
				"Get past SmartScreen",
				`<div class="col" style="width:500px"><div class="box" style="background:#16365f;border-color:#2c5a92;min-height:340px"><div class="big" style="font-size:34px">Windows protected your PC</div><div class="t" style="color:#d6e4f5">SmartScreen stopped an unrecognised app from starting.</div><span class="link hl" style="align-self:flex-start;color:#fff;padding:4px 10px;border-radius:8px">More info</span><div style="margin-top:auto;display:flex;justify-content:flex-end"><span class="btn quiet">Don't run</span></div></div>${cap(1, "Click More info")}</div>${ARROW}<div class="col" style="width:500px"><div class="box" style="background:#16365f;border-color:#2c5a92;min-height:340px"><div class="big" style="font-size:34px">Windows protected your PC</div><div class="t" style="color:#d6e4f5">App: Cosmoxyn-Loom-0.1.0-windows-x64-setup.exe<br>Publisher: Unknown publisher</div><div style="margin-top:auto;display:flex;gap:14px;justify-content:flex-end"><span class="btn hl" style="background:#fff">Run anyway</span><span class="btn quiet">Don't run</span></div></div>${cap(2, "Click Run anyway")}</div>`,
			);
		case "install/mac-permissions":
			return diagram(
				logo,
				"Permissions on a Mac",
				"Turn on Screen Recording",
				`<div class="col" style="width:1080px">${win(
					"System Settings",
					MAC_SIDE,
					"Privacy & Security",
					`<div class="big">‹ &nbsp;Screen Recording</div><div class="t">Allow the apps below to record the contents of your screen.</div><div class="row hl" style="padding:18px 20px">${mark(44)}<b style="font-size:26px">Cosmoxyn Loom</b><span class="r toggle on"></span></div><div class="t" style="margin-top:8px">Do the same under <b style="color:#f1f1f4">Microphone</b> and <b style="color:#f1f1f4">Camera</b>, then reopen Cosmoxyn Loom.</div>`,
				)}</div>`,
			);
		case "install/sign-in":
			return diagram(
				logo,
				"Sign in",
				"Sign in with your cosmoxyn.com account",
				`<div class="col" style="width:330px"><div class="box" style="align-items:center;text-align:center;min-height:330px;justify-content:center">${mark(84)}<div class="big">Cosmoxyn Loom</div><span class="btn hl">Sign in</span></div>${cap(1, "Click Sign in")}</div>${ARROW}<div class="col" style="width:420px"><div class="box" style="min-height:330px"><div class="big">Choose an account</div><div class="row hl"><span class="av">PP</span><div><b>Priya Patel</b><div class="t" style="font-size:20px">priya.patel@cosmoxyn.com</div></div></div><div class="row" style="opacity:.55"><span class="av alt">+</span>Use another account</div><div class="t" style="font-size:20px">Accounts outside cosmoxyn.com are refused.</div></div>${cap(2, "Pick your cosmoxyn.com account in the browser")}</div>${ARROW}<div class="col" style="width:330px"><div class="box" style="align-items:center;text-align:center;min-height:330px;justify-content:center"><span class="av" style="width:84px;height:84px;font-size:30px">PP</span><div class="big">Priya Patel</div><span class="badge">Signed in</span></div>${cap(3, "The app shows your name")}</div>`,
			);
		case "install/connect-youtube":
			return diagram(
				logo,
				"Connect YouTube",
				"Connect your YouTube channel",
				`<div class="col" style="width:560px">${win(
					"Settings",
					LOOM_SIDE,
					"YouTube",
					`<div class="big">YouTube</div><div class="t">Not connected. Shares upload to your own channel as Unlisted.</div><span class="btn hl" style="align-self:flex-start">Connect YouTube</span>`,
				).replace(
					'class="wside"',
					'class="wside" style="width:170px"',
				)}${cap(1, "Settings › YouTube › Connect YouTube")}</div>${ARROW}<div class="col" style="width:560px">${win(
					"Settings",
					LOOM_SIDE,
					"YouTube",
					`<div class="big">YouTube</div><div class="row"><span class="av">PP</span><b style="white-space:nowrap">Priya Patel</b><span class="r badge">Connected</span></div><span class="btn quiet" style="align-self:flex-start">Disconnect</span>`,
				).replace(
					'class="wside"',
					'class="wside" style="width:170px"',
				)}${cap(2, "After you allow upload access, your channel name shows")}</div>`,
			);
		case "install/first-share":
			return diagram(
				logo,
				"Your first share",
				"Copy the watch link",
				`<div class="col" style="width:1080px">${win(
					"Settings",
					LOOM_SIDE,
					"Recordings",
					`<div class="big">Recordings</div><div class="row" style="padding:16px 18px"><b>Q4 roadmap walkthrough</b><span class="t">5:04</span><span class="r badge up">Uploading 64%</span></div><div class="row" style="padding:16px 18px"><b>Bug repro: export stalls at 99%</b><span class="t">1:52</span><span class="r badge">Shared</span><span class="btn hl" style="padding:10px 18px;font-size:22px">Copy link</span></div><div class="row" style="padding:16px 18px"><b>Release checklist for v0.1.0</b><span class="t">3:05</span><span class="r badge">Shared</span><span class="btn quiet" style="padding:10px 18px;font-size:22px">Copy link</span></div><div class="t">Paste the link into Slack. Teammates sign in with cosmoxyn.com to watch.</div>`,
				)}</div>`,
			);
	}
}

export const NO_FOCUS_RING_JS = `(function () {
	function install() {
		var style = document.createElement("style");
		style.textContent = "*:focus,*:focus-visible{outline:none!important}";
		document.head.appendChild(style);
	}
	if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", install);
	else install();
})();
`;

export function chooserHtml(
	hiddenInputs: string,
	person: { name: string; email: string },
	logo: string,
	action: string,
): string {
	const initials = person.name
		.split(" ")
		.map((part) => part[0] ?? "")
		.join("");
	return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Choose an account</title><style>${BASE_CSS}
html,body{height:100%}
body{background:#111114;display:grid;place-items:center;color:#f1f1f4}
.card{width:460px;padding:40px 40px 32px;border-radius:20px;background:#1b1b20;border:1px solid #31313a;box-shadow:0 30px 80px rgb(0 0 0/.45);text-align:center}
.card svg{width:56px;height:56px}
h1{font-size:26px;font-weight:700;margin-top:18px}
p{color:#a3a3ae;margin-top:6px;font-size:16px}
form{margin-top:26px;display:flex;flex-direction:column;gap:10px}
.acct{display:flex;align-items:center;gap:14px;width:100%;padding:14px 16px;border-radius:14px;border:1px solid #31313a;background:#25252c;color:inherit;font:inherit;text-align:left;cursor:pointer}
.acct:hover{border-color:#8b85ff;background:#2b2a3d}
.av{width:42px;height:42px;border-radius:50%;background:#26244a;color:#a5a0ff;display:grid;place-items:center;font-weight:700;font-size:15px;flex:none}
.acct b{display:block;font-size:16px}
.acct small{display:block;color:#a3a3ae;font-size:14px}
.other{opacity:.7}</style></head><body><main class="card">${logoSvg(logo)}<h1>Choose an account</h1><p>to continue to Cosmoxyn Loom</p><form method="post" action="${esc(action)}">${hiddenInputs}<input type="hidden" name="email" value="${esc(person.email)}"><input type="hidden" name="hd" value="cosmoxyn.com"><input type="hidden" name="email_verified" value="1"><input type="hidden" name="name" value="${esc(person.name)}"><button class="acct" type="submit" name="action" value="continue" data-testid="choose-account"><span class="av">${esc(initials)}</span><span><b>${esc(person.name)}</b><small>${esc(person.email)}</small></span></button><button class="acct other" type="submit" name="action" value="cancel"><span class="av">+</span><span><b>Use another account</b></span></button></form></main></body></html>`;
}

const TILE_CSS = `${BASE_CSS}
html,body{width:520px;height:360px}
body{background:radial-gradient(90% 110% at 0% 0%,#3b0764 0%,#1e1b4b 50%,#0d0c18 100%);font-size:13px}
.frame{position:absolute;border-radius:14px;background:#1c1c1f;border:1px solid #34343c;box-shadow:0 18px 44px rgb(0 0 0/.5);overflow:hidden}
.tb{height:26px;display:flex;align-items:center;gap:6px;padding:0 10px;border-bottom:1px solid #2c2c33}
.tb i{width:10px;height:10px;border-radius:50%;background:#4a4a52}
.tb .ic{margin-left:auto;display:flex;gap:9px;color:#8e8e98}
.ic svg{width:13px;height:13px}
.label{position:absolute;font-size:11px;font-weight:700;letter-spacing:.06em;text-transform:uppercase;color:#a5f3fc}`;

const ICON = {
	display: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><rect x="3" y="4" width="18" height="12" rx="2"/><path d="M8 20h8M12 16v4"/></svg>`,
	window: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><rect x="3" y="4" width="18" height="16" rx="2"/><path d="M3 9h18"/></svg>`,
	area: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M4 8V5a1 1 0 0 1 1-1h3M16 4h3a1 1 0 0 1 1 1v3M20 16v3a1 1 0 0 1-1 1h-3M8 20H5a1 1 0 0 1-1-1v-3"/></svg>`,
	camera: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"><rect x="3" y="6" width="13" height="12" rx="2"/><path d="m16 10 5-3v10l-5-3z"/></svg>`,
	mic: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3"/></svg>`,
	bolt: `<svg viewBox="0 0 24 24" fill="currentColor"><path d="M13 2 4 14h7l-1 8 9-12h-7z"/></svg>`,
	clapper: `<svg viewBox="0 0 24 24" fill="currentColor"><path d="M4 9h16v10a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1zM3.6 7.4l15-4 .6 2.2-15 4z"/></svg>`,
	image: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"><rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="9" cy="10" r="2"/><path d="m21 16-5-5-9 9"/></svg>`,
	gear: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><circle cx="12" cy="12" r="3"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3M4.9 4.9l2.1 2.1M17 17l2.1 2.1M4.9 19.1 7 17M17 7l2.1-2.1"/></svg>`,
};

export function stepHtml(
	step: 1 | 2 | 3,
	logo: string,
	crop: string | null,
): string {
	if (step === 1) {
		return `<!doctype html><html><head><meta charset="utf-8"><style>${TILE_CSS}
.frame{left:110px;top:16px;width:300px;height:380px}
.hd{display:flex;align-items:center;gap:8px;padding:12px 12px 8px}
.hd svg{width:28px;height:28px}
.hd b{font-size:15px;font-weight:750}
.modes{margin-left:auto;display:flex;gap:4px;padding:4px;border-radius:999px;background:#26262b;border:1px solid #34343c;position:relative}
.modes span{width:26px;height:26px;border-radius:50%;display:grid;place-items:center;color:#d4d4da}
.modes span svg{width:14px;height:14px}
.modes .on{background:#3b82f6;color:#fff;box-shadow:0 0 0 2px #1c1c1f,0 0 0 3.5px #60a5fa}
.tip{position:absolute;right:-6px;top:-22px;font-size:10px;font-weight:700;background:#f1f1f4;color:#111;padding:2px 7px;border-radius:6px;white-space:nowrap}
.grid{display:grid;grid-template-columns:1fr 1fr;gap:6px;padding:4px 12px}
.t{height:54px;border-radius:9px;background:#232327;border:1px solid #34343c;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:4px;font-size:12px;font-weight:600;color:#e4e4e9}
.t svg{width:17px;height:17px;color:#b4b4bc}
.t.on{border-color:#3b82f6;background:#1f2a44}
.dev{margin:6px 12px 0;height:36px;border-radius:9px;background:#232327;border:1px solid #34343c;display:flex;align-items:center;gap:8px;padding:0 10px;font-size:12px;font-weight:600}
.dev svg{width:15px;height:15px;color:#b4b4bc}
.sw{margin-left:auto;font-size:10px;font-weight:700;padding:3px 8px;border-radius:999px;background:#14532d;color:#86efac}
.sw.off{background:#2f2f35;color:#a3a3ae}</style></head><body><div class="frame"><div class="tb"><i></i><i></i><span class="ic">${ICON.gear}${ICON.image}</span></div><div class="hd">${logoSvg(logo)}<b>Cosmoxyn Loom</b><div class="modes"><span>${ICON.bolt}</span><span class="on">${ICON.clapper}</span><span>${ICON.image}</span><em class="tip">Studio Mode</em></div></div><div class="grid"><div class="t on">${ICON.display}Display</div><div class="t">${ICON.window}Window</div><div class="t">${ICON.area}Area</div><div class="t">${ICON.camera}Camera Only</div></div><div class="dev">${ICON.camera}Built-in Camera<span class="sw">On</span></div><div class="dev">${ICON.mic}Built-in Microphone<span class="sw">On</span></div><div class="dev">${ICON.display}No System Audio<span class="sw off">Off</span></div></div></body></html>`;
	}
	if (step === 2) {
		return `<!doctype html><html><head><meta charset="utf-8"><style>${TILE_CSS}
.frame{left:60px;top:50%;transform:translateY(-50%);width:400px;padding:0 0 18px}
.ttl{display:flex;align-items:center;padding:12px 16px 6px;font-size:15px;font-weight:750}
.ttl small{margin-left:auto;font-size:11px;font-weight:600;color:#8e8e98}
.sec{padding:8px 16px 0}
.sec h4{font-size:10.5px;font-weight:700;letter-spacing:.06em;text-transform:uppercase;color:#8e8e98;margin-bottom:6px}
.seg{display:flex;gap:4px;padding:3px;border-radius:9px;background:#26262b;border:1px solid #34343c}
.seg span{flex:1;text-align:center;padding:6px 0;border-radius:7px;font-size:12px;font-weight:600;color:#b4b4bc}
.seg .on{background:#3b82f6;color:#fff}
.row{display:flex;gap:8px}
.row .seg{flex:1}
.cta{margin:14px 16px 0;height:36px;border-radius:9px;background:#3b82f6;color:#fff;font-weight:700;font-size:13px;display:grid;place-items:center}
.prog{margin:12px 16px 0;display:flex;align-items:center;gap:10px;font-size:12px;font-weight:650;color:#e4e4e9}
.bar{flex:1;height:6px;border-radius:999px;background:#2f2f35;overflow:hidden}
.bar i{display:block;height:100%;width:64%;border-radius:999px;background:linear-gradient(90deg,#8b85ff,#67e8f9)}</style></head><body><div class="frame"><div class="ttl">Export<small>Q4 roadmap walkthrough</small></div><div class="sec"><h4>Destination</h4><div class="seg"><span>File</span><span>Clipboard</span><span class="on">YouTube</span></div></div><div class="sec row"><div style="flex:1"><h4>Format</h4><div class="seg"><span class="on">MP4</span><span>GIF</span></div></div><div style="flex:1"><h4>Resolution</h4><div class="seg"><span>720p</span><span class="on">1080p</span><span>4K</span></div></div></div><div class="cta">Share to YouTube</div><div class="prog">Uploading 64%<span class="bar"><i></i></span></div></div></body></html>`;
	}
	return `<!doctype html><html><head><meta charset="utf-8"><style>${TILE_CSS}
.frame{left:50%;top:50%;transform:translate(-50%,-50%);width:440px}
.frame img{display:block;width:100%}</style></head><body><div class="frame"><img src="${crop ?? ""}" alt=""></div></body></html>`;
}

export function compareHtml(logo: string): string {
	const yes = `<span class="y">✓</span>`;
	const no = `<span class="n">✗</span>`;
	const part = (note = "Partial") => `<span class="p">${esc(note)}</span>`;
	const rows: [string, string, string, string, string][] = [
		[
			"Cost per person",
			`<span class="txt good">Free</span>`,
			`<span class="txt">Paid plans</span>`,
			`<span class="txt good">Free</span>`,
			`<span class="txt">Included in Workspace</span>`,
		],
		[
			"Videos stay in your company's Google account / YouTube channel",
			yes,
			no,
			yes,
			yes,
		],
		[
			"Only company accounts can watch and comment",
			part("Partial¹"),
			yes,
			no,
			yes,
		],
		["Comments pinned to a moment in the video", yes, yes, no, no],
		[
			"Searchable transcript",
			yes,
			yes,
			part("Captions only"),
			part("Captions only"),
		],
		[
			"Free to run (Render free + Atlas free)",
			yes,
			no,
			part("Nothing to run"),
			part("Nothing to run"),
		],
		["Open source", yes, no, no, no],
	];
	return `<!doctype html><html><head><meta charset="utf-8"><style>${BASE_CSS}
html,body{width:1600px;height:700px}
body{background:radial-gradient(70% 120% at 0% 0%,#2e1065 0%,#15132a 50%,#0d0c16 100%);padding:34px 48px}
table{width:100%;border-collapse:separate;border-spacing:0;font-size:21px}
th,td{padding:15px 18px;text-align:center;border-bottom:1px solid #2d2c3a}
th{font-size:21px;font-weight:750;color:#e7e7ef;vertical-align:bottom;padding-bottom:16px}
th:first-child,td:first-child{text-align:left;width:520px;color:#d9d9e3;font-weight:600}
th.us,td.us{background:rgb(139 133 255/.1)}
th.us{border-radius:16px 16px 0 0;color:#fff}
tr:last-child td.us{border-radius:0 0 16px 16px}
.brand{display:inline-flex;align-items:center;gap:10px}
.brand svg{width:34px;height:34px}
.y{color:#4ade80;font-size:28px;font-weight:800}
.n{color:#f87171;font-size:26px;font-weight:800}
.p{display:inline-block;font-size:17px;font-weight:700;padding:5px 12px;border-radius:999px;background:rgb(251 191 36/.14);color:#fcd34d}
.txt{font-size:19px;font-weight:650;color:#c9c9d4}
.txt.good{color:#86efac}
.foot{position:absolute;left:48px;right:48px;bottom:24px;font-size:15px;line-height:1.5;color:#8e8ea0}</style></head><body><table><thead><tr><th></th><th class="us"><span class="brand">${logoSvg(logo)}Cosmoxyn Loom</span></th><th>Loom (loom.com)</th><th>YouTube Unlisted link</th><th>Google Drive video</th></tr></thead><tbody>${rows
		.map(
			([label, us, loom, youtube, drive]) =>
				`<tr><td>${esc(label)}</td><td class="us">${us}</td><td>${loom}</td><td>${youtube}</td><td>${drive}</td></tr>`,
		)
		.join(
			"",
		)}</tbody></table><div class="foot">¹ The watch page, transcript and comments need a company account; the Unlisted YouTube video itself plays for anyone who has its YouTube link.<br>Comparison as of Dec 2026. Loom is a trademark of its owner; not affiliated.</div></body></html>`;
}
