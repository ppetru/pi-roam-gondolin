import assert from "node:assert/strict";
import { it } from "node:test";
import * as gondolin from "@earendil-works/gondolin";
import { maxRunning, Sandboxes, type StartSpec } from "../sandboxes.ts";

it("takes a positive integer or no capacity bound", () => {
	assert.equal(maxRunning(undefined), undefined);
	assert.equal(maxRunning("2"), 2);
	for (const bad of ["", "0", "-1", "1.2", "Infinity", "2 boxes", "9999999999999999999999"])
		assert.throws(() => maxRunning(bad));
});

it("reserves one slot per concurrent start before reading settings and releases failed starts", async () => {
	const pending = Promise.withResolvers<StartSpec>();
	let calls = 0;
	const begin = () => {
		calls++;
		return pending.promise;
	};
	const machines = new Sandboxes({
		maxRunning: 1,
		gondolin,
		root: "/unused",
		backend: () => assert.fail("unexpected launch"),
		image: { ensure: async () => assert.fail("unexpected image") },
		daemonFolder: async () => assert.fail("unexpected daemon"),
		onState: () => {},
		problemOf: () => ({ message: { namespace: "test", key: "failed", params: [] }, details: "failed" }),
	});
	try {
		const started = machines.start("a", begin);
		const joined = machines.start("a", begin);
		await assert.rejects(machines.start("b", begin), /capacity/);
		assert.equal(calls, 1);
		pending.reject(new Error("launch failure"));
		await Promise.all([assert.rejects(started, /launch failure/), assert.rejects(joined, /launch failure/)]);
		await assert.rejects(machines.start("b", begin), /launch failure/);
		assert.equal(calls, 2);
	} finally {
		await machines.close();
	}
});
