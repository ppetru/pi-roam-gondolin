// A private HTTP(S) destination is an exact origin plus an address pin. Shared between the form, the server
// validating a change, and the VM's policy. Never feed an unchecked string to Gondolin's host pattern matcher.
export type InternalEndpoint = {
	readonly protocol: "http" | "https";
	readonly hostname: string;
	readonly port: number;
	readonly ip: string;
};

/** Parse `https://git.example:443=10.0.0.2`. No patterns, credentials, paths, ambiguous numbers or implicit ports. */
export function internalEndpoint(text: string): InternalEndpoint | undefined {
	const match = /^(https?):\/\/(.*)$/.exec(text.toLowerCase());
	if (!match) return undefined;
	const protocol = match[1];
	if (protocol !== "http" && protocol !== "https") return undefined;
	const endpoint = privateTarget(match[2]);
	return endpoint ? { protocol, ...endpoint } : undefined;
}

/** The shared name:port=ip portion of a private grant. */
function privateTarget(text: string) {
	const parts = /^([a-z0-9.-]+):([1-9][0-9]{0,4})=([0-9.]+)$/.exec(text.toLowerCase());
	if (!parts) return undefined;
	const [, hostname, port, ip] = parts;
	if (Number(port) > 65535 || hostname.length > 253) return undefined;
	if (!hostname.split(".").every((label) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))) return undefined;
	// Use a DNS name, not a numeric address or one of its URL aliases.
	if (!/(?:^|\.)[a-z][a-z0-9-]*$/.test(hostname)) return undefined;
	const octets = ip.split(".");
	if (octets.length !== 4 || !octets.every((n) => /^(0|[1-9][0-9]{0,2})$/.test(n) && Number(n) <= 255))
		return undefined;
	const [a, b] = octets.map(Number);
	if (!(a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168))) return undefined;
	return { hostname, port: Number(port), ip };
}

/** Raw, daemon-side TCP tunnels. Always a single guest port to the same port on a fixed RFC1918 address.
 * Do not let a raw rule supersede a pinned HTTP origin or reach its service under a different alias. */
export function tcpHosts(endpoints: readonly string[], http: readonly string[] = []): Record<string, string> {
	const pins = http.map(internalEndpoint);
	const hosts: Record<string, string> = {};
	for (const endpoint of endpoints) {
		const target = privateTarget(endpoint);
		if (!target) throw new Error("gondolin: invalid private TCP endpoint");
		const { hostname, port, ip } = target;
		const key = `${hostname}:${port}`;
		if (
			Object.hasOwn(hosts, key) ||
			pins.some((pin) => pin?.port === port && (pin.hostname === hostname || pin.ip === ip))
		)
			throw new Error("gondolin: conflicting TCP endpoint");
		hosts[key] = `${ip}:${port}`;
	}
	return hosts;
}
