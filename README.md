# Rhine Music Windows

**在 Windows 上，把音乐放进一面可以走近的三维专辑墙。**

本地曲库、QQ 音乐、网易云音乐，三维玻璃专辑架、详情页、逐行歌词和播放队列，集中在一个本机运行的播放器里。

> **独立衍生版声明**
>
> 本项目是 [RonaldDeng / Rhine-Music-Demo](https://github.com/RonaldDeng/Rhine-Music-Demo) V0.6.1 的 Windows 衍生版，由 [GR2233](https://github.com/GR2233) 独立维护。它不是 RonaldDeng 维护的 macOS 主线，也不代表上游作者参与、认可或提供支持。上游版本、作者署名和 MIT 许可继续保留。

## 界面

| 月影 | 晨雾 |
| --- | --- |
| ![月影主题的三维专辑架](docs/media/v0.7.0/shelf-night.jpg) | ![晨雾主题的三维专辑架](docs/media/v0.7.0/shelf-morning.jpg) |

| 专辑详情 | 全屏歌词 |
| --- | --- |
| ![专辑详情页](docs/media/v0.7.0/detail.jpg) | ![全屏歌词界面](docs/media/v0.7.0/lyrics.jpg) |

| 缩略图总览 | 外观与画质 |
| --- | --- |
| ![专辑架缩略图总览](docs/media/v0.7.0/overview.jpg) | ![外观、主题和画面质量设置](docs/media/v0.7.0/settings.jpg) |

截图来自 V0.7.0 Windows 构建；专辑架、总览和设置使用内置演示封面，详情与歌词使用在线曲目，不包含账号或私人曲库信息。完整说明见 [配图说明](docs/media/v0.7.0/README.md)。

## 功能

- **本地音乐**：扫描本地文件夹，按流派、歌手或专辑名浏览；支持封面、曲目、专辑介绍和制作信息。
- **在线音源**：QQ 音乐与网易云音乐模式；扫码登录后可读取自己的歌单并在本机播放。
- **多账号**：同一平台可添加多个账号并切换；登录状态由本机服务保存，升级播放器后仍然有效。
- **三维专辑架**：玻璃 CD 盒、晨雾／月影主题、详情页、缩略图总览和键盘／滚轮浏览。
- **歌词**：本地 LRC／内嵌歌词优先，缺失时按曲目查询在线来源；支持字体、字号和高亮位置设置。
- **播放**：播放队列、随机／列表循环、歌曲衔接、音量与输出设置。
- **Windows 便携版**：`RhineWeb.exe` + 内置 Node 运行环境，不需要另装开发工具；数据与程序分开保存。

## 与上游的主要差异

| 项目   | 本仓库                                        |
| ---- | ------------------------------------------ |
| 平台   | Windows 10／11 x64，WebView2 外壳              |
| 在线音源 | 增加 QQ 音乐、网易云音乐及其账号管理                       |
| 大曲库  | 增加文件位置索引、播放尺缓存和封面快速层                       |
| 发布形态 | Windows 便携版、更新脚本与独立数据目录                    |
| 未包含  | macOS CoreAudio、原生 macOS 打包与上游的 macOS 发布流程 |

上游的 macOS 使用方式、设计说明和完整功能请阅读 [上游 README](README.upstream.md)。

## 下载

Windows 便携版发布在 [Releases](https://github.com/GR2233/Rhine-Music-Windows/releases)。解压后双击 `RhineWeb.exe` 启动；首次使用在“设置 → 音乐库”里填写音乐文件夹并扫描。

源码仓库不包含个人曲库、账号令牌、播放缓存或本机日志。

## 从源码运行

需要 Windows 10／11、[Node.js](https://nodejs.org/) ≥ 22.12.0 和 npm。

```sh
npm ci
npm run build
npm run music -- --port 5175
```

然后打开终端显示的地址，通常是 [http://127.0.0.1:5175/](http://127.0.0.1:5175/)。

开发模式：

```sh
npm run dev
```

`npm run dev` 只提供前端；本地曲库、QQ 音乐、网易云音乐和歌词查询需要同时运行 `npm run music`。

## 数据与隐私

- 音乐服务只监听 `127.0.0.1`；音乐文件与标签只读，不上传音频。
- 便携版的曲库索引、封面缓存、账号和偏好保存在程序旁的 `data/`；源码运行时默认保存在工程旁的 `music-data-v3/`，可用 `MUSIC_DATA_DIR` 覆盖。
- QQ 音乐和网易云音乐的登录令牌只保存在本机。点“退出登录”会清除该平台在本机的账号、令牌和会话文件。
- 在线歌词只发送匹配所需的曲名、歌手等元数据，不上传音频。
- 播放器不包含遥测；在线资料、歌词和音源可用性取决于对应服务。

## 已知限制

- Windows 便携版依赖 WebView2 运行时；Windows 11 通常已自带，Windows 10 可能需要安装。
- QQ 音乐与网易云音乐使用非官方接口，接口、版权和会员限制可能变化；部分歌曲可能无法播放。
- 在线歌曲的可用音质取决于账号权限和平台返回结果。
- 非代码素材的权利边界见 [NOTICE.md](NOTICE.md)；本项目不声明拥有《明日方舟》相关视觉、第三方字体、模型或歌词的权利。
- 本项目按原样提供，不承诺适销性、特定用途适用性或不中断运行。

## 开发检查

```sh
npm run build
npm run check:v061
```

涉及播放器、歌单、账号或界面的改动，仍需在真实 Windows 环境中检查启动、切源、登录、退出登录、扫描和播放。构建通过不等于界面验收。

## 许可与署名

- 程序代码、建模脚本和技术文档沿用 [MIT License](LICENSE)。
- 原版界面与三维档案基础：[LBEILC / RhineLabUI](https://github.com/LBEILC/RhineLabUI)。
- 音乐适配与上游版本：[RonaldDeng / Rhine-Music-Demo](https://github.com/RonaldDeng/Rhine-Music-Demo)。
- Windows 适配与后续修改：GR2233。
- 图像、字体、模型、声音及《明日方舟》相关素材不因代码采用 MIT 而自动获得再分发许可；完整说明见 [NOTICE.md](NOTICE.md)。

## 反馈

请使用本仓库的 [Issues](https://github.com/GR2233/Rhine-Music-Windows/issues)。反馈 Bug 时请附 Windows 版本、WebView2 版本、复现步骤和实际结果；日志请先删除个人路径、曲库索引、令牌和歌曲信息。

本项目为独立爱好者工程，与《明日方舟》官方、LBEILC 或 RonaldDeng 没有隶属、赞助或授权合作关系。
