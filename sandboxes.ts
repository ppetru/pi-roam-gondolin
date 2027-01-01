// The sandboxes' VMs on the server, one per sandbox at most, and the pi-env channels into them. Plain Node: the
// plugin's runtime object (`runtime.ts`) owns one `Sandboxes` for its life.
//
// Lifecycle: a VM starts at the first channel opened into it (the first use of the machine: an agent's command, a
// terminal, Files), stays up while channels use it, and stops when no channel has sent a request for the sandbox's
// idle minutes and none runs a command, a terminal or a program (`frames.ts`), when its settings change what it runs,
// when it is stopped or reset by hand, when the sandbox is deleted, and when the plugin stops (an apply, Pi's
// shutdown). Stopping ends its channels; pi-env's connections start again at their next request, which starts the VM
// again. Kept terminals end with their VM.
//
// A local build is pinned at creation; otherwise use the plugin's default (`image.ts`).
// Remote VMs get a fresh root disk per start and a private persistent /root served by Pi.
// Locally the system disk (`/`, with `/root`) is the sandbox's own qcow2 file in its folder, kept across VM starts, made from
// the image at its first start (a checkpoint of a fresh VM, so Gondolin writes it), kept while its image is in
// Gondolin's store, and made anew on a reset. `/tmp`, `/var/tmp`, `/var/cache` and `/var/log` are in memory, per start.
// The backend is chosen per system (`backend.ts`). Secrets' values reach Gondolin's network policy for one start; the
// guest sees placeholders.
//
// A channel is pi-env's daemon (`pi-env serve --token <hex>`), linked in read-only at `/opt/pi-roam`, run with
// `vm.exec` and its stdin and stdout as the channel's bytes.

import { mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { type ExecProcess, spawnNativeConnection, type VM, type VMOptions } from "@earendil-works/gondolin";
import type { Transport, TransportEvents } from "@earendil-works/pi-roam/v1/server";
import type { Backend, Vmm } from "./backend.ts";
import type { Mount, SandboxSettings, VmState } from "./contract.ts";
import { ConnectionActivity } from "./frames.ts";
import { remoteHome } from "./home-policy.ts";
import { privateHome } from "./home-provider.ts";
import { localImage } from "./image.ts";
import { tcpHosts } from "./internal.ts";
import { policyOf, vmOptions } from "./network.ts";
import { checkRemote, type Remote } from "./remote.ts";
import { GUEST_DAEMON_FOLDER, GUEST_TMPFS } from "./settings.ts";

/** The parts of Gondolin's SDK the sandboxes use (the module, or a test's stand-in). */
export type Gondolin = Pick<
	typeof import("@earendil-works/gondolin"),
	"VM" | "RealFSProvider" | "ReadonlyProvider" | "createHttpHooks" | "resolveImageSelector"
>;

/**
 * What a sandbox's VM is started with: its settings, its folders as checked (`checkedMounts`), its secrets' values
 * by name (read from the vault for this start only) and a label.
 */
export type StartSpec = {
	readonly settings: SandboxSettings;
	readonly mounts: readonly Mount[];
	readonly secrets: Readonly<Record<string, string>>;
	readonly label: string;
	readonly workLayout?: boolean;
	/** Establish the boot's authority before launch; call stop if it goes away. */
	readonly guard?: (signal: AbortSignal, stop: () => void) => Promise<void>;
};

/** What the sandboxes are made with. */
export type SandboxesOptions = {
	readonly gondolin: Gondolin;
	readonly remote?: Remote | undefined;
	/** Count starting and stopping guests too. No eviction or implicit sharing. */
	readonly maxRunning?: number | undefined;
	/** The plugin's data folder on This device: each sandbox's folder (its system disk) is below it. */
	readonly root: string;
	/** The VM backend for this machine (`backend.ts`): refused at a start while it says what is missing. */
	readonly backend: () => Backend;
	/** The guest image: its build id, downloaded or built first when missing (`onFetch` told which). */
	readonly image: { ensure(onFetch?: (how: "downloading" | "building") => void): Promise<string> };
	/** The host folder holding pi-env's daemon as `pi-env`, staged for the guest (`stagedDaemon`). */
	readonly daemonFolder: () => Promise<string>;
	/** Told each change of a sandbox's VM state. */
	readonly onState: (sandbox: string, state: VmState) => void;
	/** Why a VM failed, for its state: a `Problem` of the error. */
	readonly problemOf: (error: unknown) => NonNullable<VmState["problem"]>;
	readonly now?: () => number;
	/** How often idleness is checked, ms. */
	readonly idleCheckMs?: number;
};

export const CAPACITY = "gondolin: sandbox capacity reached";

/** A missing limit preserves normal behavior. Never silently disable a malformed bound. */
export function maxRunning(value: string | undefined): number | undefined {
	if (value === undefined) return undefined;
	if (!/^[1-9][0-9]*$/.test(value) || !Number.isSafeInteger(Number(value)))
		throw new Error("gondolin: PI_ROAM_GONDOLIN_MAX_RUNNING must be a positive integer");
	return Number(value);
}

/** The daemon's path in the guest. */
export const GUEST_DAEMON = `${GUEST_DAEMON_FOLDER}/pi-env`;

/** The environment the daemon runs with: the guest's root account (its programs inherit it). */
const DAEMON_ENV = {
	HOME: "/root",
	USER: "root",
	LOGNAME: "root",
	SHELL: "/bin/bash",
	LANG: "C.UTF-8",
	PATH: "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin",
};

// Only caches and temporary files: no package registries, credentials or user configuration.
const SCRATCH_ENV = {
	TMPDIR: "/scratch/tmp",
	XDG_CACHE_HOME: "/scratch/cache",
	UV_CACHE_DIR: "/scratch/cache/uv",
	npm_config_cache: "/scratch/cache/npm",
	pnpm_config_store_dir: "/scratch/cache/pnpm",
	GOCACHE: "/scratch/cache/go-build",
	GOMODCACHE: "/scratch/cache/go-mod",
};

/** How long a closed channel's daemon may take to exit before it is killed, ms. */
const CLOSE_GRACE_MS = 3000;

/** A channel into a VM: its daemon's process, what runs on it, and its end. */
type Channel = {
	readonly activity: ConnectionActivity;
	readonly end: (reason: string) => void;
};

/** One sandbox's VM while it runs or starts, with its channels. */
type Running = {
	readonly started: Promise<VM>;
	readonly life: AbortController;
	/** Its settings, once its start read them. */
	settings: SandboxSettings | undefined;
	readonly channels: Set<Channel>;
	startedAt: number;
	stopping: boolean;
};

/** The sandboxes' VMs: see the file's head. */
export class Sandboxes {
	readonly #options: SandboxesOptions;
	readonly #now: () => number;
	readonly #running = new Map<string, Running>();
	// Each sandbox's last stop, waited for before it starts again (its disk is locked by the VM until it closed).
	readonly #stopped = new Map<string, Promise<void>>();
	readonly #timer: NodeJS.Timeout;
	readonly #changing = new Set<string>();
	#closed = false;

	constructor(options: SandboxesOptions) {
		this.#options = options;
		this.#now = options.now ?? Date.now;
		this.#timer = setInterval(() => this.#checkIdle(), options.idleCheckMs ?? 30_000);
		this.#timer.unref();
	}

	/**
	 * A channel into sandbox `sandbox`'s VM for pi-env session `token`, started with `spec()` when it isn't running:
	 * the daemon's bytes go to `events`. Rejects when the VM can't start or the daemon can't run. `signal` ends only
	 * this wait: a start under way goes on for the next channel.
	 */
	async open(
		sandbox: string,
		spec: () => Promise<StartSpec>,
		token: string,
		events: TransportEvents,
		signal: AbortSignal,
	): Promise<Transport> {
		if (this.#closed) throw new Error("gondolin: the sandboxes are closed");
		const running = await this.#runningOf(sandbox, spec);
		const vm = await abortable(running.started, signal);
		if (running.stopping) throw new Error("gondolin: the sandbox is stopping");
		return this.#channel(sandbox, running, vm, token, events);
	}

	/** Starts sandbox `sandbox`'s VM with `spec()` unless it runs, and waits until it does (rejects when it can't). */
	async start(sandbox: string, spec: () => Promise<StartSpec>): Promise<void> {
		if (this.#closed) throw new Error("gondolin: the sandboxes are closed");
		await (await this.#runningOf(sandbox, spec)).started;
	}

	/**
	 * Runs `command` (a shell line) in sandbox `sandbox`'s VM, started with `spec()` when it isn't running, for at most
	 * 30 s: its exit code and output (stdout, then stderr, cut at 8 KiB).
	 */
	async run(
		sandbox: string,
		spec: () => Promise<StartSpec>,
		command: string,
	): Promise<{ readonly exitCode: number; readonly output: string }> {
		if (this.#closed) throw new Error("gondolin: the sandboxes are closed");
		const running = await this.#runningOf(sandbox, spec);
		const vm = await running.started;
		const abort = new AbortController();
		const timer = setTimeout(() => abort.abort(), 30_000);
		try {
			const result = await vm.exec(["/bin/bash", "-lc", command], {
				cwd: "/root",
				env: DAEMON_ENV,
				signal: abort.signal,
			});
			const output = `${result.stdout}${result.stderr}`;
			return { exitCode: result.exitCode, output: output.length > 8192 ? `${output.slice(0, 8192)}\n…` : output };
		} finally {
			clearTimeout(timer);
		}
	}

	/** Stops sandbox `sandbox`'s VM, if it runs, with `problem` as its state's (`null`: stopped by plan). */
	async stop(sandbox: string, problem: VmState["problem"] = null): Promise<void> {
		const running = this.#running.get(sandbox);
		if (running === undefined || running.stopping) return this.#stopped.get(sandbox);
		running.stopping = true;
		// On planned stops keep the private home and its authority check alive for guest writeback.
		if (problem) running.life.abort();
		for (const channel of running.channels) channel.end("The sandbox stopped");
		const done = (async () => {
			try {
				const vm = await running.started;
				// Closing stops the VMM at once: what the guest wrote and never flushed would be lost from its disk.
				await flushed(vm, this.#options.remote ? running.life.signal : undefined);
				running.life.abort();
				await vm.close();
			} catch {
				// A VM that never started has nothing to close.
			}
			if (this.#running.get(sandbox) === running) this.#running.delete(sandbox);
			this.#options.onState(sandbox, { phase: "stopped", since: this.#now(), problem });
		})();
		this.#stopped.set(sandbox, done);
		return done;
	}

	/** Stops sandbox `sandbox`'s VM and removes its system disk: the next start makes it anew from the image. */
	async reset(sandbox: string, remote = false): Promise<void> {
		await this.#changeStorage(sandbox, async () => {
			if (remote) {
				await rm(join(this.#folder(sandbox), "home"), { recursive: true, force: true });
				await this.initialize(sandbox);
				return;
			}
			await rm(this.#disk(sandbox), { force: true });
			await rm(this.#diskFacts(sandbox), { force: true });
		});
	}

	/** Only make and an explicit reset may create a remote sandbox's private home. */
	async initialize(sandbox: string): Promise<void> {
		const dir = this.#folder(sandbox);
		await mkdir(dir, { recursive: true, mode: 0o700 });
		await remoteHome(join(dir, "home"), this.#options.remote?.homePolicy, "init");
	}

	/** Stops sandbox `sandbox`'s VM and removes its folder (it is gone). Safe to repeat. */
	async forget(sandbox: string): Promise<void> {
		await this.#changeStorage(sandbox, async () => {
			this.#stopped.delete(sandbox);
			await rm(this.#folder(sandbox), { recursive: true, force: true });
		});
	}

	/** No new channel may race deletion or reset after stop has released the VM. */
	async #changeStorage(sandbox: string, change: () => Promise<void>): Promise<void> {
		if (this.#changing.has(sandbox)) throw new Error("gondolin: sandbox storage is busy");
		this.#changing.add(sandbox);
		try {
			await this.stop(sandbox);
			await change();
		} finally {
			this.#changing.delete(sandbox);
		}
	}

	/** Whether sandbox `sandbox` has a VM running or starting. */
	running(sandbox: string): boolean {
		return this.#running.has(sandbox);
	}

	/** Stops every VM; nothing starts after. */
	async close(): Promise<void> {
		this.#closed = true;
		clearInterval(this.#timer);
		await Promise.all([...this.#running.keys()].map((sandbox) => this.stop(sandbox)));
	}

	/** Sandbox `sandbox`'s running VM, else one started now with `spec()` (one start for every channel waiting). */
	async #runningOf(sandbox: string, spec: () => Promise<StartSpec>): Promise<Running> {
		for (;;) {
			if (this.#closed || this.#changing.has(sandbox)) throw new Error("gondolin: sandbox storage unavailable");
			const there = this.#running.get(sandbox);
			if (there !== undefined && !there.stopping) return there;
			const stopped = this.#stopped.get(sandbox);
			if (there === undefined) break;
			await stopped;
		}
		// No await between checking the limit and inserting the reservation. Starts of the same
		// sandbox have already joined above. A stop releases its slot only after closing the VM.
		if (this.#options.maxRunning !== undefined && this.#running.size >= this.#options.maxRunning) {
			const error = new Error(CAPACITY);
			this.#options.onState(sandbox, {
				phase: "stopped",
				since: this.#now(),
				problem: this.#options.problemOf(error),
			});
			throw error;
		}
		const running: Running = {
			life: new AbortController(),
			started: Promise.resolve(this.#stopped.get(sandbox))
				.then(() => spec())
				.then(async (start) => {
					if (start.guard) {
						await start.guard(running.life.signal, () => {
							// Revocation takes precedence even if a planned stop is already syncing.
							running.life.abort();
							if (this.#running.get(sandbox) === running) void this.stop(sandbox);
						});
						if (running.stopping) throw new Error("gondolin: session profile no longer applies");
					}
					running.settings = start.settings;
					return this.#start(sandbox, start, running);
				}),
			settings: undefined,
			channels: new Set(),
			startedAt: this.#now(),
			stopping: false,
		};
		this.#running.set(sandbox, running);
		running.started.then(
			() => {
				running.startedAt = this.#now();
				if (!running.stopping)
					this.#options.onState(sandbox, { phase: "running", since: this.#now(), problem: null });
			},
			(error: unknown) => {
				running.life.abort();
				if (this.#running.get(sandbox) === running) this.#running.delete(sandbox);
				this.#options.onState(sandbox, {
					phase: "stopped",
					since: this.#now(),
					problem: this.#options.problemOf(error),
				});
			},
		);
		return running;
	}

	/** Starts sandbox `sandbox`'s VM with `spec`, its system disk made first when it has none for its image. */
	async #local(sandbox: string, settings: SandboxSettings): Promise<NonNullable<VMOptions["sandbox"]>> {
		const { gondolin } = this.#options;
		const backend = this.#options.backend();
		if (backend.problem !== undefined) throw new Error(`gondolin: ${backend.problem}`);
		await mkdir(this.#folder(sandbox), { recursive: true, mode: 0o700 });
		const custom = settings.imageBuildId;
		const local = custom === undefined ? undefined : localImage(gondolin, custom);
		const image =
			custom ??
			(await this.#options.image.ensure((how) =>
				this.#options.onState(sandbox, { phase: how, since: this.#now(), problem: null }),
			));
		this.#options.onState(sandbox, { phase: "starting", since: this.#now(), problem: null });
		const disk = await this.#diskFor(sandbox, settings, image, backend.vmm, local);
		return { vmm: backend.vmm, imagePath: local ?? disk.image, rootDiskPath: disk.path, rootDiskFormat: "qcow2" };
	}

	async #start(
		sandbox: string,
		{ settings, mounts, secrets, label, workLayout }: StartSpec,
		running: Running,
	): Promise<VM> {
		const { gondolin, remote } = this.#options;
		checkRemote(remote, { ...settings, mounts: [...mounts] });
		const backend = remote ? { vmm: remote.vmm } : await this.#local(sandbox, settings);
		const daemonFolder = await this.#options.daemonFolder();
		const network = networkOf(gondolin, settings, secrets);
		if (workLayout) {
			if (!remote || !settings.profile || settings.secrets.length || mounts.length)
				throw new Error("gondolin: work layout requires a managed remote sandbox without secrets or mounts");
			network.options.env = SCRATCH_ENV;
		}
		const vfsMounts: NonNullable<NonNullable<VMOptions["vfs"]>["mounts"]> = {
			[GUEST_DAEMON_FOLDER]: new gondolin.ReadonlyProvider(new gondolin.RealFSProvider(daemonFolder)),
		};
		for (const mount of mounts) {
			const folder = new gondolin.RealFSProvider(mount.host);
			vfsMounts[mount.guest] = mount.writable ? folder : new gondolin.ReadonlyProvider(folder);
		}
		let native: VMOptions["native"];
		let hooks: NonNullable<VMOptions["vfs"]>["hooks"];
		let booted = false;
		let disconnected = false;
		if (remote) {
			const home = join(this.#folder(sandbox), "home");
			await remoteHome(home, remote.homePolicy, "check");
			const provider = new gondolin.RealFSProvider(home);
			hooks = privateHome(provider, running.life.signal);
			vfsMounts["/root"] = provider;
			this.#options.onState(sandbox, { phase: "starting", since: this.#now(), problem: null });
			native = {
				remote: true,
				image: settings.imageBuildId!,
				connect: () => {
					const conn = spawnNativeConnection([...remote.command]);
					const lost = () => {
						disconnected = true;
						if (this.#running.get(sandbox) === running && !running.stopping && booted)
							void this.stop(sandbox, this.#options.problemOf(new Error("gondolin: remote connection ended")));
					};
					void conn.exited.then(lost, lost);
					return conn;
				},
			};
		}
		const vm = await gondolin.VM.create(
			vmOptions({
				sessionLabel: label,
				...(native ? { native } : {}),
				memory: `${settings.memory}M`,
				cpus: settings.cpus,
				rootfs: { size: `${settings.disk}G`, ...(remote ? { mode: "cow" as const } : {}) },
				tmpfs: Object.fromEntries(GUEST_TMPFS.map((path) => [path, {}])),
				vfs: { mounts: vfsMounts, ...(hooks ? { hooks } : {}) },
				...network.options,
				sandbox: {
					...backend,
					...network.sandbox,
				},
			}),
		);
		try {
			await vm.start();
			if (workLayout) {
				// Only inside the guest. Never follow names in the writable home on the server.
				const setup = await vm.exec([
					"/bin/sh",
					"-ec",
					'test ! -L /root/work; exec /bin/mkdir -p /root/work "$@"',
					"work-layout",
					...Object.values(SCRATCH_ENV),
				]);
				if (setup.exitCode !== 0) throw new Error("gondolin: cannot prepare work and scratch folders");
			}
			if (disconnected) throw new Error("gondolin: remote connection ended during startup");
			booted = true;
		} catch (error) {
			await vm.close().catch(() => {});
			throw error;
		}
		return vm;
	}

	/**
	 * Open the saved disk with its original image, or checkpoint a fresh VM if neither file exists.
	 * Missing or inconsistent backing state is not a request to discard a person's work.
	 */
	async #diskFor(
		sandbox: string,
		settings: SandboxSettings,
		image: string,
		vmm: Vmm,
		local?: string,
	): Promise<{ readonly path: string; readonly image: string }> {
		const path = this.#disk(sandbox);
		const facts = await readFile(this.#diskFacts(sandbox), "utf8").then(
			(text) => JSON.parse(text) as { readonly image?: string },
			missingOnly,
		);
		const disk = await stat(path).catch(missingOnly);
		if (disk || facts !== undefined) {
			const kept = facts?.image;
			if (!disk?.isFile() || !kept || (local !== undefined ? kept !== image : !this.#imageThere(kept))) {
				throw new Error(
					"gondolin: system disk or matching image unavailable; restore the disk, disk.json and original image before starting",
				);
			}
			return { path, image: kept };
		}
		const fresh = await this.#options.gondolin.VM.create(
			vmOptions({
				sessionLabel: "pi-roam sandbox disk",
				rootfs: { size: `${settings.disk}G` },
				vfs: null,
				// No request leaves it (`network.ts`).
				httpHooks: policyOf(this.#options.gondolin.createHttpHooks, []).httpHooks,
				sandbox: { vmm, imagePath: local ?? image },
			}),
		);
		try {
			await fresh.checkpoint(path);
		} catch (error) {
			await fresh.close().catch(() => {});
			throw error;
		}
		await writeFile(this.#diskFacts(sandbox), `${JSON.stringify({ image })}\n`, { mode: 0o600 });
		return { path, image };
	}

	/** Whether image `buildId` is in Gondolin's store. */
	#imageThere(buildId: string): boolean {
		try {
			this.#options.gondolin.resolveImageSelector(buildId);
			return true;
		} catch {
			return false;
		}
	}

	/** A channel on `running`'s VM `vm`: the daemon started for `token`, its bytes to `events`. */
	#channel(sandbox: string, running: Running, vm: VM, token: string, events: TransportEvents): Transport {
		const activity = new ConnectionActivity(GUEST_DAEMON, token, this.#now);
		let proc: ExecProcess;
		try {
			proc = vm.exec([GUEST_DAEMON, "serve", "--token", token], {
				stdin: true,
				stdout: "pipe",
				stderr: "pipe",
				cwd: "/root",
				env: DAEMON_ENV,
				windowBytes: 4 << 20,
			});
		} catch (error) {
			void this.stop(sandbox, this.#options.problemOf(error));
			throw error;
		}
		let ended = false;
		const end = (reason: string) => {
			if (ended) return;
			ended = true;
			running.channels.delete(channel);
			events.end(reason);
		};
		const channel: Channel = { activity, end };
		running.channels.add(channel);
		proc.stdout?.on("data", (chunk: Buffer) => {
			activity.daemon.push(chunk);
			events.data(chunk);
		});
		proc.stderr?.on("data", (chunk: Buffer) => events.log(chunk.toString("utf8")));
		proc.result.then(
			(result) => end(`The sandbox's pi-env exited (${result.exitCode})`),
			(error: unknown) => {
				end(`The sandbox's pi-env failed: ${error instanceof Error ? error.message : String(error)}`);
				// A lost exec is a VM that stopped under it (Gondolin tells no other way): stop it for good.
				if (!running.stopping) void this.stop(sandbox, this.#options.problemOf(error));
			},
		);
		return {
			write: (data) => {
				if (ended) return;
				activity.client.push(data);
				try {
					proc.write(Buffer.from(data.buffer, data.byteOffset, data.byteLength));
				} catch {
					// The daemon's stdin is closed: its end comes through `result`.
				}
			},
			close: async () => {
				try {
					proc.end();
				} catch {
					// Ended already.
				}
				const grace = setTimeout(() => proc.kill("SIGKILL"), CLOSE_GRACE_MS);
				try {
					await proc.result.catch(() => {});
				} finally {
					clearTimeout(grace);
				}
			},
		};
	}

	/** Stops each VM that has been idle for its settings' idle minutes (see the file's head). */
	#checkIdle(): void {
		const now = this.#now();
		for (const [sandbox, running] of this.#running) {
			const minutes = running.settings?.idleMinutes ?? 0;
			if (running.stopping || minutes === 0) continue;
			const channels = [...running.channels];
			if (channels.some((channel) => channel.activity.busy)) continue;
			const last = Math.max(running.startedAt, ...channels.map((channel) => channel.activity.lastRequest));
			if (now - last >= minutes * 60_000) void this.stop(sandbox);
		}
	}

	/** Sandbox `sandbox`'s folder. */
	#folder(sandbox: string): string {
		return join(this.#options.root, "sandboxes", folderName(sandbox));
	}

	/** Sandbox `sandbox`'s system disk. */
	#disk(sandbox: string): string {
		return join(this.#folder(sandbox), "disk.qcow2");
	}

	/** What sandbox `sandbox`'s system disk was made from. */
	#diskFacts(sandbox: string): string {
		return join(this.#folder(sandbox), "disk.json");
	}
}

/** A sandbox's id as a folder name: its own characters where they are safe, else hex. */
export function folderName(sandbox: string): string {
	return /^[A-Za-z0-9_-]{1,200}$/.test(sandbox) ? sandbox : Buffer.from(sandbox, "utf8").toString("hex");
}

/**
 * The VM's network for `settings`: HTTP(S) to the allowed hosts only (none: every request refused), through Gondolin's
 * policy, which the daemon itself checks, with the secrets' values (`values`, by name) put into the requests to their
 * hosts (`network.ts`).
 */
function networkOf(
	gondolin: Gondolin,
	settings: SandboxSettings,
	values: Readonly<Record<string, string>>,
): { readonly options: Pick<VMOptions, "httpHooks" | "env" | "tcp">; readonly sandbox: Record<string, never> } {
	// Each secret: its placeholder in the guest's environment, its value swapped in only for its hosts' requests.
	const secrets = Object.fromEntries(
		settings.secrets.flatMap(({ name, hosts }) => {
			const value = values[name];
			return value === undefined ? [] : [[name, { hosts: [...hosts], value }]];
		}),
	);
	const { httpHooks, env } = policyOf(
		gondolin.createHttpHooks,
		settings.allowedHosts,
		secrets,
		settings.internalEndpoints,
	);
	if (settings.tcpEndpoints?.length) {
		if (!settings.profile || settings.secrets.length)
			throw new Error("gondolin: TCP grants require a server profile without secrets");
		const hosts = tcpHosts(settings.tcpEndpoints, settings.internalEndpoints);
		return { options: { httpHooks, env, tcp: { hosts } }, sandbox: {} };
	}
	return { options: { httpHooks, env }, sandbox: {} };
}

/** Never mistake a permissions or I/O error for a new sandbox. */
function missingOnly(error: unknown): undefined {
	if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
	return undefined;
}

/** How long a stopping VM's guest may take to flush its disk, ms. */
const FLUSH_MS = 10_000;

/** Flushes the guest's file systems to its disk (`sync`), for at most `FLUSH_MS`; a guest that can't is let be. */
async function flushed(vm: VM, life?: AbortSignal): Promise<void> {
	if (life?.aborted) return;
	const abort = new AbortController();
	const timer = setTimeout(() => abort.abort(), FLUSH_MS);
	try {
		const signal = life ? AbortSignal.any([life, abort.signal]) : abort.signal;
		const pending = Promise.resolve().then(() => vm.exec(["sync"], { signal }));
		await abortable(pending, signal);
	} catch {
		// A guest gone or hung: closing is all that is left.
	} finally {
		clearTimeout(timer);
	}
}

/** `promise`, or a rejection when `signal` aborts first. */
function abortable<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
	if (signal.aborted) return Promise.reject(signal.reason);
	return new Promise((resolve, reject) => {
		const onAbort = () => reject(signal.reason);
		signal.addEventListener("abort", onAbort, { once: true });
		promise.then(
			(value) => {
				signal.removeEventListener("abort", onAbort);
				resolve(value);
			},
			(error: unknown) => {
				signal.removeEventListener("abort", onAbort);
				reject(error);
			},
		);
	});
}
