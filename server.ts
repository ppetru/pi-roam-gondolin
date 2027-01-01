import { managedProjects, serveSessionSandboxes } from "./session-sandboxes.ts";
// The plugin on the server: the sandbox kind over its store, the runtime (the VMs and the relay into them), the
// workers' targets, the sandboxes' connector, and the sandbox tools' switches.

import { contribute, defineFacet } from "@earendil-works/pi-roam/v1";
import { switchesValue } from "@earendil-works/pi-roam/v1/harness";
import { MachineHosts } from "@earendil-works/pi-roam/v1/server/environments";
import { serveToolSwitches } from "@earendil-works/pi-roam/v1/server/harness";
import { sandboxConnector } from "./connector.ts";
import { SANDBOX_SWITCHES, SandboxToolsKind } from "./contract.ts";
import { serveDrafts } from "./drafts.ts";
import { gondolinPlugin } from "./plugin.ts";
import { readProfiles } from "./profiles.ts";
import { remoteOf } from "./remote.ts";
import { GondolinRuntime, serveRuntime } from "./runtime.ts";
import { serveSandbox } from "./sandbox.ts";
import { serveStore } from "./store.ts";
import { serveTargets } from "./targets.ts";

/** The switches off, per sandbox tools thing. */
const SandboxSwitches = gondolinPlugin.thingValue(SandboxToolsKind, "switches", switchesValue(SANDBOX_SWITCHES));

export default defineFacet((host) => {
	serveToolSwitches(host, SandboxToolsKind, SANDBOX_SWITCHES, SandboxSwitches);
	serveStore(host);
	const projects = managedProjects(process.env.PI_ROAM_GONDOLIN_PROJECTS);
	const profiles = readProfiles(process.env.PI_ROAM_GONDOLIN_PROFILES, projects, remoteOf());
	serveSessionSandboxes(host, projects, profiles);
	serveRuntime(host, profiles);
	serveSandbox(host, profiles);
	serveTargets(host);
	serveDrafts(host);
	// Held for the host's life: the runtime (its VMs, its relay) lives as long as the connector.
	contribute(host, gondolinPlugin.id("connector"), (self) => {
		self.contribute(MachineHosts, sandboxConnector(self.get(GondolinRuntime, {})));
	});
});
