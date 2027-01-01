// Server-only project defaults. Only the binding and creation-time settings are saved. The network
// allow-lists always come from the current deployment, never an old document or a browser request.
import { arr, bool, checkValue, int, obj, opt, type Static, str } from "@earendil-works/pi-roam/v1";
import { DEFAULT_SETTINGS, HostPattern, ImageBuildId, InternalEndpoints, type SandboxSettings } from "./contract.ts";
import { tcpHosts } from "./internal.ts";
import type { Remote } from "./remote.ts";
import { normalSettings } from "./settings.ts";

const Profile = obj({
	project: str({ min: 1, max: 200, pattern: "^[a-zA-Z0-9_-]+$" }),
	imageBuildId: ImageBuildId,
	followImage: opt(bool()),
	workLayout: opt(bool()),
	allowedHosts: opt(arr(HostPattern, { max: 200 })),
	internalEndpoints: InternalEndpoints,
	tcpEndpoints: InternalEndpoints,
	memory: opt(int({ min: 256, max: 65536 })),
	cpus: opt(int({ min: 1, max: 64 })),
	disk: opt(int({ min: 1, max: 1024 })),
	idleMinutes: opt(int({ min: 0, max: 10080 })),
});
const Profiles = arr(Profile, { max: 256 });
export type Profiles = ReadonlyMap<string, Static<typeof Profile>>;

/** A profile never turns on provisioning. Require the project to be opted in separately. */
export function readProfiles(text: string | undefined, projects: ReadonlySet<string>, remote?: Remote): Profiles {
	const result = new Map<string, Static<typeof Profile>>();
	if (text === undefined) return result;
	try {
		const rows: Static<typeof Profiles> = JSON.parse(text);
		if (checkValue(Profiles, rows)) throw new Error();
		for (const row of rows) {
			if (!projects.has(row.project) || result.has(row.project)) throw new Error();
			if (row.workLayout && !remote) throw new Error();
			// Only remote roots are disposable. Require an explicit pin, never a tag or the first remote default.
			if (row.followImage && (!row.imageBuildId || !remote?.images.includes(row.imageBuildId))) throw new Error();
			const { allowedHosts, internalEndpoints } = normalSettings({
				...DEFAULT_SETTINGS,
				secrets: [],
				allowedHosts: row.allowedHosts ?? DEFAULT_SETTINGS.allowedHosts,
				internalEndpoints: row.internalEndpoints ?? [],
			});
			tcpHosts(row.tcpEndpoints ?? [], internalEndpoints);
			result.set(row.project, { ...row, allowedHosts, internalEndpoints: internalEndpoints ?? [] });
		}
		return result;
	} catch {
		throw new Error(
			"gondolin: invalid PI_ROAM_GONDOLIN_PROFILES; check fields, endpoints and unique opted-in project IDs",
		);
	}
}

/** No private network authority in a make input. Never pass through unrecognized fields. */
export function sessionInput(profile: Static<typeof Profile>) {
	const settings = { ...DEFAULT_SETTINGS, secrets: [] };
	return {
		...(profile.imageBuildId ? { imageBuildId: profile.imageBuildId } : {}),
		settings: {
			...settings,
			allowedHosts: [],
			memory: profile.memory ?? settings.memory,
			cpus: profile.cpus ?? settings.cpus,
			disk: profile.disk ?? settings.disk,
			idleMinutes: profile.idleMinutes ?? settings.idleMinutes,
		},
	};
}

/** Settings and VM starts use the same policy. A removed profile grants nothing, even on an old VM. */
export function effective(settings: SandboxSettings, profiles: Profiles): SandboxSettings {
	if (!settings.profile) return settings;
	const profile = profiles.get(settings.profile.project);
	return {
		...settings,
		// Never rebase a persistent local disk or rewrite a saved pin. checkRemote still checks placement at boot.
		...(settings.remoteId && profile?.followImage ? { imageBuildId: profile.imageBuildId } : {}),
		allowedHosts: profile?.allowedHosts ?? [],
		internalEndpoints: profile?.internalEndpoints ?? [],
		tcpEndpoints: profile?.tcpEndpoints ?? [],
	};
}
