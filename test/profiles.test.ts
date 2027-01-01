import assert from "node:assert/strict";
import { it } from "node:test";
import { sessionOf } from "@earendil-works/pi-roam/v1";
import { ids } from "@earendil-works/pi-roam/v1/testing";
import { DEFAULT_SETTINGS } from "../contract.ts";
import { tcpHosts } from "../internal.ts";
import { effective, readProfiles, sessionInput } from "../profiles.ts";
import { checkRemote, type Remote } from "../remote.ts";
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

it("takes raw TCP only as exact, non-overlapping server mappings", () => {
	const rule = "db.example:5432=10.0.0.3";
	const text = (...tcpEndpoints: string[]) => JSON.stringify([{ ...row, tcpEndpoints }]);
	const profiles = readProfiles(text(rule), projects);
	const settings = effective({ ...DEFAULT_SETTINGS, profile }, profiles);
	assert.deepEqual(tcpHosts(settings.tcpEndpoints ?? []), { "db.example:5432": "10.0.0.3:5432" });
	assert.deepEqual(effective(settings, new Map()).tcpEndpoints, []);
	assert.throws(
		() => replaceSettings({ ...DEFAULT_SETTINGS }, { ...DEFAULT_SETTINGS, tcpEndpoints: [rule] }, false),
		/only come from the server/,
	);
	for (const other of [
		"db.example=10.0.0.3",
		"db.example:5432=10.0.0.3:22",
		"DB.example:5432=10.0.0.4",
		"*.example:5432=10.0.0.3",
		"127.0.0.1:5432=10.0.0.3",
		"other:1=127.0.0.1",
		"other:1=169.254.169.254",
		"git.example:443=10.0.0.3",
		"alias.example:443=10.0.0.2",
	]) {
		assert.throws(() => readProfiles(text(rule, other), projects), /invalid PI_ROAM_GONDOLIN_PROFILES/, other);
	}
});

it("tracks only an explicitly approved remote profile build and keeps the original pin", () => {
	const next = "2d86e7c2-9d2d-52ba-9985-152b988442a3";
	const remote: Remote = { id: "compute", command: ["launcher"], vmm: "krun", images: [next] };
	const updated = { ...row, followImage: true, imageBuildId: next };
	const text = JSON.stringify([updated]);
	for (const invalid of [
		{ ...updated, imageBuildId: undefined },
		{ ...updated, followImage: "yes" },
		{ ...row, followImage: true },
	]) {
		assert.throws(
			() => readProfiles(JSON.stringify([invalid]), projects, remote),
			/invalid PI_ROAM_GONDOLIN_PROFILES/,
		);
	}
	assert.throws(() => readProfiles(text, projects), /invalid PI_ROAM_GONDOLIN_PROFILES/);
	const profiles = readProfiles(text, projects, remote);
	const local = { ...DEFAULT_SETTINGS, profile, imageBuildId: row.imageBuildId };
	const saved = { ...local, remoteId: remote.id };
	const current = effective(saved, profiles);
	assert.equal(current.imageBuildId, next);
	checkRemote(remote, current);
	assert.throws(() => checkRemote({ ...remote, id: "different" }, current), /execution host/);
	assert.equal(effective(local, profiles).imageBuildId, row.imageBuildId);
	assert.equal(effective({ ...saved, profile: undefined }, profiles).imageBuildId, row.imageBuildId);
	const pinned = readProfiles(JSON.stringify([{ ...updated, followImage: false }]), projects, remote);
	assert.equal(effective(saved, pinned).imageBuildId, row.imageBuildId);
	assert.throws(() => checkRemote(remote, effective(saved, pinned)), /not approved/);
	assert.equal(saved.imageBuildId, row.imageBuildId);
});

it("enables the fixed work layout only on a remote profile", () => {
	const remote: Remote = { id: "compute", command: ["launcher"], vmm: "krun", images: [row.imageBuildId] };
	const text = (workLayout: unknown) => JSON.stringify([{ ...row, workLayout }]);
	assert.throws(() => readProfiles(text(true), projects));
	assert.throws(() => readProfiles(text("/tmp"), projects, remote));
	assert.equal(readProfiles(text(true), projects, remote).get(project)?.workLayout, true);
	assert.equal(readProfiles(text(undefined), projects, remote).get(project)?.workLayout, undefined);
});
