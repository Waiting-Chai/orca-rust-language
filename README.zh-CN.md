# Orca 的 Rust Syntax 插件

[English](README.md)

在 **Orca 桌面版 1.4.320 及以上版本**打开 Rust 文件即可使用。**Rust** 视图基于 CodeMirror 6，连接本机 rust-analyzer，输入时就能看到错误和警告。**源码（Source）** 视图使用 Orca 自带的编辑器和插件提供的 TextMate 语法高亮。两个视图都由同一个插件提供，无需修改 Orca 或安装第二个应用。

![Rust 编辑器里的未使用变量警告和类型错误](images/rust-editor.png)

## 安装

准备好 rustup 管理的 Rust 工具链和 Orca CLI，然后在终端运行以下命令。

```sh
rustup component add rust-analyzer rust-src
orca plugin install Waiting-Chai/rust-syntax@feat/language-provider-v1
```

核对插件来源和权限，确认信任后执行 Orca 输出的批准命令。分支中已包含运行文件。也可以在干净的仓库副本根目录运行 `orca plugin install .`。两种方式选一种，避免出现重复的编辑器。

## 查看效果

1. 在 Orca 中打开本地 Cargo 项目。先保存已有草稿，再重新打开 `src/main.rs`。如果当前显示源码，使用标签页上方的视图切换按钮选择 **Rust**。
2. 在练习项目中试试下面的代码。鼠标悬停在波浪线上可以查看原因，点击编辑器底部的错误和警告计数可以展开问题列表。按 **Ctrl+Space** 触发补全。
3. 在 **Rust** 视图中，按住 **⌘**（其他平台上按住 **Ctrl**），用鼠标左键点击 `main` 中的 `example()`，或将光标放在函数名上按 **F12**。编辑器会选中定义，支持跳转到同一本地工作区内已匹配的其他 `.rs` 文件。工作区外的标准库或第三方依赖不会打开。
4. 保存文件触发编译检查。将 `"hello"` 换成 `42`，再把 `unused_value` 改成 `_unused_value`，两处提示就会消失。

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

## 使用范围

- Rust 视图支持实时诊断、悬停信息和基础补全。Orca 管理文件草稿和保存。源码视图提供高亮，插件不会向 Monaco 注入诊断。
- Orca 只向自定义编辑器提供文档内容。插件在当前工作区内按初始文本匹配本地 Rust 文件。多份文件完全相同时请选中正确的相对路径。未匹配的草稿可以保存后重试。匹配时跳过隐藏目录、符号链接、target、vendor 和 node_modules。单个文件最多分析 4 MiB，查找时最多检查 10 万个目录项。
- 语言分析需要本地 Cargo 项目。Cargo 使用独立的构建目录，按锁文件离线检查。如果依赖尚未缓存或 Cargo.lock 缺失、过期，请先按项目惯用的 Cargo 流程准备好依赖。Rust 视图依赖桌面版的隔离框架。
- 获批的 Node 后台进程以当前用户权限运行，申请读取工作区和管理自身设置的权限。Orca 的 `editor.open` 还要求 `workspace:write` 权限，插件只用它打开定义所在的标签页。跳转不会保存草稿。请只在可信项目中启用。构建脚本和过程宏可能执行项目代码，插件设置里可以关闭这两项、调整保存检查或指定 rust-analyzer 路径。只读文件禁用构建脚本、过程宏和保存检查。

## 本地验证

```sh
npm ci
npm test
npm run package
```

最后一条命令会输出独立的安装目录，可对该目录运行 `orca plugin check`。集成测试使用真实的 Cargo 和 rust-analyzer。已在 macOS 的 Orca 桌面版 1.4.320 上验证。

[Rust TextMate 语法文件](https://github.com/dustypomerleau/rust-syntax/tree/24e041c9b0bd625bb5704550f09fc9c1c5830efa)由 Dustin Pomerleau 编写。依赖许可见 [plugin/licenses](plugin/licenses)。
