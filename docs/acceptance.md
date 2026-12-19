# Loci 本地验收与迁移

## 先在隔离资料库体验

在项目根目录执行以下命令，使用临时资料库和独立的浏览器配置。macOS 的测试参数使用模拟钥匙串，不能据此判断真实凭据读写是否正常。

```sh
npm ci
npm run typecheck
npm test
npm run eval:quality
npm run ui-smoke
trial="$(mktemp -d)"
KG_HOME="$trial/library" node_modules/.bin/electron --user-data-dir="$trial/profile" --use-mock-keychain dist/main/index.cjs
```

1. 体验内置示例，从「今天」打开原文。选中一句存为高亮，重开同一篇，核对原句位置。
2. 从阅读页加入复习。进入「专题与复习 → 复习」，写判断、选择支持或反例、保存。选「记得」后切换到「全部观点」，核对下一次日期。
3. 新建专题并加入示例资料。保存结论，修改后再保存，从「进展记录」载入旧版。打开关联文章后返回，核对尚未保存的文字。
4. 在笔记页粘贴 Markdown 或拖入文件。编辑后重新打开历史版本。使用设置中的导出，查看 notes、drafts、projects.md 和 reviews.md。
5. 暂停采集后存入文字，退出再打开，确认排队状态保留。继续队列后应只入库一次。重新整理已有资料时，确认手改内容、笔记、摘录和复习仍可打开。
6. 从「备份与恢复」检查资料库。创建备份，修改一篇笔记，在同一测试库预览备份后确认恢复。核对版本、摘录和原件。恢复前请等当前任务结束，清理待采集队列。
7. 键盘操作检查 Tab、方向键、Enter 和 Escape。切换浅色和深色，确认空专题的保存按钮禁用，选项展开与焦点状态清晰。

固定样例使用本地数据和模拟回答。连接真实模型后，再抽查跨篇回答的原文对应关系、流式写作中断后原稿保留情况以及模型账单。只有主动配置的文本模型用量可以参与估算。

## 资料库异常与恢复

- 启动时遇到失效关联或全文索引异常，应用先在资料库下的 `repair-backups/` 生成修复前快照。快照与每周备份分开保存。恢复快照时只修复解压后的临时副本，原 ZIP 保持不变。
- 在「设置 → 备份与恢复 → 检查资料库」核对缺失原件和失效关联。原件丢失需要另找副本。遇到写入权限或磁盘空间不足，解决后可再次检查。若提示需要人工核对，保留快照和当前资料库，通过原有备份另行找回，不要反复清理或覆盖原库。
- 在隔离目录运行 `npm test -- tests/library-repair.test.ts tests/source-integrity.test.ts` 可复测备份失败、并发写入、迁移回滚、全文索引、草稿关联与恢复。测试自动创建临时库。

## 升级自己的资料库

先在旧版完成一次完整备份，记下文件位置并退出旧版。旧版本保存在浏览器配置中的草稿需要在原用户配置下启动新版才能迁移。迁移后检查「草稿」并再备份一次。不要让两个应用同时读写同一资料库。切换设备时恢复新生成的 ZIP，再配置本机连接。

Markdown 适合跨工具阅读和重新导入笔记，版本、证据链接和原件请用完整备份保留。恢复后原数据库与原件目录会保留同一后缀的备份副本，验收成功后再决定是否清理。

## macOS 构建检查

以下命令适用于 Apple Silicon Mac，生成本地临时签名的测试包。请使用全新的输出目录，不要覆盖正在运行的应用。

```sh
set -e
version="$(node -p "require('./package.json').version")"
out="release/v$version"
npm run build
CSC_IDENTITY_AUTO_DISCOVERY=false node_modules/.bin/electron-builder --mac dir --arm64 --publish never -c.electronDist=node_modules/electron/dist -c.directories.output="$out"
app="$out/mac-arm64/Loci.app"
codesign --force --deep --sign - "$app"
codesign --verify --deep --strict "$app"
zip="release/Loci-$version-arm64-mac.zip"
ditto -c -k --sequesterRsrc --keepParent "$app" "$zip"
trial="$(mktemp -d)"
ditto -x -k "$zip" "$trial"
codesign --verify --deep --strict "$trial/Loci.app"
node scripts/check-desktop.mjs "$trial/Loci.app/Contents/MacOS/Loci"
shasum -a 256 "$zip"
```

本地临时签名只能验证包的完整性。分发这种构建时，请在下载页明确标注签名与公证状态，并提供文件校验值。制作 Apple 公证版本时，需要在具备 Developer ID 的构建机上完成签名和公证，再在另一台干净的 Mac 上检查下载、首次打开、钥匙串、升级和恢复。
