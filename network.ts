// Every VM the plugin starts gets an explicit HTTP(S) allow-list through Gondolin's declarative policy
// (`createHttpHooks`), never Gondolin's defaults: without hooks Gondolin lets a guest reach every public host (its
// documented default: the CLI without `--allow-host`, the SDK without `allowedHosts`), and without a network device
// (`netEnabled: false`) Gondolin 0.15.0's krun runner hands the guest the host's own sockets (libkrun's socket
// impersonation). So the list is never empty either: no host allowed is one host that never resolves
// (`DENY_ALL_HOST`, RFC 6761's `.invalid`), and the daemon's wire default for a missing list (`["*"]`) can never apply.
// `vmOptions` refuses options that don't carry such a policy, at every `VM.create`.

import type { HttpIpAllowInfo, VMOptions } from "@earendil-works/gondolin";
import { internalEndpoint } from "./internal.ts";

/** The one host of a list that allows none: it never resolves, so a request to it fails upstream too. */
export const DENY_ALL_HOST = "deny-all.invalid";

/** What `createHttpHooks` takes and gives, as the policy needs it. */
export type HookMaker = (options: {
	readonly allowedHosts: string[];
	readonly secrets: Record<string, { readonly hosts: string[]; readonly value: string }>;
	readonly blockInternalRanges: boolean;
	readonly allowedInternalHosts?: string[];
	readonly isIpAllowed?: (info: HttpIpAllowInfo) => boolean;
}) => { readonly httpHooks: NonNullable<VMOptions["httpHooks"]>; readonly env: Record<string, string> };

/** A VM's network policy: its hooks, the guest's environment (secrets' placeholders), and the list it allows. */
export type Policy = {
	readonly httpHooks: NonNullable<VMOptions["httpHooks"]>;
	readonly env: Record<string, string>;
	readonly allowedHosts: readonly string[];
};

/** The hooks made by `policyOf`: what `vmOptions` checks a VM's hooks against. */
const MADE = new WeakSet<object>();

/**
 * The policy allowing `allowedHosts` (none: `DENY_ALL_HOST` alone), with `secrets` (values by name, each for its
 * hosts). Internal addresses stay blocked except for explicitly pinned private endpoints.
 */
export function policyOf(
	createHttpHooks: HookMaker,
	allowedHosts: readonly string[],
	secrets: Record<string, { readonly hosts: string[]; readonly value: string }> = {},
	internalEndpoints: readonly string[] = [],
): Policy {
	const list = allowedHosts.length === 0 ? [DENY_ALL_HOST] : [...allowedHosts];
	const pins = internalEndpoints.map((text) => {
		const pin = internalEndpoint(text);
		if (!pin) throw new Error("gondolin: invalid private endpoint");
		return pin;
	});
	const hosts = new Set(pins.map((pin) => pin.hostname));
	// The SDK's internal exception is host-wide. Narrow it to the exact protocol, address and port even
	// when the public list includes '*'. No callbacks or controller round trips for ordinary sandboxes.
	const { httpHooks, env } = createHttpHooks({
		allowedHosts: list,
		secrets,
		blockInternalRanges: true,
		...(pins.length
			? {
					allowedInternalHosts: [...hosts],
					isIpAllowed: ({ hostname, protocol, port, ip }) => {
						const name = hostname.toLowerCase().replace(/\.$/, "");
						return (
							!hosts.has(name) ||
							pins.some(
								(pin) =>
									pin.hostname === name && pin.protocol === protocol && pin.port === port && pin.ip === ip,
							)
						);
					},
				}
			: {}),
	});
	MADE.add(httpHooks);
	return { httpHooks, env, allowedHosts: list };
}

/** `options` for `VM.create`, refused unless they carry hooks of `policyOf` and keep the VM's network device. */
export function vmOptions(options: VMOptions): VMOptions {
	if (options.httpHooks === undefined || !MADE.has(options.httpHooks)) {
		throw new Error("gondolin: a VM starts only with the plugin's network policy (policyOf)");
	}
	if (options.sandbox?.netEnabled === false) {
		throw new Error("gondolin: a VM never starts without its network device (krun would hand it the host's sockets)");
	}
	return options;
}
