import assert from "node:assert/strict";
import { it } from "node:test";
import { sessionOf } from "@earendil-works/pi-roam/v1";
import { ids } from "@earendil-works/pi-roam/v1/testing";
import { DEFAULT_SETTINGS } from "../contract.ts";
import { effective, readProfiles, sessionInput } from "../profiles.ts";
import { replaceSettings } from "../store.ts";

const project = ids.workspace("dev");
const profile = { project, session: sessionOf(ids.workspace("session")) };
const projects = new Set([project]);
const pin = "https://git.example:443=10.0.0.2";
const row = {
	project,
	internalEndpoints: [pin],
	allowedHosts: [],
	imageBuildId: "1d86e7c2-9d2d-52ba-9985-152b988442a3",
	memory: 1024,
};

it("takes only validated profiles for explicitly enabled projects", () => {
	assert.equal(readProfiles(undefined, projects).size, 0);
	for (const invalid of [
		{ project: "other" },
		{ mounts: [] },
		{ secrets: [] },
		{ memory: 1 },
		{ cpus: 1.2 },
		{ imageBuildId: "latest" },
		{ remoteId: "other" },
		{ internalEndpoints: ["https://git.example:443=127.0.0.1"] },
		{ allowedHosts: ["bad host"] },
		{ allowedHost: ["*"] },
	]) {
		assert.throws(
			() => readProfiles(JSON.stringify([{ ...row, ...invalid }]), projects),
			/invalid PI_ROAM_GONDOLIN_PROFILES/,
			JSON.stringify(invalid),
		);
	}
	assert.throws(() => readProfiles(JSON.stringify([row, row]), projects));
	assert.throws(() => readProfiles("not json", projects));
});

it("pins creation defaults but never stores network grants or carries them through revocation", () => {
	const profiles = readProfiles(JSON.stringify([row]), projects);
	const input = sessionInput(profiles.get(project)!);
	assert.equal(input.imageBuildId, row.imageBuildId);
	assert.equal(input.settings.memory, 1024);
	assert.equal(input.settings.internalEndpoints, undefined);
	assert.deepEqual(input.settings.allowedHosts, []);
	assert.deepEqual(input.settings.secrets, []);
	const saved = { ...input.settings, profile };
	const current = effective(saved, profiles);
	assert.deepEqual(current.internalEndpoints, [pin]);
	assert.deepEqual(current.allowedHosts, []);
	assert.deepEqual(effective(current, new Map()).internalEndpoints, []);
	assert.equal(effective(DEFAULT_SETTINGS, profiles), DEFAULT_SETTINGS);
	assert.throws(() => replaceSettings({ ...saved }, DEFAULT_SETTINGS, false), /server-managed/);
	assert.throws(() => replaceSettings({ ...DEFAULT_SETTINGS }, saved, true), /server-managed/);
});
