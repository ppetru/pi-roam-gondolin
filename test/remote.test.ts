import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import * as gondolin from "@earendil-works/gondolin";
import { changed } from "../agent-tools.ts";
import { DEFAULT_SETTINGS } from "../contract.ts";
import { remoteHome } from "../home-policy.ts";
import { checkRemote, type Remote, remoteOf } from "../remote.ts";
import { type Gondolin, Sandboxes } from "../sandboxes.ts";
import { replaceSettings } from "../store.ts";

const imageBuildId = "1d86e7c2-9d2d-52ba-9985-152b988442a3";
const remote: Remote = {
	id: "vm-host",
	command: ["ssh", "-T", "vm-host", "gondolind"],
	vmm: "krun",
	images: [imageBuildId],
};
const settings = { ...DEFAULT_SETTINGS, remoteId: remote.id, imageBuildId };

it("takes a remote launcher only from explicit, complete server configuration", () => {
	const parse = (data: unknown) => remoteOf({ PI_ROAM_GONDOLIN_REMOTE: JSON.stringify(data) });
	assert.equal(remoteOf({}), undefined);
	assert.deepEqual(parse(remote), remote);
	for (const bad of [
		null,
		"",
		{},
		{ id: "" },
		{ id: "../a" },
		{ vmm: "other" },
		{ command: "ssh host" },
		{ command: [] },
		{ homePolicy: null },
		{ homePolicy: "relative" },
		{ homePolicy: ["/bin/true"] },
		{ homePolicy: "/bad\0path" },
		{ command: [null] },
		{ images: ["/dir"] },
		{ images: ["name:latest"] },
		{ images: [] },
		{ image: "tag" },
	]) {
		assert.throws(
			() =>
				parse(
					typeof bad !== "object" || bad === null || Object.keys(bad).length === 0 ? bad : { ...remote, ...bad },
				),
			/PI_ROAM_GONDOLIN_REMOTE/,
		);
	}
	assert.throws(() => remoteOf({ GONDOLIN_NATIVE_REMOTE: "true" }), /PI_ROAM_GONDOLIN_REMOTE/);
});

it("refuses implicit migration, unapproved builds and overlays of the private home", () => {
	checkRemote(remote, settings);
	assert.throws(() => checkRemote(undefined, settings), /execution host/);
	assert.throws(() => checkRemote(remote, DEFAULT_SETTINGS), /execution host/);
	assert.throws(() => checkRemote({ ...remote, id: "different" }, settings), /execution host/);
	assert.throws(() => checkRemote({ ...remote, images: [] }, settings), /not approved/);
	for (const guest of ["/root", "/root/sub"])
		assert.throws(
			() => checkRemote(remote, { ...settings, mounts: [{ guest, host: "/srv", writable: false }] }),
			/reserved/,
		);
	const draft = structuredClone(DEFAULT_SETTINGS);
	assert.throws(() => replaceSettings(draft, { ...settings, remoteId: "different" }, true, remote), /placement/);
	assert.throws(() => replaceSettings(draft, { ...settings, imageBuildId: "different" }, true, remote), /placement/);
	replaceSettings(draft, settings, true, remote);
	assert.equal("remoteId" in changed(draft, {}, undefined), false);
	replaceSettings(draft, DEFAULT_SETTINGS, true, remote);
	assert.deepEqual(draft, settings);
});

it("shares a single start, keeps distinct homes through controller replacement and never starts locally", async () => {
	const root = await mkdtemp(join(tmpdir(), "remote-test-"));
	const created: gondolin.VMOptions[] = [];
	const stand = {
		...gondolin,
		VM: {
			create: async (options: gondolin.VMOptions) => {
				created.push(options);
				return { start: async () => {}, close: async () => {}, exec: async () => {} };
			},
		},
	} as unknown as Gondolin;
	const manager = () =>
		new Sandboxes({
			root,
			gondolin: stand,
			remote,
			backend: () => assert.fail("local backend"),
			image: { ensure: async () => assert.fail("local image") },
			daemonFolder: async () => root,
			onState: () => {},
			problemOf: (error) => ({ message: { namespace: "test", key: "failure", params: [] }, details: String(error) }),
		});
	let boxes = manager();
	const home = join(root, "sandboxes", "a", "home");
	const saved = join(home, "data");
	const start = (id: string) => boxes.start(id, async () => ({ settings, mounts: [], secrets: {}, label: id }));
	try {
		await assert.rejects(start("a"), /ENOENT/);
		await boxes.initialize("a");
		await boxes.initialize("b");
		await Promise.all([start("a"), start("a"), start("b")]);
		assert.equal(created.length, 2);
		for (const options of created) {
			assert.equal(options.native?.remote, true);
			assert.equal(options.native?.image, imageBuildId);
			assert.equal(options.sandbox?.rootDiskPath, undefined);
			assert.equal(options.sandbox?.imagePath, undefined);
			assert.equal(options.rootfs?.mode, "cow");
			assert.ok(options.httpHooks);
			assert.ok(options.vfs?.mounts?.["/root"]);
		}
		await writeFile(saved, "a");
		await assert.rejects(stat(join(root, "sandboxes", "b", "home", "data")), /ENOENT/);
		await boxes.close();
		boxes = manager();
		await start("a");
		assert.equal(await readFile(saved, "utf8"), "a");
		const reset = boxes.reset("a", true);
		await assert.rejects(start("a"), /storage unavailable/);
		await reset;
		await assert.rejects(stat(saved), /ENOENT/);
		await start("a");
		await boxes.forget("a");
		await assert.rejects(start("a"), /ENOENT/);
	} finally {
		await boxes.close();
		await rm(root, { recursive: true, force: true });
	}
});

it("keeps remote writeback alive through sync but rejects new opens on revocation, even during sync", async (t) => {
	const root = await mkdtemp(join(tmpdir(), "remote-flush-"));
	let provider: gondolin.RealFSProvider;
	let revoke: () => void;
	let revokeDuringSync = false;
	const stand = {
		...gondolin,
		VM: {
			create: async (options: gondolin.VMOptions) => {
				provider = options.vfs?.mounts?.["/root"] as gondolin.RealFSProvider;
				return {
					start: async () => {},
					close: async () => {},
					exec: async (argv: string[]) => {
						if (argv[0] !== "sync") return;
						if (revokeDuringSync) revoke();
						const file = await provider.open("/last", "r+");
						try {
							await file.write(Buffer.from("end"), 0, 3, 0);
						} finally {
							await file.close();
						}
					},
				};
			},
		},
	} as unknown as Gondolin;
	const boxes = new Sandboxes({
		root,
		remote,
		gondolin: stand,
		backend: () => assert.fail("local"),
		image: { ensure: async () => assert.fail("local") },
		daemonFolder: async () => root,
		onState: () => {},
		problemOf: () => assert.fail("unexpected failure"),
	});
	t.after(async () => {
		await boxes.close();
		await rm(root, { recursive: true, force: true });
	});
	for (const id of ["normal", "revoked", "race"]) {
		await boxes.initialize(id);
		await boxes.start(id, async () => ({
			settings,
			mounts: [],
			secrets: {},
			label: id,
			guard: async (_signal, stop) => {
				revoke = stop;
			},
		}));
		const created = await provider!.open("/last", "w", 0o444);
		await created.close();
		revokeDuringSync = id === "race";
		if (id === "revoked") revoke!();
		await boxes.stop(id);
		assert.equal(
			await readFile(join(root, "sandboxes", id, "home", "last"), "utf8"),
			id === "normal" ? "end" : "",
			id,
		);
		await assert.rejects(provider!.open("/last", "r"), { name: "AbortError" });
	}
});

it(
	"runs the configured policy before use, not a guest command, and never initializes at check",
	{ skip: process.platform !== "linux" },
	async (t) => {
		const root = await mkdtemp(join(tmpdir(), "remote-policy-"));
		t.after(() => rm(root, { recursive: true, force: true }));
		const home = join(root, "home with spaces");
		const program = join(root, "policy");
		const policy = remoteOf({
			PI_ROAM_GONDOLIN_REMOTE: JSON.stringify({ ...remote, homePolicy: program }),
		})!.homePolicy;
		await writeFile(
			program,
			`#!/bin/sh
set -eu
[ "$PWD" = / ] && [ -d "$2" ] && [ "$#" = 2 ] || exit 1
case "$1" in
 init) echo ok > "$2/../configured";;
 check) test -f "$2/../configured" || { echo private >&2; exit 1; };;
 *) exit 1;;
esac
`,
			{ mode: 0o700 },
		);
		await assert.rejects(remoteHome(home, policy, "check"), { code: "ENOENT" });
		await remoteHome(home, policy, "init");
		await remoteHome(home, policy, "check");
		await rm(join(root, "configured"));
		await assert.rejects(remoteHome(home, policy, "init"), { code: "EEXIST" });
		await assert.rejects(remoteHome(home, policy, "check"), {
			message: "gondolin: remote home policy failed (check)",
		});
		await rm(program);
		await assert.rejects(remoteHome(join(root, "other"), policy, "init"), /home policy failed/);
		await assert.rejects(stat(join(root, "other")), { code: "ENOENT" });
	},
);
