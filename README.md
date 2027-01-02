# Gondolin sandboxes

A Pi Roam plugin: a **Gondolin sandbox** is a machine whose agents work inside a Linux micro-VM
([Gondolin](https://github.com/earendil-works/gondolin), Earendil's local sandbox) on This device by default, or on a trusted
remote host configured by the operator. The VM sees only the folders you link in, reaches only the hosts you allow, and gets your secrets only
as placeholders. A session's coding tools, terminals and Files work in it as they do on This device or an SSH host.

## What this fork adds

This is an experimental fork of [Mario Zechner's Pi Roam Gondolin plugin](https://github.com/badlogic/pi-roam-gondolin),
not an official release. It adds support for self-hosted services and custom development environments. Changes are kept in separate commits so they can be proposed upstream.

**[Private services](#private-services)** adds an optional field to each sandbox's network settings.
For example, `https://git.example:443=10.0.0.2` lets your tools use `https://git.example` only on port 443
and only if the name resolves to `10.0.0.2`. Other ports and other private hosts stay blocked. No custom
client is needed. Leave the field empty to keep upstream's network behavior.

**[Local images](#local-images)** lets you start a sandbox with your own toolchain already on disk.
Import a compatible Gondolin build on the server and paste its ID when creating the sandbox. Each sandbox
keeps its own changes. Leave the field blank for the original Alpine image.

**[Remote execution](#remote-execution)** runs the VM on a trusted host without giving the Pi server KVM
access. Each start uses a fresh system disk; `/root` and uploads stay on Pi. Local mode keeps its previous
disk behavior. The two modes are not interchangeable for a saved sandbox.
On a planned stop, the private home now stays open for guest writeback during `sync`.

**[Reset warning](#remote-execution).** Settings and agent tools now say that resetting deletes saved files
and uploads. Use Restart, not Reset, to keep your home.

**[Remote home policy](#remote-home-policy)** lets operators assign filesystem quotas before the first guest
write and refuse to boot a home whose storage policy is missing or incomplete.

**[Automatic session sandboxes](#automatic-session-sandboxes).** Opt projects in on the server. Open a normal
session for an independent machine, come back to the same session for its files. No machine needs to be
chosen. A new conversation branch within an existing session shares that session's sandbox.
When all slots are busy, a pending first message and attachment can now continue on the same page once a slot opens.
On Roam 1.12, a failed sandbox creation or first VM start can return unsent work to a draft in the same tab.
See [where to find the draft](#automatic-session-sandboxes) before sending again.

**[Project profiles](#server-managed-session-profiles).** Give new sessions a preselected build and size,
and let the server set network access for all profiled sessions in a project. No per-session setup. Moving
one out of the project stops its VM rather than transferring that access.

**[Managed remote images](#updating-remote-images).** Opt a project into changing the base image on
fresh boots of its remote session VMs. Keep their files and the original pin; don't rebase persistent local disks.

**[Work and scratch](#work-and-scratch-folders).** Start in a persistent work folder and put temporary
files and common tool caches on the disposable guest disk. Optional on remote project profiles.

**[Git in remote homes](#git-in-a-remote-home).** Create commits and clone repositories without running
the controller as root or making read-only Git objects writable.

**[Private TCP services](#raw-tcp-for-a-project).** Let a normal client like `psql` reach one approved
address and port, with permissions enforced by the service. In testing a read-only PostgreSQL role could
run an aggregate query but not delete rows. Another project could not reach the database.

**[Capacity limit](#limit-running-sandboxes).** Put an optional ceiling on running sandboxes, including
those starting up. Refuse new starts rather than interrupting an active session.

**Status:** tested on Linux x86_64 KVM with the default image and a custom build containing Nix. The tests
covered private HTTP access and revocation, restarting with a missing build, recovery after restoring the image and
reset. Remote tests used SSH with KVM denied to the Pi server. Files and uploads survived
both a daemon failure during a write and a controller restart. Stock Coding tests covered first attachments after transient
launch failures, simultaneous opens, archive/restore and session deletion. A two-host trial also switched a remote session from the stock image to a Nix build and back, retaining
its working files and upload while a second session stayed pinned.
This fork does **not** bundle a Nix image.

**Compatibility:** the plugin ID is the same as upstream's. Use one or the other, not both. Try this on a
separate Pi first; changing back with fork-specific settings has not been tested. This fork uses the
stable tool-switch API. Plugin checks and non-VM tests passed with Roam 1.11 and 1.12. Type checking and
component tests use the locked 1.11 development tools; the 1.12 test page API is different. Recheck tool
registration and permissions before upgrading to a newer Roam API.

## Install

Into a running Pi: **Add plugin** on the Plugins page with this repository's address
(`https://github.com/ppetru/pi-roam-gondolin`), or from a terminal on the Pi's machine:

```sh
pi-roam plugin install https://github.com/ppetru/pi-roam-gondolin
```

Pi Roam installs its dependencies (`npm install --omit=dev`): Gondolin (`@earendil-works/gondolin` 0.15.0, with its
platform packages: the daemon `gondolind` and, on Linux x86_64 and Apple silicon, the krun runner) and pi-env's
published daemons (`@earendil-works/pi-env` 1.11.0, for the static Linux daemon that runs in the guest). Gondolin is
loaded as it is installed (`chord.external`), not bundled. See "Requirements" for what the machine needs.

## Automatic session sandboxes

**Experimental, off by default.** Choose a dedicated project where new sessions start without a machine.
The server operator can authorize a separate default sandbox for each session directly in that project:

```sh
export PI_ROAM_GONDOLIN_PROJECTS='11111111-2222-4333-8444-555555555555'
```

Replace the example with the project's workspace ID. Use a comma-separated list for several projects, and
restart Pi. IDs are exact, not names, patterns or subtrees. Use a test project first. Do **not** give the
session agents Work on This device, a shared sandbox or any other machine. Remove inherited machine grants
and default locations first; hiding a picker is not a permission rule.

- Start a normal Coding session, with or without a first attachment. No custom start screen or provisioning
  endpoint. A worker-start hook checks the actual session's parent and agent grants, creates a sandbox with
  a stable key in the session and sets its location to `/root` before the worker runs. An attachment part
  keeps the composer waiting during placement, then allows up to 30 seconds for Files to become ready.
  Only Files receives the upload.
- Without a profile the sandbox starts with the plugin's default settings, **no linked folders, private services or secrets**.
  The server's configured remote default applies in remote mode. No one needs Use of This device to start
  an ordinary session here. Manual setup and reconfiguration still require it.
- The unit is a **Roam session**, not a tab, person or individual conversation branch. Collaborators,
  subagents and conversations in the same session share its sandbox. Reopening or restoring the session
  reuses its machine. Deleting the session removes the sandbox and its private files. Archive is not deletion.
- Enabling this applies to existing sessions too, on their next worker start. A conflicting location or
  another machine the agent can work on refuses the start instead of falling back. Turning it off stops
  future assignments; it does not remove existing sandboxes or revoke access.

**If all slots are busy**, keep the page open. Roam may say “Uploading files…” even before the
upload starts. After the two quick placement retries, a fresh sandbox capacity refusal asks Roam to
recover the session route after 15 seconds. This repeats while the route is held and capacity is still
unavailable. It does not lift a stop, reserve a slot, guarantee ordering, or interrupt another session.
In a two-slot test on Roam 1.12 the first send waited over 30 seconds, then completed with one upload
and one worker command after a slot was freed. No reload or second Send.

**If the session sandbox fails to start**, keep this tab open. On Roam 1.12 the plugin uses
`WorkerRefusals` when it cannot create the sandbox (including a failed home allocation), or when a
fresh VM start fails after two quick placement retries. Creation itself is not retried by the plugin.
The refusal clears after a minute. This does not submit anything. No command, upload or message is replayed.

- **First message with held files:** go Back in this tab. Check the draft and files in the original
  composer. Pressing Send again from a project makes a **new session**; the first session remains.
- **Text only:** once Roam knows the conversation, it can return the draft to that conversation
  instead. Reopen the session in the same tab after service returns and check there before resending.

This is not durable draft storage. Keep your original files and copy your draft before reloading. The
notice does not cover every setup error, a hung launch, or the loss of a running VM. Roam 1.11 lacks
`WorkerRefusals`; a first message can remain pending there. Check the transcript before sending again.

**Scope:** this grants compute to the project, not to a list of individual people. Anyone who can cause a
session worker to start there can cause provisioning, including by opening a session. Apply quotas and
monitor storage. This is a startup check, not an ongoing ACL enforcer. Restrict changes to machines, sharing,
project membership and moves with Roam's own permissions. Do not rely on it for mutually untrusted tenants.

### Server-managed session profiles

An optional JSON array in `PI_ROAM_GONDOLIN_PROFILES` sets different defaults for different opted-in
projects. It never grants provisioning on its own. For example, on a server with a cached custom image:

```sh
export PI_ROAM_GONDOLIN_PROJECTS='11111111-2222-4333-8444-555555555555,22222222-2222-4333-8444-555555555555'
export PI_ROAM_GONDOLIN_PROFILES='[
  {"project":"11111111-2222-4333-8444-555555555555",
   "imageBuildId":"1d86e7c2-9d2d-52ba-9985-152b988442a3",
   "cpus":2,"memory":2048,"disk":8,"idleMinutes":15,
   "allowedHosts":["cache.nixos.org"],"internalEndpoints":["https://git.example:443=10.0.0.2"]},
  {"project":"22222222-2222-4333-8444-555555555555","allowedHosts":[]}
]'
```

Only `project` is required. Each ID must occur at most once and be enabled in `PI_ROAM_GONDOLIN_PROJECTS`.
The server validates these settings at startup. No credentials, paths, folder links or launcher commands
in profiles. A profile applies to **new automatic sandbox assignments**. It does not adopt machines created
before that profile existed, nor does it affect manually created machines.

- By default image and sizing are creation defaults. `memory` is MiB, `disk` is GiB. Without a build ID the server's
  normal local or remote default applies. Remote images must still be approved on that host. Keep older
  images available for the sessions that use them.
- Network access is **deployment policy**, including for existing profiled sessions. Restart Pi to change
  it. `allowedHosts` replaces the default public list, `[]` allows none. `internalEndpoints` defaults to
  none. These grants are for everyone who can use the sandbox; do not broaden them without considering
  old work and guest startup files. Removing a profile blocks its existing sandboxes from starting; keep
  the profile with empty allow-lists instead to keep working offline.
- Settings are read-only for a profiled sandbox. Its session, original project, local machine placement and
  session agent's Work must still match. Losing that scope stops the VM. Moving a session is not a profile
  migration. Restore the original placement to use it again. As with other sharing changes, stop work before
  changing access: stopping compute is not an instantaneous network firewall or a way to recall copied data.

### Work and scratch folders

Set `"workLayout":true` in a **remote** profile to start new sessions in `/root/work`. It lives in the
same persistent home as uploads; no extra mount. The plugin does not change an existing agent's location.
On each boot the plugin makes the work and scratch directories in the guest with `/bin/mkdir -p`. If
`/root/work` is a symlink, startup fails instead of silently redirecting saved work. Use a
trusted image with `/scratch` on the disposable root disk, not a memory filesystem or symlink.

The VM environment sets `TMPDIR` to `/scratch/tmp`, `XDG_CACHE_HOME` to `/scratch/cache`, and cache paths
for uv, npm, pnpm and Go under that cache. Tools can override or ignore these defaults. Keep source,
lockfiles and unpublished work in `/root/work`: **nothing in `/scratch` survives a stop**. To reuse an
environment after a restart, keep its recipe in the home. This does not auto-run project startup files.

### Updating remote images

To roll out a build to **existing and new** automatic remote sandboxes bound to one profile, set
`"followImage":true` and an explicit `imageBuildId` on that profile. Import the build on the daemon and
include it in the remote `images` allow-list first. Restart Pi to apply configuration; drain work beforehand
because this stops running VMs. The next boot uses the selected build with the same private home. Existing
home files and startup scripts must be compatible with the new image. This is not a live system upgrade.

The option is off by default. Local disks, manual pins and sandboxes without that binding are unchanged.
A missing or unapproved selection or local-only server with `followImage` enabled rejects the configuration.
For rollback select the previous approved ID. Turning the option off restores each sandbox's **creation**
pin, not the last image it ran; a pin no longer approved cannot boot. Removing the profile still blocks starts.

### Raw TCP for a project

For a non-HTTP client such as `psql`, a server profile can also contain:

```json
{"project":"11111111-2222-4333-8444-555555555555","tcpEndpoints":["db.example:5432=10.0.0.3"]}
```

This is a **tunnel, not an HTTP exception**. The guest uses the exact DNS name and port. Gondolin's
synthetic DNS and `tcp.hosts` send that connection to the fixed private IPv4 address on the same port,
from the machine running the daemon. No wildcard, all-ports mapping, loopback or arbitrary upstream
hostname. The list is limited to 32 entries. Don't overlap an HTTP pin at the same name or IP and port.

Grant only a service where the **entire endpoint** is intended. Raw TCP bypasses HTTP filtering and
secret replacement. The client must handle authentication and, where needed, verify the server's TLS
certificate. Restrict permissions on the service itself. Never expose a database that trusts the daemon's
IP, an administrative socket, an open proxy or a service with more authority than every user of the
sandbox should have. The plugin does not supply database credentials or constrain SQL statements.

## Limit running sandboxes

Set `PI_ROAM_GONDOLIN_MAX_RUNNING=4` on the Pi server, for example, to admit at most four concurrent
sandboxes in this plugin runtime. Unset means unlimited. Use a positive integer and restart Pi. Both
manual and automatic sandboxes count, including starts in progress and VMs stopping. Opening another
channel to a running sandbox does not use another slot. A full runtime refuses a new start; it does not
queue work, evict anyone else's machine or lend it to the caller. Stop a sandbox or wait for idle shutdown
before trying again. As with other first-start failures, keep a copy of unsent drafts and files.

This limits VM starts, not saved sessions, CPU, memory, disk usage or the total across controllers. Keep
host resource limits, storage quotas and daemon cleanup independent of Pi.

## Remote execution

**Experimental, server-wide and off by default.** Use this on a separate Pi with a trusted compute host
when Pi itself cannot run VMs. It uses [Gondolin's native remote protocol](https://earendil-works.github.io/gondolin/remote/)
through a command chosen by the server operator. No worker, browser, sandbox setting or model supplies command
arguments. Existing local sandboxes are not converted. To run one again, return to local mode.

1. On the compute host install the matching `gondolind` and backend (for Linux x86_64, KVM and
   `gondolin-krun-runner` on the daemon's PATH). Use the same architecture as Pi so the staged `pi-env`
   matches. As the daemon user, import the [guest image](#local-images) and note the build ID. Protect the
   image store and use an empty, trusted working directory. A missing build can trigger a daemon registry
   lookup; restrict its egress if you require offline operation.
2. Arrange an authenticated, non-interactive byte stream to that daemon. For SSH, pin the host key, disable
   forwarding, use a dedicated account and restrict the key to a fixed command. **The daemon protocol itself
   is powerful**: it can request host paths and processes. A forced command alone does not isolate a host.
   Run the daemon with only the files, devices, resources and network access it needs. Keep launch credentials
   outside any folders allowed into guests. Trust the remote system with the data and credentials it handles.
3. Set `PI_ROAM_GONDOLIN_REMOTE` in the **server** environment and restart Pi. Example for the standard
   x86_64 build with a preconfigured SSH alias:

   ```sh
   export PI_ROAM_GONDOLIN_REMOTE='{"id":"compute","command":["ssh","-T","-oBatchMode=yes","-oStrictHostKeyChecking=yes","-oServerAliveInterval=10","-oServerAliveCountMax=3","vm-host","gondolind"],"vmm":"krun","images":["8b4c0797-b265-59c4-aade-f63a3097e792"]}'
   ```

`id` is a stable placement name, not a credential or a replacement for host authentication. Never reuse it
for a different trust domain. `command` is an argv array, `vmm` is `krun` or `qemu`, and `images` lists approved
build IDs, default first. Placement and creation pins survive edits; [managed remote images](#updating-remote-images) can override the build. A changed ID, a removed
build grant or a missing launcher fails the start; there is no fallback to a local VM. Do not mix this with
Gondolin's own remote environment switches. The usual permission to set up a sandbox is still required.

**What survives a remote stop:** the sandbox's private `/root` (including uploads), plus your explicitly
linked folders. Pi serves these from the controller over Gondolin VFS. Each start mounts the same private
`<data>/badlogic.gondolin/sandboxes/<sandbox>/home/` over the image's `/root`; put image defaults outside
that directory. Don't link other folders there. The system disk is temporary: tools installed outside
`/root` disappear at stop. Bake them into the image or keep a reproducible setup in your project. There is
no checkpoint transfer. A disconnect ends running commands; check their effects before retrying. Back up the
home and Pi state together. **Reset and deletion both remove the private home and uploads.**

On a normal stop, the plugin closes channels and gives the guest up to ten seconds to sync while the
private home is still available. A profile revocation takes priority over that wait. This is best effort,
not protection against a lost connection, interrupted command or unsaved application buffers.

The guest disk limit does not cover controller files. Provide separate storage limits. Remote filesystem
operations incur round trips and don't have all the semantics of a local disk; prefer a guest-local cache
for intensive builds. This is not a hardened multi-tenant offering. Test recovery and your workload before
using real data.

### Remote home policy

For filesystems that need per-directory provisioning, the operator can set `"homePolicy":"/absolute/path/to/program"`
in `PI_ROAM_GONDOLIN_REMOTE`. This is a trusted executable **on the Pi server**, run as the server user with
no shell, an empty supplied environment, working directory `/`, and two arguments:

- `init <absolute-home-path>` after creating an empty private directory on make or explicit reset.
  For example, assign a unique inheritable filesystem project ID under a default project quota.
- `check <absolute-home-path>` before mounting the home on **every boot**, including after restore.
  Validate the volume, assignment and inheritance. Refuse missing or partial setup. Don't repair a
  nonempty directory by changing the top-level ID: existing files might not count toward the limit.

Exit zero to proceed. A missing executable, failure or five-second timeout blocks the operation. Use
absolute paths for dependencies; don't read code from the guest, take input from it or require elevated
privileges. Keep output small (8 KiB limit). A failed check is not a request to reset or delete the home.

Omitting `homePolicy` keeps the original behavior. Deployments requiring limits must enforce this setting,
check quota enforcement and aggregate capacity before starting Pi, and preserve filesystem metadata in
backups. The plugin itself doesn't enforce byte limits or protect against an untrusted server operator.

### Git in a remote home

A non-root controller couldn't write Git objects through the remote SDK 0.15 adapter. Git creates
an object with mode `0444` and writes it through the creating descriptor. The adapter closes that
descriptor after creation, then tries to reopen the read-only file for each write. The plugin keeps
the creating descriptor for those writes in the private home only, until the guest's release event or
VM teardown. No extra privileges or broader file modes. This doesn't change linked folders.

This targets a specific SDK behavior, not full POSIX emulation. At most 128 such creations can be
pending per home. Guest releases identify a path, not a handle: a concurrent close on the same path
can end the workaround early. Check write errors and keep backups. Recheck at SDK upgrades.

## Setting one up manually

1. **Settings → + New → Gondolin sandbox** (under "Machines"), at the place it should apply to (Global for every
   project). You need Use of This device there: the sandbox can link This device's folders.
2. **Folders**: Add folder, then the folder on This device (`/home/me/code/app`), the folder in the sandbox (it
   follows the host folder's name, `/workspace/app`, until you edit it), and **Read only** (the default) or **Read and
   write**. Nothing else of This device exists in the sandbox.
3. **Secrets**: Add secret, then the environment variable's name (`GITHUB_TOKEN`), the hosts it is sent to
   (`api.github.com github.com`) and its value. The value goes to Pi when you leave its field and into Pi's vault when
   you make or save; it is never shown again: not on a page, not to an agent, not in a log. In the sandbox the
   variable holds only a placeholder; Gondolin puts the real value into the HTTPS requests to the secret's hosts on
   the way out (headers, Basic auth included), and every other host gets the placeholder.
4. **Network**: the allowed hosts, one per line, prefilled with the defaults below; trim or extend them, or **Use the
   default hosts** again. These patterns allow public hosts only. For a service on a private network use
   **Private services** [as described below](#private-services). Leave both lists empty for no HTTP(S) access.
   Gondolin intercepts TLS with a CA that the guest trusts. Git works over HTTPS, not SSH.
5. **Size**: memory (2048 MiB), processors (2), system disk (8 GiB), and stop after idle minutes (15; 0 keeps it
   running while Pi runs).
6. **Start** in its Settings (or just use it: the first use starts it). The state says what happens: Downloading the
   sandbox image (the first time on a machine, a minute or two), Starting the VM, Running. A failure says what to do,
   with its own words under Details.
7. **Try it** runs `uname -a; node -v; npm -v; python3 --version; git --version` in the VM and shows the output.
8. **Use it in a session**: under **Where it works** when you start a session (or **Change location…** in one), pick
   the sandbox among the machines, then a folder in it (`/workspace/app`, `/root`).

Use **Restart** or **Stop now** to end programs but keep the sandbox’s `/root`. **Reset sandbox…** asks for
confirmation: **Delete saved files and reset** removes the sandbox’s saved files and uploads in `/root`, as
well as installed packages. Linked folders stay. A remote reset deletes the old home **before** creating the
new one, even if that creation fails. Changing folders, secrets, network or size restarts the VM at its next use.

### Private services

To let a sandbox use an internal Git server or package cache, open its **Settings → Network → Private services**.
Enter one line per destination, for example:

```text
https://git.example:443=10.0.0.2
http://cache.example:8080=192.168.10.5
```

The part after `=` is an **address check**, not a DNS override. The machine running Gondolin must already
resolve the name to that address. In the sandbox use the normal URL, e.g. `curl http://cache.example:8080/`.
You don't need to add the name to **Allowed hosts**. Saving a change stops the VM; the next use restarts it.
Remove a line and save to revoke access.

- Use an exact DNS name, an explicit port (even 443), and an RFC 1918 IPv4 address. Up to 32 entries.
  No wildcards, credentials, paths, loopback, link-local or IPv6. No private services by default.
- For a listed name, the protocol, port and resolved address must match a line, even with `*` in **Allowed hosts**.
  A different name pointing to the same private address gets no access from this rule.
- This grants access to the **whole HTTP(S) service** from the VM, not just reads or a single URL path.
  Check which operations it exposes and whether it trusts requests from the host. Prefer HTTPS and scoped
  credentials. The address check does not encrypt HTTP or authenticate the service.
- The normal sandbox setup permissions apply. People can edit these entries; agents cannot add or change
  them through sandbox tools. Anyone who can work in the sandbox can use the configured services.

### Default public hosts

Default hosts: `registry.npmjs.org`, `registry.yarnpkg.com`, `repo.yarnpkg.com`, `nodejs.org`, `jsr.io`,
`deno.land`, `pypi.org`, `files.pythonhosted.org`, `dl-cdn.alpinelinux.org`, `crates.io`, `index.crates.io`,
`static.crates.io`, `static.rust-lang.org`, `sh.rustup.rs`, `proxy.golang.org`, `sum.golang.org`, `github.com`,
`api.github.com`, `codeload.github.com`, `objects.githubusercontent.com`, `raw.githubusercontent.com`,
`release-assets.githubusercontent.com`, `gist.githubusercontent.com`, `gitlab.com`.

Refused: guest folders `/`, `/proc`, `/sys`, `/dev`, `/run`, `/data`, `/etc/gondolin`, `/opt/pi-roam`, `/tmp`,
`/var/tmp`, `/var/cache`, `/var/log` and below them; a host folder that is missing, or is or holds Pi's own data; a
folder in the sandbox twice; a secret named like the guest's own variables (`HOME`, `PATH`, …, `GONDOLIN_*`) or twice.

## Lifecycle

- **Starts** with Start, or at its first use (a command, a terminal or a file a session's agent or a person reaches
  in it). A sandbox's first start makes its system disk from the image, in under a second.
- **Runs** while it is used: a command, an attached terminal or a running program keeps it up, and so does any
  request within its idle minutes.
- **Stops** after its idle minutes unused, with Stop now, when a change of its settings needs a new VM, on Reset,
  when it is deleted, and when the plugin stops (an Apply of it, Pi's shutdown). A stop flushes the guest's disk
  first; programs in kept terminals end with it; the next use starts it again.
- **Local mode keeps** its system disk (`/`: `/root`, `/etc`, what `apk add` installed) across stops, in Pi's data folder
  (`<data>/badlogic.gondolin/sandboxes/<sandbox>/disk.qcow2`). `/tmp`, `/var/tmp`, `/var/cache` and `/var/log` live
  in memory. Deleting the sandbox removes its folder and its secrets.

- **Remote mode keeps** the private home, not the system disk. See [Remote execution](#remote-execution).

## The image

### Local images

To start every sandbox for a particular workload with the same tools, prepare a compatible Gondolin image
once and select its **build ID** when making each sandbox. Leave the field blank for [the standard image](#standard-image).

1. On the machine running Pi, use the same OS account and Gondolin image store as the server. Import a
   **trusted** image directory (the output of a Gondolin build, including `manifest.json`):

   ```sh
   gondolin image import /path/to/guest-assets
   ```

2. Copy the `Imported buildId` UUID. In the new sandbox form, paste it into **Image build ID**.
   Use the ID, not a path, URL or tag. No image is downloaded for this sandbox. The build must already
   be in the store and match the host architecture. Agents can't select an image through their tools.
3. Set a disk size large enough for the image and your work. Start the sandbox. The ID appears in Settings;
   each sandbox gets its own writable disk. To use a different build, make a **new** sandbox.

Use a Gondolin guest, not a generic VM image or container tarball. It needs the guest helpers for your
backend, `/bin/bash`, `/root`, the usual system `PATH` and support for growing the system disk. **Try it**
also expects the tools listed above. The plugin provides `pi-env` at runtime. Test without linked folders or
secrets first: an image runs code with the sandbox's access. An ID selects a local build, not a publisher;
verify the source yourself and protect the server's image store from untrusted writes.

Keep the original image with your backups. If it disappears, the sandbox refuses to start rather than
silently creating a new disk. Reimport the exact build and start again. If the disk or `disk.json` alone
is missing, restore the matching pair. **Reset sandbox…** deliberately discards work and starts again
from the same selected build. It is not a recovery command.

### Standard image

The default is the plugin's Alpine Linux 3.23 build with

- the shell and command line: bash, coreutils, findutils, grep, sed, gawk, diffutils, patch, file, tree, less,
  procps, psmisc, util-linux, vim;
- source control and network: git with LFS, the GitHub CLI (`gh`), curl, wget, ca-certificates, OpenSSH's client,
  rsync;
- search and data: ripgrep, fd, jq, yq, sqlite; archives: zip, unzip, tar, gzip, xz, zstd, bzip2;
- building: gcc, g++, make, cmake, pkgconf, the kernel headers (`build-base`, `linux-headers`);
- languages: Node.js 24 (the current LTS) with npm 11, Python 3.12 with pip, venv, virtualenv, its headers and uv.

About 750 MB in a 1 GB root file system. Rust and Go are not in it: install them in the sandbox (rustup's and Go's
hosts are allowed by default).

- **Where it comes from**: release [v0.1.0](https://github.com/badlogic/pi-roam-gondolin/releases/tag/v0.1.0) of
  the upstream repository, one tarball per architecture (`pi-roam-sandbox-0.1.0-x86_64.tar.gz`, 293 MB;
  `pi-roam-sandbox-0.1.0-aarch64.tar.gz`, 274 MB) and `SHA256SUMS`. A sandbox's first start on a machine downloads
  the one for the machine's architecture, refuses it unless its size, SHA-256 and Gondolin build id are the ones
  pinned in `image.ts` (`IMAGE_RELEASES`), and imports it.
- **Where it is kept**: Gondolin's image store (`~/.cache/gondolin/images`) as `pi-roam-sandbox:0.1.0`, once per
  machine. A system disk stays on the image it was made from while that image is in the store; Reset makes it anew
  from the current one.
- **How to rebuild it**: the packages and the Alpine release are `IMAGE_PACKAGES` and `imageConfig` in `image.ts`.
  `npm run build:image -- <out folder> [x86_64] [aarch64]` builds each with Gondolin's builder (in Docker or Podman
  where `lz4`, `cpio` and `e2fsprogs` are missing; aarch64 builds on x86_64 too, nothing of it runs), packs the
  tarballs, imports the host's into the store and prints the pins. For a new image: raise `IMAGE_VERSION`, paste the
  pins into `IMAGE_RELEASES`, set `IMAGE_BASE_URL` to the new release's download address, and upload the tarballs
  there. Builds are not byte-reproducible: the pins name the very tarballs uploaded. Without `IMAGE_BASE_URL`, Linux
  builds the image itself at the first start; a Mac never does (it would need e2fsprogs and a container).

## For agents

A sandbox is a machine, so with Work on it your coding tools and terminals run in it, as root in an Alpine Linux
guest, `~` being `/root`. Find sandboxes with `pi__things__workspace__things({ kind: "badlogic__gondolin__sandbox" })`
(or every machine with `"pi__environments__machine"`) and move with `pi__sessions__session__configure({ location: {
machine, folder } })`. That tool is one of the Session tools, which a place can leave out: without it, ask a person to
change the session's location. Only the folders the sandbox links in are This
device's. Network access is HTTP(S) to allowed hosts plus any explicit project TCP grants. A secret is an environment variable holding a
placeholder: use it as the value (`curl -H "Authorization: Bearer $GITHUB_TOKEN" …`), and it works for its hosts.

The tools over sandboxes (code mode, `api("badlogic__gondolin__sandbox")`) come from a set, **Sandbox tools**
(`badlogic.gondolin.tools`): one at Global with every tool on. Settings → Things → Agent tools → Sandbox tools switches
single ones off for a place and everything below it (Override here), or takes them out (Disable here). A closed place
(Inherit things off) has no sandbox operations until somebody lets the set in or makes one there. Stable Roam
still offers the set's own `badlogic__gondolin__tools` controls when no set is held. Making the first set needs
Admin. To withhold these controls too, supply a set with `manage` off. Working in a sandbox never depends on it.

With the tools, what agents may do with a sandbox is its two ticks for them, both at Admin (an elevation): agents that
only work in a sandbox neither read nor change it, nor disable, move or delete it.

- `config` (Inspect): its settings (folders, secrets' names and
  hosts, never their values, allowed hosts, private services, size, idle minutes), its VM's state and last problem, and whether you may
  manage it.
- `configure`, `make`, `start`, `stop`, `restart`, `reset`, `try_it` (Manage).
  `configure`, `make` and `reset` also need Work on This device where you are, checked on the server as Use is for
  people: a project that hides This device keeps its agents from linking in This device's folders. `configure` takes
  each field only when given (`mounts` and `allowedHosts` replace their lists); `secrets` lists those to keep, with
  their hosts. Agents never hand Pi a secret's value: a person adds one in Settings.

```ts
const boxes = await tools.pi__things__workspace__things({ kind: "badlogic__gondolin__sandbox" });
const box = boxes.find((b) => b.may.includes("work"));
if (box === undefined) return "no sandbox I may work in here";
// Without Session tools here there is no such tool: ask a person to change the session's location to this.
if (!("pi__sessions__session__configure" in tools)) return { machine: box.thing, folder: "/workspace/app" };
await tools.pi__sessions__session__configure({ location: { machine: box.thing, folder: "/workspace/app" } });
```

## Requirements: the VM backend, per system

Chosen per system in `backend.ts`, never left to a guess, and checked before a start:

| This device | Backend | Needs |
| --- | --- | --- |
| Linux x86_64 | krun on KVM | read and write access to `/dev/kvm` (the `kvm` group: `sudo usermod -aG kvm "$USER"`, then restart Pi); the runner comes with Gondolin's npm package |
| macOS, Apple silicon | krun on Hypervisor.framework | nothing more: the runner comes with Gondolin's npm package (`@earendil-works/gondolin-krun-runner-darwin-arm64`), signed with the hypervisor entitlement, which Gondolin checks before it boots |
| Linux arm64 | QEMU with KVM | `sudo apt install qemu-system-arm` and `/dev/kvm` (Gondolin publishes no krun runner for it) |
| macOS, Intel | QEMU with HVF | `brew install qemu` |
| Windows | none | Gondolin has no Windows host |

The guest runs pi-env's daemon for Linux, statically linked (Alpine has no glibc), linked in read-only at
`/opt/pi-roam`: Pi Roam's own where it is static (a release's), else the published one this plugin depends on.

## Security notes

- **Every VM has an explicit allow-list.** Gondolin's own default is open egress: without HTTP hooks (the SDK without
  `allowedHosts`, the CLI without `--allow-host`) a guest reaches every public host. And on Gondolin 0.15.0's krun
  runner a VM started without a network device (`netEnabled: false`) is not cut off: libkrun's transparent socket
  impersonation hands the guest the host's own sockets, unmediated (a guest reached `http://1.1.1.1` that way;
  Gondolin's newer releases refuse such a VM). So the plugin starts every VM, the system disk's included, through
  one guard (`network.ts`): Gondolin's declarative policy (`createHttpHooks`) with the sandbox's list, never
  `netEnabled: false`, and never an empty list: no host allowed is the one host `deny-all.invalid`, which never
  resolves, so the daemon's default for a missing list (every host) can't apply either. The daemon enforces it the
  same on every backend (krun on Linux and macOS, QEMU). Tests check the list the daemon receives for every VM a
  sandbox starts, and on Linux that a VM with no host allowed gets no answer from `http://1.1.1.1` or
  `https://example.com`.
- Private service exceptions use Gondolin's `allowedInternalHosts` with internal blocking still on. Because that
  setting applies to all ports, an `isIpAllowed` callback also checks the exact endpoint. Only sandboxes with
  configured private services need this callback. The separate VM that prepares a new system disk gets no grants.
- Server profiles can additionally provide exact raw TCP mappings. These bypass the HTTP rules. This plugin
  does not combine them with sandbox secrets.
- Sandbox secrets are placeholders in the guest environment. The server, VM host and destination service must be
  trusted with the values. A placeholder still confers authority; a service that echoes a header could reveal it.
  A test with a synthetic bearer token reached the pinned HTTP service with the right header. Another port was
  denied and a redirect to a different hostname did not carry that token. Use HTTPS for real credentials.
- A sandbox can't link in Pi's own data or state folders, or a folder holding them.

## Limits

- A crash of Pi's server stops its VMs at once (Gondolin's daemon exits with its controller): what the guest had not
  flushed may be lost; its journal keeps the disk consistent.
- An Apply of this plugin restarts every running sandbox's VM.

## Develop

Pi Roam is a development dependency from npm (`@earendil-works/pi-roam` 1.11.0, its types, `pi-roam plugin check`
and the test loaders) and a peer (`^1.11.0`): Pi Roam's own install of this plugin (`npm install --omit=dev`) leaves it
out and uses the running Pi's.

```sh
npm install --ignore-scripts
npm run format
npm run check
npm test          # unit tests; with /dev/kvm also the VM and end-to-end tests (GONDOLIN_TESTS=0 skips those)
npm run test:page
npm run build:image -- <out folder> [x86_64] [aarch64]   # the image's release tarballs and their pins
```
