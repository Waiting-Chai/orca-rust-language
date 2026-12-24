# Rust Syntax for Orca

[简体中文](README.zh-CN.md)

Open a Rust file in **Orca Desktop 1.4.320 or later**. The **Rust** tab view uses CodeMirror 6 and your local rust-analyzer to show errors and warnings as you type. **Source** uses the built-in editor with a TextMate grammar. Both views ship in one plugin. No Orca patch or second app is required.

![Rust editor with an unused variable and a type error](images/rust-editor.png)

## Install

Use a local Rust toolchain managed by rustup. Run the following in a terminal with the Orca CLI installed.

```sh
rustup component add rust-analyzer rust-src
orca plugin install Waiting-Chai/rust-syntax@feat/language-provider-v1
```

Review the plugin and run the approval command printed by Orca if you trust it. This branch includes the runtime files. To install from a clean checkout instead, use `orca plugin install .` from its root. Use one installation method to avoid duplicate editors.

## Try it

1. Open a local Cargo project in Orca. Save any existing draft and reopen `src/main.rs`. Choose **Rust** in the tab's view switcher if **Source** is showing.
2. In a scratch project, try the example below. Hover over a squiggle or click the counts in the editor footer. Completion is available with **Ctrl+Space**.
3. In the **Rust** view, hold **⌘** on macOS or **Ctrl** on other platforms and click the `example()` call. You can also place the cursor on the name and press **F12**. The editor selects the definition, including across matched `.rs` files in the same local workspace. Definitions outside the workspace, including most third-party dependencies, stay closed.
4. Save to run the configured compiler check. Replace `"hello"` with `42` and prefix `unused_value` with an underscore to clear both issues.

```rust
fn example() {
    let unused_value = 42;
}

fn main() {
    example();
    let count: i32 = "hello";
    let _ = count;
}
```

## How it works

- The Rust editor adds live diagnostics, hover and basic completion. Orca manages the file buffer and saving. The Source view only receives highlighting. The plugin does not inject markers into Monaco.
- Orca provides document text without a path. The worker matches the initial text against local Rust files in the focused workspace. Choose the correct path if several match. If a draft cannot be matched, save and retry. Hidden directories, symlinks, target, vendor and node_modules are skipped. Analysis is limited to 4 MiB per file and discovery to 100,000 directory entries.
- Analysis requires a local Cargo project. Cargo uses locked, offline mode and a separate target directory. Missing dependencies or a missing or stale Cargo.lock can limit checks. Prepare the project using its usual Cargo workflow first. The Rust view requires isolated frames on desktop.
- The approved Node worker runs with your user privileges. It requests workspace read access and its own settings. Orca also requires `workspace:write` for `editor.open`. The plugin uses this permission only to open a definition in another tab. Jumping does not save your draft. Only use it with trusted projects. Build scripts and procedural macros may execute project code. Plugin settings control both, save checks and the rust-analyzer executable. Read-only documents disable those checks, build scripts and macros.

## Verify a checkout

```sh
npm ci
npm test
npm run package
```

The last command prints a fresh installable folder. Run `orca plugin check` on that folder. The integration tests use real Cargo and rust-analyzer. Tested on macOS with Orca Desktop 1.4.320.

The [Rust TextMate grammar](https://github.com/dustypomerleau/rust-syntax/tree/24e041c9b0bd625bb5704550f09fc9c1c5830efa) is by Dustin Pomerleau. Bundled dependency notices are in [plugin/licenses](plugin/licenses).
