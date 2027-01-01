// Server-only. The launcher and the approved builds are deployment configuration, never sandbox inputs.
import { isAbsolute } from "node:path";
import type { Vmm } from "./backend.ts";
import { BUILD_ID, type SandboxSettings } from "./contract.ts";
import { within } from "./settings.ts";

export type Remote = {
	readonly id: string;
	readonly command: readonly string[];
	readonly vmm: Vmm;
	readonly images: readonly string[];
	readonly homePolicy?: string;
};

/** A missing variable means local. A malformed one must never start local VMs by accident. */
export function remoteOf(env: NodeJS.ProcessEnv = process.env): Remote | undefined {
	const text = env.PI_ROAM_GONDOLIN_REMOTE;
	if (text === undefined) {
		if (/^(1|true)$/i.test(env.GONDOLIN_NATIVE_REMOTE?.trim() ?? ""))
			throw new Error("gondolin: configure PI_ROAM_GONDOLIN_REMOTE instead of GONDOLIN_NATIVE_REMOTE");
		return undefined;
	}
	let value: Partial<Remote> | null;
	try {
		value = JSON.parse(text);
	} catch {
		value = null;
	}
	if (
		!value ||
		Object.keys(value).some((key) => !["id", "command", "images", "vmm", "homePolicy"].includes(key)) ||
		typeof value.id !== "string" ||
		!/^[a-zA-Z0-9_-]{1,64}$/.test(value.id) ||
		(value.homePolicy !== undefined &&
			(typeof value.homePolicy !== "string" || !isAbsolute(value.homePolicy) || value.homePolicy.includes("\0"))) ||
		!Array.isArray(value.command) ||
		!value.command.length ||
		!value.command.every((arg) => typeof arg === "string" && arg.trim() && !arg.includes("\0")) ||
		!(value.vmm === "krun" || value.vmm === "qemu") ||
		!Array.isArray(value.images) ||
		!value.images.length ||
		!value.images.every((id) => typeof id === "string" && BUILD_ID.test(id))
	) {
		throw new Error(
			"gondolin: invalid PI_ROAM_GONDOLIN_REMOTE (expected id, command array, vmm, images array and optional absolute homePolicy)",
		);
	}
	return {
		id: value.id,
		command: value.command,
		vmm: value.vmm,
		images: value.images,
		...(value.homePolicy ? { homePolicy: value.homePolicy } : {}),
	};
}

/** Never move a saved sandbox between trust domains or let a folder replace its private home. */
export function checkRemote(
	remote: Remote | undefined,
	settings: Pick<SandboxSettings, "remoteId" | "imageBuildId" | "mounts">,
): void {
	if (remote?.id !== settings.remoteId)
		throw new Error("gondolin: the saved sandbox requires its original execution host");
	if (!remote) return;
	if (!settings.imageBuildId || !remote.images.includes(settings.imageBuildId))
		throw new Error("gondolin: image not approved on this remote host");
	if (settings.mounts.some(({ guest }) => within(guest, "/root")))
		throw new Error("gondolin: /root is reserved for the remote sandbox home");
}
