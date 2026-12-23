# Orca Rust Language

[English](README.md) · **简体中文**

在 Orca 内置的 Monaco 编辑器中使用 [rust-analyzer](https://github.com/rust-lang/rust-analyzer)。阅读代码时可以跨文件跳转、查找引用和梳理函数调用关系，编写代码时可以使用自动补全、实时诊断和重构。

**需要配套的 Orca Rust 应用。** 插件负责运行语言服务，[宿主补丁](host-patch/orca-rust-editor.patch)负责把这些功能接入 Monaco。只在原版 Orca 1.4.304 中安装插件，编辑器里不会出现这些功能。

## 快速上手

如果已经装好 Orca Rust 和插件，直接打开包含工作区根 `Cargo.toml` 的本地目录，再打开一个 `.rs` 文件。首次查询时会建立索引。按住 ⌘ 点击一个函数调用，跳到定义后按 **Shift+F12**，就能看到哪些地方使用了它。

| 操作 | macOS 用法 |
| --- | --- |
| 跳转到定义 | ⌘ + 点击，或 F12 |
| 查找所有引用 | Shift+F12 |
| 查看类型、签名和文档 | 将鼠标悬停在符号上 |
| 查看调用关系 | 右键点击函数，选择 **Rust: 查看调用者** 或 **Rust: 查看被调用函数** |
| 搜索工作区符号 | 右键 → **Rust: Search workspace symbols** |
| 补全代码、自动导入 | 输入时自动触发，或按 Control+Space |
| 快速修复 | ⌘ + . |
| 跨文件重命名 | F2 |
| 格式化当前文件 | 右键 → **Format Document** |

将鼠标移到波浪线上可查看诊断信息。跨文件修改会先生成草稿，同一次操作可以整体撤销或重做。检查受影响的文件后，在 Orca 中保存即可。

## 从源码安装

安装脚本适用于 **Apple Silicon Mac**，需要准备 **Orca 1.4.304** 应用、Git、Node.js 24、npm、rustup 和 macOS 命令行工具。构建宿主还需要 pnpm 12.18.0 和 [Orca 源码所需的构建环境](https://github.com/stablyai/orca/tree/d1d8b6d59254a9260332cbbadcc332f8bac4f5ef)。仓库提供源码和补丁，Orca 应用与 Rust 工具链需另行安装。

### 1. 构建插件

在本仓库根目录执行以下命令，生成 `plugin/dist/worker.mjs`。

```sh
rustup component add rust-analyzer rust-src rustfmt
npm ci
npm run build
```

安装好 Rust 工具链后，可运行 `npm test`，测试会自动创建临时 Cargo 项目。如果已安装 Orca CLI，还可以运行 `orca plugin validate ./plugin --json` 检查插件。

### 2. 准备配套的 Orca Rust 应用

已有兼容的 Orca Rust 应用可以跳过此步。继续在本仓库根目录执行以下命令，使用同级的新目录存放 Orca 源码。

```sh
export ORCA_RUST_HOST_SOURCE="$PWD/../orca-rust-host"
git clone https://github.com/stablyai/orca.git "$ORCA_RUST_HOST_SOURCE"
git -C "$ORCA_RUST_HOST_SOURCE" checkout --detach d1d8b6d59254a9260332cbbadcc332f8bac4f5ef
git -C "$ORCA_RUST_HOST_SOURCE" apply --check "$PWD/host-patch/orca-rust-editor.patch"
git -C "$ORCA_RUST_HOST_SOURCE" apply "$PWD/host-patch/orca-rust-editor.patch"
pnpm --dir "$ORCA_RUST_HOST_SOURCE" install --frozen-lockfile
pnpm --dir "$ORCA_RUST_HOST_SOURCE" run build:electron-vite
node scripts/install-host.cjs
```

安装脚本默认读取 `/Applications/Orca.app`。如果 1.4.304 版保存在其他位置，请在执行最后一条命令前，将环境变量 `ORCA_RUST_BASE_APP` 设为该应用的完整路径。脚本会拒绝其他版本。

脚本会复制应用、替换副本的渲染器并在本地签名。默认安装位置为 `~/Applications/Orca Rust.app`，可以通过 `ORCA_RUST_DESTINATION` 修改。目标已存在时脚本会停止，原版应用保持不变。Orca Rust 使用独立配置，请在副本中关闭自动更新，避免上游更新覆盖补丁。

### 3. 加载插件

1. 启动 `Orca Rust.app`，进入 **设置 → 插件 → 添加插件 → 从文件夹安装**。
2. 选择构建后的 `plugin/` 目录，确认里面有 `orca-plugin.json`。检查权限并启用 **Rust Language**。
3. 打开本地 Cargo 工作区，试用上面的快捷键。重新构建插件后，从文件夹重新加载即可。

## 设置与常见问题

| 插件设置 | 默认值 | 用途 |
| --- | --- | --- |
| `serverPath` | `~/.cargo/bin/rust-analyzer` | 可改为兼容的可执行文件完整路径 |
| `checkOnSave` | 开启 | 保存时运行 Cargo 检查 |
| `buildScripts` | 开启 | 分析构建脚本生成的代码 |
| `procMacro` | 开启 | 启用过程宏 |

构建脚本和过程宏可以执行项目代码，请只对可信项目启用编辑模式。只读会话会禁用表中的三个开关。只读文件与外部依赖预览不支持重构和格式化。

- **一直在索引或查询失败**。点击状态栏的 **Rust** 重启服务，再从工作区源码发起查询。切换只读和编辑模式后也请重启服务。
- **找不到依赖**。Cargo 使用 `--locked --offline`。请确认 `~/.cargo/bin/cargo` 可用、锁文件与项目一致，依赖已缓存。对于已有锁文件的可信项目，可以先联网执行一次 `cargo fetch --locked`。
- **看不到编辑器功能**。确认启动的是配套的 Orca Rust 应用，安装插件时选择了 `plugin/` 目录。

分析索引保存在内存中，Cargo 构建缓存位于 `~/.cache/orca-rust-language`。在 macOS 上，沙箱禁止分析进程写入工作区，草稿与保存由 Orca 管理。

## 适用范围与第三方许可

适用于本地 Cargo 根目录。暂不支持 SSH、WSL、嵌套 Cargo 根目录、运行调试、宏展开视图，以及需要新建、移动或删除文件的重构。

宿主补丁包含 [Orca](host-patch/LICENSE.orca) 的部分代码。插件打包了 [vscode-jsonrpc](plugin/licenses/vscode-jsonrpc.txt)，并保留了[第三方声明](plugin/licenses/vscode-jsonrpc-thirdpartynotices.txt)。语言服务使用单独安装的本地可执行文件。
