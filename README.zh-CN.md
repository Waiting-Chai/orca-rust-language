# rust-syntax

[English](README.md) · **简体中文**

在 Orca 内置的 Monaco 编辑器里使用本地 [rust-analyzer](https://github.com/rust-lang/rust-analyzer)。输入时就能看到错误和警告，也可以跳转定义、查找引用、跨文件重命名。重构结果会保留为编辑器草稿，支持整组撤销，检查后再保存。

**需要带语言服务接口的 Orca。** 本仓库的[宿主补丁](host-patch/orca-language-provider.patch)负责把 Monaco 接到语言插件。v1 接口由本项目定义。在标准版 Orca 1.4.318 中单独安装插件，编辑器仍然无法显示这些诊断。插件也保留了旧版 Orca Rust 使用的 `rust.language.query` 命令。

## 快速体验

在本机打开包含根 `Cargo.toml` 的工作区，进入项目用到的 `.rs` 文件，等待首次索引完成。在示例项目的 `fn main()` 里输入以下两行。

```rust
let unused_value = 42;
missing_function();
```

未使用的变量应当出现警告，找不到的函数应当出现错误。把鼠标放到波浪线上可以查看原因。在模块顶层输入 `pub dd() {}`，保存前就应看到语法错误，补成 `pub fn dd() {}` 即可修正。保存后，Cargo 检查还可能补充编译器诊断。

| 操作 | macOS |
| --- | --- |
| 跳转定义 / 查找引用 | ⌘ 单击或 F12 / Shift+F12 |
| 查看类型和文档 | 鼠标悬停在符号上 |
| 代码补全 / 快速修复 | Control+Space / ⌘+. |
| 跨文件重命名 | F2 |
| 查看调用关系或搜索符号 | 右键 → **查看调用者**、**查看被调用函数** 或 **搜索工作区符号** |
| 格式化文件 | 右键 → **格式化文档** |

## 从源码安装

准备好 Git、Node.js 24.16 或更新的 24.x 版本、npm 和 rustup。以下命令适用于 macOS，从本仓库根目录执行。

### 1. 打包插件

```sh
rustup component add rust-analyzer rust-src rustfmt
npm ci
npm run package
```

最后一行会输出新建的 `artifacts/rust-syntax-*` 文件夹路径，安装时选择这个文件夹。里面只有插件清单、打包后的工作进程和依赖许可文件。运行 `npm test` 可测试源码。已安装 Orca CLI 时，可以把输出路径代入 `orca plugin validate <文件夹> --json` 校验安装包。

### 2. 启动兼容宿主

已有带接口的宿主可以跳过这一步。首次构建请安装 pnpm 12.18.0、Bun 1.5.0 和 [Orca 构建依赖](https://github.com/stablyai/orca/blob/aecfd83594b072f93a798908351281e77f2f3d45/docs/development.md)。请使用尚未存在的同级目录。下面的命令会启用独立的开发配置，保留原有 Orca 应用。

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

应用补丁后，宿主源码中的 `docs/reference/plugin-language-providers.md` 介绍了 `orca.language.v1.<languageId>` 命令、握手过程、请求字段和返回值。

### 3. 启用 Rust Language

在打过补丁的窗口里进入 **设置 → 插件 → 添加插件 → 从文件夹添加**，选择第 1 步输出的文件夹，查看权限并启用 **Rust Language**（插件 ID 为 `rust-language`）。然后在这个窗口里打开本地 Cargo 工作区。

插件工作进程以当前用户的权限运行，会收到尚未保存的 Rust 文本。请只在可信项目中使用。同一语言只能有一个已批准的服务提供者。如果没有出现编辑器功能，请检查是否启用了多个 Rust 语言服务插件。

## 设置与排查

| 设置项 | 默认值 | 作用 |
| --- | --- | --- |
| `serverPath` | `~/.cargo/bin/rust-analyzer` | 可填入其他可执行文件的绝对路径。 |
| `checkOnSave` | 开启 | 保存后运行 Cargo 检查。 |
| `buildScripts` | 开启 | 分析构建脚本生成的代码。 |
| `procMacro` | 开启 | 展开过程宏。 |

- **只有语法着色** — 确认当前窗口带有补丁，且已在该窗口启用插件。点击状态栏的 **Rust** 重启服务，再打开工作区内的文件。
- **缺少依赖** — Cargo 使用 `--locked --offline`。请确保锁文件有效，且 `~/.cargo/bin/cargo` 可用。可在可信项目中联网运行一次 `cargo fetch --locked` 缓存依赖。
- **只读文件** — 只读会话会关闭保存检查、构建脚本和过程宏。可编辑会话的构建脚本和过程宏可能执行项目代码。编辑器会阻止修改只读文件和外部依赖。

Cargo 构建产物保存在 `~/.cache/orca-rust-language`。macOS 下分析进程的沙盒会阻止写入工作区。当前支持本地 Cargo 根目录，暂不支持 SSH、WSL、嵌套 Cargo 根目录、运行调试，以及创建、移动或删除文件的重构操作。

宿主补丁包含 [Orca](host-patch/LICENSE.orca) 的代码。插件打包了 [vscode-jsonrpc](plugin/licenses/vscode-jsonrpc.txt) 及其[第三方声明](plugin/licenses/vscode-jsonrpc-thirdpartynotices.txt)。rust-analyzer 需单独安装。
