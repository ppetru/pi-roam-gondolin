// A local build is selected once, never fetched, and never silently replaced under a saved disk.
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import * as gondolin from "@earendil-works/gondolin";
import { changed } from "../agent-tools.ts";
import { DEFAULT_SETTINGS } from "../contract.ts";
import { guestArchOf, localImage } from "../image.ts";
import { type Gondolin, Sandboxes } from "../sandboxes.ts";
import { replaceSettings } from "../store.ts";

const id = "1d86e7c2-9d2d-52ba-9985-152b988442a3";
const record = {
	source: "build-id" as const,
	selector: id,
	buildId: id,
	arch: guestArchOf(process.arch),
	assetDir: "/store/image",
};

it("selects only the requested local build and architecture, never a path or tag", () => {
	const builder = { resolveImageSelector: () => record };
	assert.equal(localImage(builder, id), record.assetDir);
	for (const selector of ["", "local:latest", "https://example.com/image", "../image", `/tmp/${id}`]) {
		assert.throws(() => localImage(builder, selector), /expected a local image/);
	}
	assert.throws(
		() => localImage({ resolveImageSelector: () => ({ ...record, source: "path" }) }, id),
		/expected local image/,
	);
	assert.throws(
		() => localImage({ resolveImageSelector: () => ({ ...record, buildId: "another" }) }, id),
		/expected local image/,
	);
	assert.throws(
		() => localImage(builder, id, record.arch === "x86_64" ? "aarch64" : "x86_64"),
		/expected local image/,
	);
});

it("keeps the original build across settings edits without making it an agent input", () => {
	const draft = structuredClone(DEFAULT_SETTINGS);
	const pinned = { ...draft, imageBuildId: id };
	assert.throws(() => replaceSettings(draft, pinned, true), /only be chosen/);
	replaceSettings(draft, pinned, false);
	const edit = changed(draft, { cpus: 4 }, undefined);
	assert.equal("imageBuildId" in edit, false);
	replaceSettings(draft, { ...edit, secrets: [] }, true);
	replaceSettings(draft, DEFAULT_SETTINGS, false);
	assert.equal(draft.imageBuildId, id);
	assert.throws(() => replaceSettings(draft, { ...pinned, imageBuildId: "different" }, false), /only be chosen/);
});

it("uses the local build for the disk and VM, preserves the disk on failure and rebuilds only on reset", async () => {
	const root = await mkdtemp(join(tmpdir(), "sandbox-image-"));
	let available = true;
	const created: gondolin.VMOptions[] = [];
	const stand = {
		...gondolin,
		resolveImageSelector: () => {
			if (!available) throw new Error("local build missing");
			return record;
		},
		VM: {
			create: async (options: gondolin.VMOptions) => {
				created.push(options);
				return {
					start: async () => {},
					close: async () => {},
					exec: async () => {},
					checkpoint: async (path: string) => writeFile(path, "new"),
				};
			},
		},
	} as unknown as Gondolin;
	const boxes = new Sandboxes({
		root,
		gondolin: stand,
		backend: () => ({ vmm: "krun", problem: undefined }),
		image: { ensure: async () => assert.fail("unexpected default image") },
		daemonFolder: async () => root,
		onState: () => {},
		problemOf: (error) => ({ message: { namespace: "test", key: "failure", params: [] }, details: String(error) }),
	});
	const start = () =>
		boxes.start("sample", async () => ({
			settings: { ...DEFAULT_SETTINGS, imageBuildId: id },
			mounts: [],
			secrets: {},
			label: "test",
		}));
	try {
		await start();
		await boxes.stop("sample");
		assert.deepEqual(
			created.map((o) => o.sandbox?.imagePath),
			[record.assetDir, record.assetDir],
		);
		const disk = created[1]!.sandbox!.rootDiskPath!;
		await writeFile(disk, "work");
		available = false;
		await assert.rejects(start(), /local build missing/);
		available = true;
		await start();
		await boxes.stop("sample");
		assert.equal(await readFile(disk, "utf8"), "work");
		const facts = join(root, "sandboxes", "sample", "disk.json");
		await writeFile(facts, JSON.stringify({ image: "another" }));
		await assert.rejects(start(), /matching image/);
		await rm(facts);
		await assert.rejects(start(), /matching image/);
		assert.equal(await readFile(disk, "utf8"), "work");
		assert.equal(created.length, 3);
		await boxes.reset("sample");
		await start();
		assert.equal(await readFile(disk, "utf8"), "new");
		assert.equal(created.length, 5);
		assert.ok(created.every((o) => o.sandbox?.imagePath === record.assetDir));
	} finally {
		await boxes.close();
		await rm(root, { recursive: true, force: true });
	}
});
