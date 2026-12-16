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

## Release V0.8.0

**标题**

```text
Rhine Music Windows V0.8.0
```

**说明**

```markdown
Windows 10／11 x64 用户请下载 `RhineMusic-0.8.0-win-x64.zip`，完整解压后运行 `RhineWeb.exe`。

### 本次更新

- 新增 WASAPI 共享和独占输出，支持选择设备、跟随系统默认设备和 ReplayGain 音量均衡。需要与浏览器同时播放声音时请选择共享模式。
- 本地曲库改用 SQLite，支持增量同步、暂停扫描和复用已有索引。首次升级会迁移旧索引并保留原文件，正常情况下无需完整重建。
- QQ 音乐和网易云音乐支持搜索歌单以外的歌曲、查看详情、选择音质和收藏到平台歌单。播放和账号请求直连平台，实际可用内容和音质取决于平台及账号权限。
- 改进在线切歌、拖动进度、预加载和登录状态恢复，增加界面字号设置。

### 从旧版升级

1. 从系统托盘完全退出播放器。建议先备份旧目录中的 `data` 文件夹。
2. 将新版解压到单独的目录，把新版 `更新.cmd` 复制到旧目录，替换同名脚本。
3. 将包含新版 `RhineWeb.exe` 的整个文件夹拖到旧目录的 `更新.cmd` 上，更新完成后从原位置启动。

更新保留曲库、歌单、账号和设置。请勿把新版文件夹直接覆盖到旧版目录。
```

## 发布步骤

1. 在仓库根目录执行下列检查，确认 Git 待提交文件与 `scripts/distribution-files.json` 一致。确认提交邮箱符合自己的隐私设置。
2. 将审核后的源码提交并推送到 `https://github.com/SkadiGu/Rhine-Music-Windows.git`。
3. 在对应提交上创建标签 `v0.8.0` 和 Release，上传 `RhineMusic-0.8.0-win-x64.zip`。

```sh
npm ci
npm ci --prefix qq-api
npm run build
npm run check:online
node --test scripts/check-library-database.mjs
node scripts/check-distribution.mjs
npm run check:v061
```

## 发行包检查

- 源码只包含审核通过的文件。排除依赖安装目录、原生构建产物、`dist`、账号、私人曲库、日志和本机配置。
- Windows 便携包包含主程序、更新脚本、原生音频引擎、Node 运行时、前端构建产物及运行依赖。请使用未启动过的干净副本。
- 保留源码及随包的许可证和署名。核对版本号、文件清单与压缩包校验值，确认能从旧版升级并保留数据。
