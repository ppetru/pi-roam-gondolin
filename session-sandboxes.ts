import { setTimeout as delay } from "node:timers/promises";
// Server-only, opt-in. The runner receives the actual session id, not a caller's choice of sandbox.
import {
	allow,
	type Ctx,
	callerKeyOf,
	constant,
	contribute,
	deny,
	type FacetHost,
	idOf,
	type MessageData,
	type PiRoamPrincipal,
	type Registry,
	type SessionId,
	ThingsList,
	Workspace,
	withTicks,
} from "@earendil-works/pi-roam/v1";
import { Machine } from "@earendil-works/pi-roam/v1/environments";
import * as server from "@earendil-works/pi-roam/v1/server";
import {
	callerKey,
	Gives,
	makeThing,
	ServerRuntime,
	SessionAccess,
	Things,
	thingIdFor,
	WorkerRunnerWraps,
} from "@earendil-works/pi-roam/v1/server";
import { AgentKind, type AgentThingId, SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { DEFAULT_SETTINGS, Sandbox, type VmState } from "./contract.ts";
import { messages } from "./messages.ts";
import { SessionSandboxSetup } from "./own.ts";
import { gondolinPlugin } from "./plugin.ts";
import type { Profiles } from "./profiles.ts";
import { CAPACITY } from "./sandboxes.ts";

/** Exact, direct parent workspace IDs only. Never match a name, prefix, or inherited template. */
export function managedProjects(text: string | undefined): ReadonlySet<string> {
	const projects = new Set(
		(text ?? "")
			.split(",")
			.map((p) => p.trim())
			.filter(Boolean),
	);
	for (const id of projects)
		if (!/^[a-zA-Z0-9_-]{1,200}$/.test(id))
			throw new Error("gondolin: invalid workspace ID in PI_ROAM_GONDOLIN_PROJECTS");
	return projects;
}

type Place = { readonly kind: string; readonly parent: string | null };
export function managed(projects: ReadonlySet<string>, place: Place): boolean {
	return place.kind === SessionWorkspace.name && place.parent !== null && projects.has(place.parent);
}

/** The page can wait for first placement, never request a VM or select its settings. */
export function serveSessionSandboxes(
	host: FacetHost<PiRoamPrincipal>,
	projects: ReadonlySet<string>,
	profiles: Profiles,
) {
	const no = deny("gondolin: not a session reader");
	host.serve(
		SessionSandboxSetup,
		({ session }, _principal, { agent }, self) => {
			if (!projects.size) return { managed: constant(false), unplaced: constant(false) };
			const place = self.get(Workspace, { workspace: session });
			const current = self.get(AgentKind.contract, { workspace: session, thing: agent });
			const active = self.derive([place.info], ([info]) => managed(projects, info));
			const unplaced = self.derive([active, current.location], ([on, location]) => on && location === null);
			return {
				managed: active,
				unplaced,
			};
		},
		{
			admit: ({ session }, principal, self) => {
				if (principal.kind !== "person") return constant(no);
				const { answer } = self.get(SessionAccess, { session, callerKey: callerKey(principal) });
				return self.derive([answer], ([value]) =>
					value?.ticks.includes("read") ? allow({ agent: value.agentThing as AgentThingId }) : no,
				);
			},
		},
	);
	if (!projects.size) return;
	contribute(host, gondolinPlugin.id("session-sandboxes"), (self) => {
		const runtime = self.registry(ServerRuntime);
		// Roam 1.12 added this registry. Older servers retain their previous behavior.
		type Table = Readonly<Record<SessionId, MessageData>>;
		const refusals = (server as { WorkerRefusals?: Registry<Table, Table> }).WorkerRefusals;
		const table = self.writable<Table>({});
		if (refusals) self.contribute(refusals, table);
		// Roam returns a refused send to a draft. Don't pin a repaired session
		// closed permanently. Removing the notice never submits or retries a message.
		const timers = new Map<SessionId, NodeJS.Timeout>();
		self.open(
			async () => timers,
			(held) => {
				for (const t of held.values()) clearTimeout(t);
				held.clear();
			},
		);
		const clear = (id: SessionId) => {
			const timer = timers.get(id);
			if (!timer) return;
			clearTimeout(timer);
			timers.delete(id);
			const { [id]: _, ...other } = table.value;
			table.set(other);
		};
		const refuse = (id: SessionId) => {
			if (!refusals) return;
			clear(id);
			timers.set(id, setTimeout(() => clear(id), 60_000).unref());
			table.set({ ...table.value, [id]: messages.message("placementFailed") });
		};
		self.contribute(WorkerRunnerWraps, (inner) => ({
			async start(address, context) {
				const recover = () => runtime.value.sessions.recover(address);
				await runtime.value.host.root(
					(ctx) => assign(address.params.session, projects, profiles, ctx, recover, refuse),
					context,
				);
				return inner.start(address, context);
			},
			stop: (session) => inner.stop(session),
			retry: (session) => inner.retry(session),
			remove: (session, ctx) => {
				clear(session);
				return inner.remove(session, ctx);
			},
			stored: (ctx) => inner.stored(ctx),
			state: () => inner.state(),
			pids: () => inner.pids(),
			reload: (ctx) => inner.reload(ctx),
		}));
	});
}

type Grant = {
	readonly kind: string;
	readonly implements: string;
	readonly ticks: readonly string[];
	readonly depth: number;
};

/** Never adopt an inherited machine, replace an explicit choice, or silently repair a missing binding. */
export function checkMachines(grants: Readonly<Record<string, Grant>>, target: string, required: boolean) {
	for (const [id, answer] of Object.entries(grants)) {
		if (answer.implements === Machine.name && answer.ticks.includes("work") && id !== target)
			throw new Error("gondolin: session has access to another machine");
	}
	const own = grants[target];
	if (
		(required || own) &&
		(!own ||
			own.depth !== 0 ||
			own.kind !== Sandbox.name ||
			own.implements !== Machine.name ||
			!own.ticks.includes("work"))
	)
		throw new Error("gondolin: session sandbox unavailable");
}

/** Bind before the worker starts, not from an HTTP endpoint. Only Roam's own session address selects the key.
 * Nothing from a user's machine, editor, parent settings or another session is copied into this sandbox. */
async function assign(
	session: SessionId,
	projects: ReadonlySet<string>,
	profiles: Profiles,
	ctx: Ctx<PiRoamPrincipal>,
	recover: () => void,
	refuse: (session: SessionId) => void,
) {
	const workspace = session;
	const ws = await ctx.get(Workspace, { workspace });
	const parent = ws.info.value.parent;
	if (!managed(projects, ws.info.value)) return;
	const things = await ctx.get(Things, {});
	const key = `session/${session}`;
	const target = thingIdFor(await things.pi({}, ctx), Sandbox, key);
	const grants = (await ctx.get(Gives, { workspace, callerKey: callerKeyOf({ kind: "agent", session }) })).answers;
	const check = (required: boolean) => {
		if (ws.info.value.parent !== parent) throw new Error("gondolin: session moved during setup");
		checkMachines(grants.value, target, required);
	};
	check(false);
	const list = await (await ctx.get(ThingsList, { workspace, kind: AgentKind.name, from: "here" })).list.watch(ctx);
	const row = list.value.rows[0];
	await list.stop();
	const thing = row && idOf(AgentKind, row);
	if (!thing) throw new Error("gondolin: session agent not found");
	const agent = await ctx.get(AgentKind.contract, { workspace, thing });
	const before = agent.location.value;
	if (before) {
		if (String(before.machine) !== target) throw new Error("gondolin: session already has another location");
		check(true);
		return;
	}
	const made = await makeThing(
		things,
		Sandbox,
		{
			workspace,
			key,
			name: "Session sandbox",
			by: { kind: "plugin", plugin: gondolinPlugin.name },
			input: { settings: { ...DEFAULT_SETTINGS, secrets: [] } },
		},
		ctx,
	).catch((error: unknown) => {
		// A failed make (including home allocation) has no VM state to inspect.
		// Roam owns rollback of the keyed make. Return the draft only if this
		// still is the same unplaced session; never retry the make or the send.
		if (!ctx.abortSignal?.aborted && agent.location.value === null) {
			check(false);
			refuse(session);
		}
		throw error;
	});
	check(true);
	const edit = withTicks(agent, "configure");
	if (!edit) throw new Error("gondolin: cannot configure agent");
	// Placing the folder connects to the VM. Retry a transient launch failure here, before
	// starting the worker, never by replaying a command, submission or upload.
	const folder = parent && profiles.get(parent)?.workLayout ? "/root/work" : "/root";
	const started = Date.now();
	const retryDelays = [500, 2000];
	for (let attempt = 0; ; attempt++) {
		check(true);
		if (agent.location.value !== null) throw new Error("gondolin: session location changed during setup");
		try {
			await edit.moveLocation({ location: { machine: made.thing, folder } }, ctx);
			break;
		} catch (error) {
			const ms = retryDelays[attempt];
			if (ctx.abortSignal?.aborted) throw error;
			if (ms !== undefined) {
				await delay(ms, undefined, { signal: ctx.abortSignal });
				continue;
			}
			// Placement precedes the worker, so the runner's crash recovery cannot help.
			// Let Roam retry a held route, not a released or suspended one. It holds a
			// recover request made during start until the start fails. No pending queue,
			// new browser call, or replay of a send, command or upload.
			const sandbox = await ctx.get(Sandbox.contract, { workspace, thing: made.thing });
			const state = sandbox.vm?.value;
			if (atCapacity(state, started)) {
				await delay(15_000, undefined, { signal: ctx.abortSignal });
				check(true);
				if (agent.location.value === null) recover();
			} else if (placementFailure(state, started) && !ctx.abortSignal?.aborted && agent.location.value === null) {
				check(true);
				refuse(session);
			}
			throw error;
		}
	}
	check(true);
}

/** Only a fresh slot refusal, never another launch error or an old problem on a saved machine. */
export function atCapacity(state: VmState | undefined, started: number): boolean {
	return state?.phase === "stopped" && state.since >= started && state.problem?.details === CAPACITY;
}

/** Only a fresh non-capacity VM failure, not a planned stop or a stale problem. */
export function placementFailure(state: VmState | undefined, started: number): boolean {
	return (
		state?.phase === "stopped" &&
		state.since >= started &&
		state.problem !== null &&
		state.problem.details !== CAPACITY
	);
}
