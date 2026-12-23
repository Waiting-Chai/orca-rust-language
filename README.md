# rust-syntax

**English** · [简体中文](README.zh-CN.md)

Rust code intelligence for Orca’s built-in Monaco editor, powered by a local [rust-analyzer](https://github.com/rust-lang/rust-analyzer). Get diagnostics as you type, jump to definitions and rename symbols across files. Refactorings open as drafts with grouped undo. Review the changes before saving.

**A compatible Orca host is required.** The [host patch](host-patch/orca-language-provider.patch) connects Monaco to language plugins. This repository defines the v1 interface. Stock Orca 1.4.318 cannot display these diagnostics by loading the plugin alone. The plugin retains the `rust.language.query` command for the earlier Orca Rust host.

## Try it

Open a local Cargo workspace at the folder containing the root `Cargo.toml`. Open a Rust source file in the crate and wait for the initial index. In a scratch project, try these lines inside `fn main()`.

```rust
let unused_value = 42;
missing_function();
```

The unused variable should get a warning and the unresolved call an error. Hover over an underline to see the reason. A syntax error such as `pub dd() {}` at module scope should also appear before saving. Fix it with `pub fn dd() {}`. Saving can add compiler diagnostics from Cargo.

| Action | macOS |
| --- | --- |
| Go to definition / find references | ⌘-click or F12 / Shift+F12 |
| Inspect types and docs | Hover over a symbol |
| Complete code / apply a quick fix | Control+Space / ⌘+. |
| Rename across files | F2 |
| Explore calls or search symbols | Right-click → **Show callers**, **Show callees** or **Search workspace symbols** |
| Format the file | Right-click → **Format Document** |

## Install from source

Use Git, Node.js 24.16+ in the 24.x line, npm and rustup. The commands below target macOS. Run them from this checkout.

### 1. Build the plugin

```sh
rustup component add rust-analyzer rust-src rustfmt
npm ci
npm run package
```

The last line prints a new folder under `artifacts/rust-syntax-*`. Keep that folder for installation. It contains the manifest, bundled worker and dependency licenses. To verify the source, run `npm test`. To check the package with the Orca CLI, run `orca plugin validate <folder> --json` with the printed path.

### 2. Start a compatible host

Skip this step if your host already includes the bridge. For a fresh checkout, install pnpm 12.18.0, Bun 1.5.0 and the [Orca build prerequisites](https://github.com/stablyai/orca/blob/aecfd83594b072f93a798908351281e77f2f3d45/docs/development.md). Use an unused sibling directory. The following commands start a separate development profile and leave the installed app intact.

```sh
host="$PWD/../orca-language-host"
patch="$PWD/host-patch/orca-language-provider.patch"
git clone https://github.com/stablyai/orca.git "$host"
git -C "$host" checkout --detach aecfd83594b072f93a798908351281e77f2f3d45
git -C "$host" apply --check "$patch"
git -C "$host" apply "$patch"
cd "$host"
pnpm install --frozen-lockfile
pnpm dev --worktree-profile
```

The patch also adds `docs/reference/plugin-language-providers.md` to the host checkout. It describes the `orca.language.v1.<languageId>` command, handshake, request fields and result types.

### 3. Enable Rust Language

In the patched window, go to **Settings → Plugins → Add plugin → From a folder**. Select the folder printed in step 1 and review the requested access. Enable **Rust Language** (plugin ID `rust-language`). Open a local Cargo workspace in this window.

The trusted worker runs with your account’s privileges and receives unsaved Rust buffers. Only enable it for trusted code. The host needs exactly one approved provider for Rust. Disable competing providers if actions are missing.

## Settings and troubleshooting

| Setting | Default | Effect |
| --- | --- | --- |
| `serverPath` | `~/.cargo/bin/rust-analyzer` | Override with an absolute executable path. |
| `checkOnSave` | On | Request Cargo checks on save. |
| `buildScripts` | On | Analyze generated code from build scripts. |
| `procMacro` | On | Expand procedural macros. |

- **Only syntax colors** — Check that the patched window is active and the plugin is enabled there. Click **Rust** in the status bar to restart analysis. Start from a file inside the workspace.
- **Missing dependencies** — Cargo runs with `--locked --offline`. Ensure the lockfile is current and Cargo is available at `~/.cargo/bin/cargo`. Run `cargo fetch --locked` in the trusted project with network access to populate the cache.
- **Read-only files** — Analysis disables check-on-save, build scripts and procedural macros in read-only sessions. Build scripts and macros can execute project code in editable sessions. The editor blocks edits to read-only files and external dependencies.

Cargo build output goes to `~/.cache/orca-rust-language`. On macOS the analysis sandbox blocks writes to the workspace. SSH, WSL, nested Cargo roots, run/debug controls and refactorings that create, move or delete files are outside the supported setup.

The patch includes code from [Orca](host-patch/LICENSE.orca). The plugin bundles [vscode-jsonrpc](plugin/licenses/vscode-jsonrpc.txt) with its [third-party notices](plugin/licenses/vscode-jsonrpc-thirdpartynotices.txt). Install rust-analyzer separately.
