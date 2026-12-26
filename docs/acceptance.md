# Loci 本地验收与迁移

## 先在隔离资料库体验

在项目根目录执行以下命令，使用临时资料库和独立的浏览器配置。macOS 的测试参数使用模拟钥匙串，不能据此判断真实凭据读写是否正常。

```sh
npm ci
npm run typecheck
npm test
npm run eval:quality
npm run ui-smoke
npm run interaction-smoke
npm run recovery-smoke
(
  set -eu
  trial="$(mktemp -d)"
  trap 'rm -rf -- "$trial"' EXIT
  KG_HOME="$trial/library" node_modules/.bin/electron --user-data-dir="$trial/profile" \
    --use-mock-keychain --no-first-run --no-default-browser-check dist/main/index.cjs
)
```

1. 体验内置示例，从「今天」打开原文。选中一句存为高亮，重开同一篇，核对原句位置。
2. 从阅读页加入复习。进入「专题与复习 → 复习」，写判断、选择支持或反例、保存。选「记得」后切换到「全部观点」，核对下一次日期。
3. 新建专题并加入示例资料。保存结论，修改后再保存，从「进展记录」载入旧版。打开关联文章后返回，核对尚未保存的文字。
4. 在笔记页粘贴 Markdown 或拖入文件。编辑后重新打开历史版本。使用设置中的导出，查看 notes、drafts、projects.md 和 reviews.md。
5. 暂停采集后存入文字，退出再打开，确认排队状态保留。继续队列后应只入库一次。重新整理已有资料时，确认手改内容、笔记、摘录和复习仍可打开。
6. 从「备份与恢复」检查资料库。创建备份，修改一篇笔记，在同一测试库预览备份后确认恢复。核对版本、摘录和原件。恢复前请等当前任务结束，清理待采集队列。
7. 键盘操作检查 Tab、方向键、Enter 和 Escape。切换浅色和深色，确认空专题的保存按钮禁用，选项展开与焦点状态清晰。

## 交互和恢复验证

构建完成后，在 macOS 上运行 `node scripts/check-reopen.mjs`。也可在命令后传入解压出的 `Loci.app` 路径，使用项目 Electron 加载包内主进程、预加载脚本和页面。测试在隔离资料库里写入笔记，依次模拟正常关窗、退出被窗口取消和后台存在隐藏窗口，通过应用的激活事件重新进入，核对笔记读取、再次写入和最终退出。

B 站采集测试需要区分服务端拒绝和传输中断。HTTP 412 应标明失败环节并停止，不能误当成没有字幕后启动付费转写。音轨传输中断可尝试同一音轨的官方备用地址。

`npm run interaction-smoke` 在独立 Electron 窗口运行，退出后清理测试库和临时配置。设置 `KG_INTERACTION_SHOTS=1` 可在 `.tmp/interaction-check/shots/` 保留界面截图。通过时输出实际通过项数、失败数和 `REOPEN_OK`，最后一个标记要求关闭并重开数据库后再次编辑、核对原文和关联。

- 交互检查包含真实指针拖动、键盘导航、模拟输入法组词、400 条模型目录、主题关系图、笔记和写作。临时文件写入阻塞与 SQLite 触发器用于验证操作失败、重试和状态回退。
- 搜索写作素材并换词，旧引用应立即消失。搜索后移走来源再插入，正文不会改变，恢复后可重新搜索并插入。保存另一份草稿不能覆盖当前的失败提示。
- 在窄窗口选择两条资料，改选、取消、重新确认、移走并撤销。核对焦点、按钮数量，以及页头总数和活动资料条数是否一致。键盘焦点停在撤销上超过 12 秒仍应可以撤销。
- 批量导入失败时不应留下半批任务。采集状态必须区分排队、暂停、重复、失败和实际入库。手机采集页连接本机 HTTP 服务，扩展弹窗用替代的浏览器接口测试，另需真机与已安装扩展验收。
- 整库恢复在隔离目录内实际打包、校验并替换数据库。测试只替代选择备份文件的系统对话框。检查取消后焦点、恢复中的并发写入、旧库旁的未提交改动副本、页面重载和数据库复检。
- 操作记录显示状态与简短原因，不记录输入正文、访问口令或文件路径。恢复时另存的手稿包含私人文字，按旧资料库的隐私要求保管。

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
node --import tsx scripts/check-recovery.mts "$trial/Loci.app/Contents/MacOS/Loci"
shasum -a 256 "$zip"
```

本地临时签名只能验证包的完整性。分发这种构建时，请在下载页明确标注签名与公证状态，并提供文件校验值。制作 Apple 公证版本时，需要在具备 Developer ID 的构建机上完成签名和公证，再在另一台干净的 Mac 上检查下载、首次打开、钥匙串、升级和恢复。


## 发布前的导入验收

- 恢复测试在独立目录生成 122 秒音频和 25 条文本。运行真实应用和 FFmpeg，转写、文本与向量接口使用回环地址上的模拟服务。第二段转写发出后强制退出并重启。检查第一段只发送一次，任务清空，片段覆盖至结尾，外键正常。
- 从最终 ZIP 解压后，用独立资料库导入真实 B 站和小红书链接。核对标题、片段起止、原件、导读、报告和任务终态。有公开字幕时确认未触发转写。使用真实模型可能收费，记录模型名与结果，勿将密钥、分享令牌或资料库提交到仓库。
- 检查微信公众号、抖音、YouTube 的可用和受限样本。登录验证页不得作为正文入库。记录各平台真实测试和固定样本测试的区别。
- 验证短链接、失效链接、断网、限流、无效模型、磁盘空间不足、混合文件夹、暂停后重启、旧版升级和备份恢复。持续批量运行时观察内存、磁盘和失败重试次数。未实测的场景单列，不能用单元测试代替线上可用性。
