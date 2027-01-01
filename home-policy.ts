// A trusted operator may require a filesystem policy (e.g. inherited project quotas)
// before the first guest write. The program runs on Pi, not on the VM host.
import { execFile } from "node:child_process";
import { lstat, mkdir, rmdir } from "node:fs/promises";
import { resolve } from "node:path";
import { promisify } from "node:util";

/** Only make and explicit reset may create a home. Never repair on reconnect. */
export async function remoteHome(home: string, policy: string | undefined, action: "init" | "check") {
	if (action === "init") await mkdir(home, { mode: 0o700 });
	else if (!(await lstat(home)).isDirectory()) throw new Error("gondolin: restore the remote home before starting");
	if (!policy) return;
	try {
		// Fixed executable and arguments. Neither its environment nor a working
		// directory comes from the guest. Keep diagnostics out of the VM state.
		await promisify(execFile)(policy, [action, resolve(home)], {
			cwd: "/",
			env: {},
			timeout: 5000,
			killSignal: "SIGKILL",
			maxBuffer: 8192,
		});
	} catch {
		// Only undo our own empty directory. Never remove saved work.
		if (action === "init") await rmdir(home).catch(() => {});
		throw new Error(`gondolin: remote home policy failed (${action})`);
	}
}
