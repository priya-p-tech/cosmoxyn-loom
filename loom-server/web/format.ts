const HOUR = 3600;

function pad(value: number): string {
	return String(value).padStart(2, "0");
}

export function formatTime(sec: number, durationSec: number): string {
	const total = Number.isFinite(sec) ? Math.max(0, Math.floor(sec)) : 0;
	const hours = Math.floor(total / HOUR);
	const minutes = Math.floor((total % HOUR) / 60);
	const seconds = total % 60;
	if (Math.max(total, durationSec) >= HOUR) {
		return `${hours}:${pad(minutes)}:${pad(seconds)}`;
	}
	return `${minutes}:${pad(seconds)}`;
}

export function formatDate(iso: string, locale?: string): string {
	return new Intl.DateTimeFormat(locale, {
		dateStyle: "medium",
		timeStyle: "short",
	}).format(new Date(iso));
}

const UNITS: [Intl.RelativeTimeFormatUnit, number][] = [
	["year", 365 * 24 * HOUR],
	["month", 30 * 24 * HOUR],
	["week", 7 * 24 * HOUR],
	["day", 24 * HOUR],
	["hour", HOUR],
	["minute", 60],
];

export function formatRelative(
	iso: string,
	now: Date = new Date(),
	locale?: string,
): string {
	const elapsed = (now.getTime() - new Date(iso).getTime()) / 1000;
	const format = new Intl.RelativeTimeFormat(locale, { numeric: "auto" });
	for (const [unit, size] of UNITS) {
		if (Math.abs(elapsed) >= size) {
			return format.format(-Math.floor(elapsed / size), unit);
		}
	}
	return format.format(0, "second");
}
