// Gondolin 0.15's remote VirtualObjectHandler creates an empty file with open("w", mode),
// closes it, then reopens by path with "r+" for each write. That fails for Git's loose objects:
// open(O_CREAT, 0444) permits writes on the creating descriptor, NOT on later opens.
// Keep that descriptor until guest release, without ever relaxing permissions. Only for
// the VM's own private home; not a way to write a shared or read-only mount.
import type { RealFSProvider, VirtualFileHandle } from "@earendil-works/gondolin";

const MAX_CREATES = 128;

type Creation = {
	readonly file: VirtualFileHandle;
	users: number;
	released: boolean;
	readonly close: () => Promise<void>;
};

/** Adapt a fresh provider mounted at /root. The SDK reports guest releases by path, not fd.
 * A concurrent close at the same path may end the workaround early; fail rather than redirect
 * a write. Revisit when the SDK forwards handles across the remote connection. */
export function privateHome(provider: RealFSProvider, life: AbortSignal) {
	const creating = new Map<string, Creation>();
	const open = provider.open.bind(provider);
	function release(path: string) {
		const entry = creating.get(path);
		if (!entry) return;
		creating.delete(path);
		entry.released = true;
		if (!entry.users) return entry.close().catch(() => {});
	}
	life.addEventListener(
		"abort",
		() => {
			for (const path of creating.keys()) release(path);
		},
		{ once: true },
	);
	let pending = 0;
	provider.open = async (path, flags, mode) => {
		life.throwIfAborted();
		const active = creating.get(path);
		if (flags === "r+" && active) {
			const current = await provider.lstat(path);
			const entry = creating.get(path);
			if (entry === active && current.isFile()) {
				const held = entry.file.statSync();
				if (held.dev === current.dev && held.ino === current.ino) {
					entry.users++;
					return entry.file;
				}
			}
			throw Object.assign(new Error("file changed during read-only creation"), { code: "ESTALE" });
		}
		if (flags !== "w" || mode === undefined || mode & 0o200) return open(path, flags, mode);
		if (creating.size + pending >= MAX_CREATES)
			throw Object.assign(new Error("too many pending read-only creates"), { code: "EMFILE" });
		pending++;
		let file: VirtualFileHandle;
		try {
			file = await open(path, "wx", mode);
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code === "EEXIST") return open(path, flags, mode);
			throw error;
		} finally {
			pending--;
		}
		if (life.aborted) {
			await file.close();
			life.throwIfAborted();
		}
		release(path);
		const entry: Creation = { file, users: 1, released: false, close: file.close.bind(file) };
		// Each remote operation calls close once. Don't close a descriptor still in use
		// when a release or VM shutdown races an asynchronous write.
		file.close = async () => {
			if (--entry.users === 0 && entry.released) await entry.close();
		};
		creating.set(path, entry);
		return file;
	};
	return {
		after({ op, path }: { op: string; path?: string | undefined }) {
			if (op === "release" && path?.startsWith("/root/")) return release(path.slice(5));
		},
	};
}
