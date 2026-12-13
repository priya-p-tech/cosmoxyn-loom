// The orchestrator: scene order, root-level crossfades and the burned-in
// captions. Scenes never fade themselves out; the next scene fades in on top.
(() => {
	const { el, css, show, seg, clamp, ease } = V;
	const scenes = [];
	const captions = [];

	// spec: { id, start, end, fade, build(root, manifest), update(lt),
	//         captions: [[from, to, html], ...] }
	// Caption times are scene-local seconds. One style, always at the bottom.
	V.scene = (spec) => {
		scenes.push(spec);
		for (const [from, to, html] of spec.captions || []) {
			captions.push({ from: spec.start + from, to: spec.start + to, html });
		}
	};

	let captionRoot;
	let captionBox;
	let captionText = "";

	V.duration = () => Math.max(...scenes.map((s) => s.end));
	V.scenes = () =>
		scenes.map((s) => ({ id: s.id, start: s.start, end: s.end }));
	V.captionsAt = () =>
		captions.map((c) => ({
			from: c.from,
			to: c.to,
			text: c.html.replace(/<[^>]+>/g, ""),
		}));

	V.boot = async () => {
		const manifest = await V.loadAssets();
		const frame = document.getElementById("frame");
		scenes.sort((a, b) => a.start - b.start);
		for (const [index, scene] of scenes.entries()) {
			scene.root = el("div", "scene", frame);
			scene.root.style.zIndex = String(index + 1);
			scene.build(scene.root, manifest);
		}
		captionRoot = el("div", "", frame);
		captionRoot.id = "captions";
		captionBox = el("div", "caption", captionRoot);
		show(captionBox, 0);
		const images = [...document.querySelectorAll("img")];
		await Promise.all(
			images.map((img) =>
				img.decode().catch(() => {
					throw new Error(`image failed: ${img.src}`);
				}),
			),
		);
		await document.fonts.ready;
		window.__ready = true;
	};

	function updateCaptions(t) {
		const c = captions.find((x) => t >= x.from - 0.001 && t < x.to);
		if (!c) {
			show(captionBox, 0);
			return;
		}
		const html = `<span>${c.html}</span>`;
		if (html !== captionText) {
			captionBox.innerHTML = html;
			captionText = html;
		}
		const fin = ease.out(seg(t, c.from, c.from + 0.28));
		const fout = 1 - seg(t, c.to - 0.22, c.to);
		css(captionBox, { transform: `translateY(${(1 - fin) * 16}px)` });
		show(captionBox, Math.min(fin, fout));
	}

	window.__setTime = (t) => {
		for (const scene of scenes) {
			const lt = t - scene.start;
			const visible = t >= scene.start && t < scene.end;
			if (!visible) {
				show(scene.root, 0);
				continue;
			}
			const fade = scene.fade ?? 0.4;
			show(scene.root, fade > 0 ? ease.inOut(clamp(lt / fade)) : 1);
			scene.update(lt);
		}
		updateCaptions(t);
	};
})();
