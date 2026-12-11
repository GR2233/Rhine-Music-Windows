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

## Release V0.7.0

**标题**

```text
Rhine Music Windows V0.7.0
```

**说明**

```markdown
首个 Windows 独立发行版，基于 RonaldDeng / Rhine-Music-Demo V0.6.1。

### 新增

- Windows WebView2 外壳与便携版启动器
- 本地曲库扫描、三维专辑架、详情页、歌词和播放队列
- QQ 音乐与网易云音乐在线音源
- 多账号管理、切换与退出登录清理
- 网易云模式只载入自己创建的歌单
- 大曲库文件位置索引、播放尺缓存和封面快速层

### 说明

- 仅提供 Windows 10/11 x64 便携版；需要 WebView2 运行时。
- 在线音源使用非官方接口，版权、接口和会员限制可能变化。
- 图像、字体、模型、声音及《明日方舟》相关素材不随 MIT 授权，详见 NOTICE.md。
- 本项目为独立爱好者工程，与《明日方舟》官方、LBEILC 或 RonaldDeng 没有隶属或授权合作关系。

完整变更见 CHANGELOG.md。
```

## 首次发布步骤

当前目录还没有 Git 仓库，也没有 GitHub 登录凭据。推荐用 GitHub Desktop 或本机 Git 发布：

1. 在 GitHub 新建 **Public** 仓库 `Rhine-Music-Windows`，不要勾选自动生成 README、LICENSE 或 .gitignore。
2. 在 `源码\Rhine-Music-Demo-main` 初始化 Git，确认 `.gitignore` 已排除 `node_modules`、`dist`、`music-data*`、日志和个人配置。
3. 提交并推送到 `https://github.com/GR2233/Rhine-Music-Windows.git`。
4. 新建标签 `v0.7.0` 和 Release，上传 Windows 便携版压缩包；压缩包内不要包含 `data`、账号令牌、日志或个人曲库。
5. 在仓库 About 填入上面的描述和 Topics，上传社交预览图。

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
