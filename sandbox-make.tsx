// The sandbox's make form, as rows under the make step's frame (`MakeProps`): the settings' fields, starting from
// the defaults (or a Make request's prefill, less any secret). Make is held while a field says something the server
// would refuse, and while a secret's value is still being handed to the server.

import { Field, Input } from "@earendil-works/elanor-react";
import { type MakeProps, useMakeState, useMessages, useMessageText } from "@earendil-works/pi-roam/v1/web";
import { useState } from "react";
import { BUILD_ID, DEFAULT_SETTINGS, messages, type SettingsChange } from "./contract.ts";
import { draftOf, settingsOf } from "./form.ts";
import { SandboxFields } from "./sandbox-form.tsx";

/** What the make form hands over. */
type Props = MakeProps<{ readonly settings: SettingsChange; readonly imageBuildId?: string }>;

/** The form: see the file's head. */
export function SandboxMake({ onState, blocked, prefill }: Props) {
	const text = useMessageText();
	const { t } = useMessages(messages);
	// Never prefill a trusted base image from a make request.
	const [image, setImage] = useState("");
	const imageBuildId = image.trim().toLowerCase();
	// A prefill's secrets carry no value the form could keep: they start empty.
	const [draft, setDraft] = useState(() => draftOf({ ...DEFAULT_SETTINGS, ...prefill?.settings, secrets: [] }));
	useMakeState(onState, () => {
		if (imageBuildId && !BUILD_ID.test(imageBuildId))
			return { kind: "missing", line: text(messages.message("imageInvalid")) };
		const read = settingsOf(draft);
		if (read.kind === "ready")
			return { kind: "ready", input: { settings: read.settings, ...(imageBuildId ? { imageBuildId } : {}) } };
		if (read.kind === "waiting") return { kind: "waiting" };
		return { kind: "missing", line: text(read.message) };
	}, [draft, text, imageBuildId]);
	return (
		<>
			<SandboxFields disabled={blocked} draft={draft} onChange={setDraft} />
			<Field.Root>
				<Field.Label>{t("imageLabel")}</Field.Label>
				<Input data-gondolin-image disabled={blocked} value={image} onValueChange={setImage} />
				<Field.Description>{t("imageHint")}</Field.Description>
			</Field.Root>
		</>
	);
}
