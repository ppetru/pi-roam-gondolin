import assert from "node:assert/strict";
import { it } from "node:test";
import { Machine, ThisDevice } from "@earendil-works/pi-roam/v1/environments";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { Sandbox } from "../contract.ts";
import { problemOf } from "../runtime.ts";
import { CAPACITY } from "../sandboxes.ts";
import { atCapacity, checkMachines, managed, managedProjects, placementFailure } from "../session-sandboxes.ts";

it("opts in direct child sessions only, and never enables a wildcard", () => {
	const projects = managedProjects(" dev,shared,dev ");
	const place = { parent: "dev", kind: SessionWorkspace.name };
	assert.equal(managed(managedProjects(undefined), place), false);
	assert.equal(managed(projects, place), true);
	assert.equal(managed(projects, { ...place, parent: "dev-other" }), false);
	assert.equal(managed(projects, { ...place, parent: null }), false);
	assert.equal(managed(projects, { ...place, kind: "project" }), false);
	assert.throws(() => managedProjects("*"), /invalid workspace ID/);
});

it("checks exclusive Work on a session-local target, including on restart", () => {
	const own = { kind: Sandbox.name, implements: Machine.name, depth: 0, ticks: ["work"] };
	checkMachines({}, "mine", false);
	checkMachines({ mine: own }, "mine", true);
	assert.throws(() => checkMachines({}, "mine", true), /unavailable/);
	for (const invalid of [{ depth: 1 }, { kind: ThisDevice.name }, { ticks: ["read"] }, { implements: "other" }]) {
		assert.throws(() => checkMachines({ mine: { ...own, ...invalid } }, "mine", true), /unavailable/);
	}
	for (const kind of [Sandbox.name, ThisDevice.name, "example.ssh"]) {
		const other = { ...own, kind, depth: 1 };
		assert.throws(() => checkMachines({ other }, "mine", false), /another machine/);
		assert.throws(() => checkMachines({ mine: own, other }, "mine", true), /another machine/);
		checkMachines({ mine: own, other: { ...other, ticks: ["read"] } }, "mine", true);
	}
});

it("recovers placement only for a capacity refusal on this start", () => {
	const denied = { phase: "stopped" as const, since: 71, problem: problemOf(new Error(CAPACITY)) };
	assert.equal(atCapacity(denied, 71), true);
	assert.equal(atCapacity(denied, 72), false);
	assert.equal(atCapacity(undefined, 71), false);
	assert.equal(atCapacity({ ...denied, phase: "running" }, 71), false);
	assert.equal(atCapacity({ ...denied, problem: null }, 71), false);
	assert.equal(atCapacity({ ...denied, problem: problemOf(new Error("unavailable")) }, 71), false);
});

it("returns a first send only on a fresh startup problem, never at capacity or on a planned stop", () => {
	const failed = { phase: "stopped" as const, since: 63, problem: problemOf(new Error("launcher offline")) };
	assert.equal(placementFailure(failed, 63), true);
	assert.equal(placementFailure(failed, 64), false);
	assert.equal(placementFailure(undefined, 63), false);
	assert.equal(placementFailure({ ...failed, phase: "starting" }, 63), false);
	assert.equal(placementFailure({ ...failed, problem: null }, 63), false);
	assert.equal(placementFailure({ ...failed, problem: problemOf(new Error(CAPACITY)) }, 63), false);
});
