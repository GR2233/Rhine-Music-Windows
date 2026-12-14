# GitHub 发布页文案

仓库名：`Rhine-Music-Windows`

## 仓库 About

**简短描述（推荐）**

> Windows 上的三维音乐档案播放器，支持本地曲库、QQ 音乐与网易云音乐、多账号、歌词和便携版更新。

**备选描述**

> 把本地和在线音乐放进一面可以走近的三维专辑墙。Windows 独立衍生版，基于 Rhine-Music-Demo V0.6.1。

**Website**

留空，或填写后续的 Releases 地址。

## Topics

```text
music-player
windows
webview2
threejs
webaudio
local-first
netease-cloud-music
qqmusic
music-visualizer
portable-app
```

## Social preview

建议另做一张 1280×640 的深色专辑墙截图，文字只保留 `RHINE MUSIC WINDOWS`。不要使用包含第三方专辑封面、艺人照片或私人曲库的截图。

## Release V0.7.1

**标题**

```text
Rhine Music Windows V0.7.1
```

**说明**

```markdown
本次更新改进本地曲库索引、封面切换、音源入口和 Windows 迷你播放器。

- 根目录与一级文件夹的歌曲独立成卡，二级及更深目录按文件夹索引。
- 修复快速滚动后的专辑封面错位。
- 左上角新增音源切换按钮，专辑资料支持复制本地路径。
- 迷你播放器支持点击或拖动调整进度，可在「设置 → 播放」中关闭。
- 更新器支持校验和回滚 Node 运行环境，升级时保留曲库、账号、歌单和设置。

完整变更见 CHANGELOG.md。
```

## 发布步骤

1. 在 `Rhine-Music-Windows` 仓库根目录检查待提交内容，确认已排除 `node_modules`、`dist`、`music-data*`、日志和个人配置。
2. 将审核后的源码提交并推送到 `https://github.com/GR2233/Rhine-Music-Windows.git`。
3. 新建标签 `v0.7.1` 和 Release，上传 `RhineMusic-0.7.1-win-x64.zip`；压缩包内不要包含 `data`、账号令牌、日志或个人曲库。
4. 在仓库 About 填入上面的描述和 Topics，上传社交预览图。

不要用网页拖拽整个含 `node_modules` 的目录；只上传源码和必要素材。发布前先执行：

```sh
npm ci
npm run build
npm run check:v061
```

## 发行包检查

- 不包含 `node_modules`、`dist`、`data`、`music-data*`、日志、截图和个人路径。
- 包含 `LICENSE`、`NOTICE.md`、`README.md`、`README.upstream.md` 和 `public/licenses/`。
- 保留 `art/`、`public/assets/`、`public/fonts/` 的非代码素材权利说明。
- Windows 包保留 `RhineWeb.exe`、Node 运行时和启动脚本；删除开发用临时文件。
