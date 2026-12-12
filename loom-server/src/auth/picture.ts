const PICTURE_URL_MAX = 2048;
const PICTURE_HOST_SUFFIX = ".googleusercontent.com";

export function safePictureUrl(raw: string | null | undefined): string | null {
	if (typeof raw !== "string" || raw === "" || raw.length > PICTURE_URL_MAX) {
		return null;
	}
	let url: URL;
	try {
		url = new URL(raw);
	} catch {
		return null;
	}
	if (
		url.protocol !== "https:" ||
		url.username !== "" ||
		url.password !== "" ||
		url.port !== "" ||
		!url.hostname.endsWith(PICTURE_HOST_SUFFIX) ||
		url.hostname.length <= PICTURE_HOST_SUFFIX.length
	) {
		return null;
	}
	return url.href.length > PICTURE_URL_MAX ? null : url.href;
}
