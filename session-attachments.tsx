// A handed send with files starts while the session's worker is still opening. Until it has a
// location, Files may report "none". Hold the aggregate report at loading for managed sessions.
// This part never handles the upload: the ordinary Files attacher wins when it is ready.
import type { SessionId } from "@earendil-works/pi-roam/v1";
import { useHeld, useMessages } from "@earendil-works/pi-roam/v1/web";
import type { AttacherProps } from "@earendil-works/pi-roam/v1/web/transcript";
import { useEffect } from "react";
import { messages } from "./messages.ts";
import { SessionSandboxSetup } from "./own.ts";

export function SandboxAttachments({ where, report }: AttacherProps) {
	const { session } = where;
	const { t } = useMessages(messages);
	const why = t("noSandboxUpload");
	useEffect(() => {
		if (!session) report({ kind: "none", why });
	}, [session, report, why]);
	return session ? <Pending key={session} session={session} report={report} why={why} /> : null;
}
const READ = ["managed", "unplaced"] as const;
function Pending({ session, report, why }: { session: SessionId; report: AttacherProps["report"]; why: string }) {
	const state = useHeld(SessionSandboxSetup, { session }, READ);
	const wait = state.kind === "loading" || (state.kind === "ready" && state.held.data.managed);
	const unplaced = state.kind === "ready" && state.held.data.unplaced;
	useEffect(() => {
		const done = () => report({ kind: "none", why });
		if (!wait) {
			done();
			return;
		}
		report({ kind: "loading" });
		// A "none" report drops the held attachment. Start the Files grace period
		// only after assignment, not while the session is waiting for a slot.
		if (unplaced) return;
		const timeout = setTimeout(done, 30000);
		return () => clearTimeout(timeout);
	}, [wait, unplaced, report, why]);
	return null;
}
