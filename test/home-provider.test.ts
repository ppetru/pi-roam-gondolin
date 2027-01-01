// Exercise the exact open/close sequence of the remote SDK, without a VM or host permissions.
import assert from "node:assert/strict";
import { mkdtemp, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it, type TestContext } from "node:test";
import { RealFSProvider } from "@earendil-works/gondolin";
import { privateHome } from "../home-provider.ts";

async function home(t: TestContext) {
	const dir = await mkdtemp(join(tmpdir(), "home-test-"));
	const life = new AbortController();
	t.after(async () => {
		life.abort();
		await rm(dir, { recursive: true, force: true });
	});
	const provider = new RealFSProvider(dir);
	const hooks = privateHome(provider, life.signal);
	return { dir, provider, life, hooks };
}

it("writes Git-style read-only objects on the creating descriptor; release ends it", async (t) => {
	const { dir, provider, hooks } = await home(t);
	const created = await provider.open("/object", "w", 0o444);
	await created.close();
	for (const [offset, part] of ["abc", "def"].entries()) {
		const writer = await provider.open("/object", "r+");
		assert.equal(writer, created);
		await writer.write(Buffer.from(part), 0, 3, offset * 3);
		await writer.close();
	}
	hooks.after({ op: "release", path: "/other/object" });
	assert.equal(created.closed, false);
	assert.equal((await stat(join(dir, "object"))).mode & 0o222, 0);
	assert.equal(await readFile(join(dir, "object"), "utf8"), "abcdef");
	await hooks.after({ op: "release", path: "/root/object" });
	assert.equal(created.closed, true);
});

it("never writes through a retained descriptor after name replacement; drains outstanding operations on stop", async (t) => {
	const { dir, provider, life } = await home(t);
	const created = await provider.open("/x", "w", 0o444);
	await created.close();
	const writer = await provider.open("/x", "r+");
	await rename(join(dir, "x"), join(dir, "original"));
	await writeFile(join(dir, "x"), "new");
	await assert.rejects(provider.open("/x", "r+"), { code: "ESTALE" });
	life.abort();
	assert.equal(created.closed, false);
	await writer.close();
	assert.equal(created.closed, true);
	await assert.rejects(provider.open("/x", "r+"), { name: "AbortError" });
	assert.equal(await readFile(join(dir, "x"), "utf8"), "new");
});

it("bounds simultaneous read-only creates, not normal writes", async (t) => {
	const { provider } = await home(t);
	const results = await Promise.allSettled(
		Array.from({ length: 129 }, async (_, i) => {
			const handle = await provider.open(`/item-${i}`, "w", 0o444);
			await handle.close();
		}),
	);
	const failed = results.filter((r) => r.status === "rejected");
	assert.equal(failed.length, 1);
	assert.equal(failed[0]!.reason.code, "EMFILE");
	const normal = await provider.open("/regular", "w", 0o600);
	await normal.close();
	assert.equal(normal.closed, true);
});
