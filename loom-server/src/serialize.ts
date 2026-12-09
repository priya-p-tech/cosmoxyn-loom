import type { UserDoc } from "./db.js";

export interface UserJson {
	id: string;
	email: string;
	name: string | null;
	pictureUrl: string | null;
}

export function toUserJson(user: UserDoc): UserJson {
	return {
		id: user._id.toHexString(),
		email: user.email,
		name: user.name,
		pictureUrl: user.pictureUrl,
	};
}
