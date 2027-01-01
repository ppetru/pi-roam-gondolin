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
	const parts = /^(https?):\/\/([a-z0-9.-]+):([1-9][0-9]{0,4})=([0-9.]+)$/.exec(text.toLowerCase());
	if (!parts) return undefined;
	const [, protocol, hostname, port, ip] = parts;
	if (protocol !== "http" && protocol !== "https") return undefined;
	if (Number(port) > 65535 || hostname.length > 253) return undefined;
	if (!hostname.split(".").every((label) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))) return undefined;
	// Use a DNS name, not a numeric address or one of its URL aliases.
	if (!/(?:^|\.)[a-z][a-z0-9-]*$/.test(hostname)) return undefined;
	const octets = ip.split(".");
	if (octets.length !== 4 || !octets.every((n) => /^(0|[1-9][0-9]{0,2})$/.test(n) && Number(n) <= 255))
		return undefined;
	const [a, b] = octets.map(Number);
	if (!(a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168))) return undefined;
	return { protocol, hostname, port: Number(port), ip };
}
