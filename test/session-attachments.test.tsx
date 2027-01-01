// The plugin waits for the stock uploader. It never accepts a file itself.
import assert from "node:assert/strict";
import { it } from "node:test";
import { allow, constant, BACKGROUND_CONTEXT as context, sessionOf } from "@earendil-works/pi-roam/v1";
import type { AgentThingId } from "@earendil-works/pi-roam/v1/sessions";
import { ids } from "@earendil-works/pi-roam/v1/testing";
import { pageStandIns, standInValue } from "@earendil-works/pi-roam/v1/testing/page";
import { waitFor } from "@testing-library/dom";
import { SessionSandboxSetup } from "../own.ts";
import { SandboxAttachments } from "../session-attachments.tsx";
import gondolinWeb from "../web.tsx";

it("prevents a premature no-machine result while managed, defers to Files elsewhere", async () => {
	const workspace = ids.workspace("pi");
	const managed = standInValue<boolean>(true);
	const unplaced = standInValue<boolean>(true);
	const page = await pageStandIns(
		{
			builtIns: ["things", "transcript", "mentions", "preferences", "environments"],
			facets: [{ name: "pi-roam-gondolin", facet: gondolinWeb }],
			tree: { workspace, kind: ids.kind("pi.things.pi"), name: "Pi" },
			serve: [
				{
					serve: (host) =>
						host.serve(
							SessionSandboxSetup,
							(_args, _principal, _admit, self) => ({
								managed: managed.watch(self),
								unplaced: unplaced.watch(self),
							}),
							{
								admit: () =>
									constant(
										allow({
											agent: ids.thing("agent") as AgentThingId,
										}),
									),
							},
						),
				},
			],
		},
		context,
	);
	const seen: string[] = [];
	try {
		page.render(
			<SandboxAttachments
				where={{ workspace, session: sessionOf(workspace) }}
				report={(report) => {
					seen.push(report.kind);
				}}
			/>,
		);
		await waitFor(() => assert.equal(seen.at(-1), "loading"));
		unplaced.set(false);
		managed.set(false);
		await waitFor(() => assert.equal(seen.at(-1), "none"));
		managed.set(true);
		await waitFor(() => assert.equal(seen.at(-1), "loading"));
		assert.ok(!seen.includes("attach"));
		assert.deepEqual(page.errors, []);
	} finally {
		await page.close(context);
	}
});
