# Rhine Music Windows

**在 Windows 上，把音乐放进一面可以走近的三维专辑墙。**

本地曲库、QQ 音乐、网易云音乐，三维玻璃专辑架、详情页、逐行歌词和播放队列，集中在一个本机运行的播放器里。

> **独立衍生版声明**
>
> 本项目是 [RonaldDeng / Rhine-Music-Demo](https://github.com/RonaldDeng/Rhine-Music-Demo) V0.6.1 的 Windows 衍生版，由 [SkadiGu](https://github.com/SkadiGu) 独立维护。

## 界面

| 月影                                               | 晨雾                                                 |
| ------------------------------------------------ | -------------------------------------------------- |
| ![月影主题的三维专辑架](docs/media/v0.7.0/shelf-night.jpg) | ![晨雾主题的三维专辑架](docs/media/v0.7.0/shelf-morning.jpg) |

| 专辑详情                                   | 全屏歌词                                    |
| -------------------------------------- | --------------------------------------- |
| ![专辑详情页](docs/media/v0.7.0/detail.jpg) | ![全屏歌词界面](docs/media/v0.7.0/lyrics.jpg) |

| 缩略图总览                                       | 外观与画质                                           |
| ------------------------------------------- | ----------------------------------------------- |
| ![专辑架缩略图总览](docs/media/v0.7.0/overview.jpg) | ![外观、主题和画面质量设置](docs/media/v0.7.0/settings.jpg) |

截图来自 V0.7.0 Windows 构建；专辑架、总览和设置使用内置演示封面，详情与歌词使用在线曲目。

## 功能

- **本地音乐**：扫描本地文件夹，按流派、歌手或专辑名浏览；支持封面、曲目、专辑介绍和制作信息。
- **在线音源**：QQ 音乐和网易云音乐支持扫码登录、在线搜索、歌曲详情、音质选择及收藏到平台歌单。
- **多账号**：同一平台可添加多个账号并切换；登录状态由本机服务保存，升级播放器后仍然有效。
- **三维专辑架**：玻璃 CD 盒、晨雾／月影主题、详情页、缩略图总览和键盘／滚轮浏览。
- **歌词**：本地 LRC／内嵌歌词优先，缺失时按曲目查询在线来源；支持字体、字号和高亮位置设置。
- **播放**：播放队列、随机／列表循环、歌曲衔接、ReplayGain 音量均衡、浏览器及 WASAPI 输出。
- **Windows 便携版**：`RhineWeb.exe` + 内置 Node 运行环境，不需要另装开发工具；数据与程序分开保存。

## 与上游的主要差异

| 项目   | 本仓库                                        |
| ---- | ------------------------------------------ |
| 平台   | Windows 10／11 x64，WebView2 外壳              |
| 在线音源 | 增加 QQ 音乐、网易云音乐及其账号管理                       |
| 大曲库  | 增加文件位置索引、播放尺缓存和封面快速层                       |
| 发布形态 | Windows 便携版、更新脚本与独立数据目录                    |
| 未包含  | macOS CoreAudio、原生 macOS 打包与上游的 macOS 发布流程 |

## 下载

从 [Releases](https://github.com/SkadiGu/Rhine-Music-Windows/releases) 下载 `RhineMusic-0.8.0-win-x64.zip`。完整解压后双击 `RhineWeb.exe` 启动。首次使用在“设置 → 音乐库”里添加音乐文件夹并扫描。

从旧版升级时，先退出托盘中的播放器，备份原目录的 `data`，再将新版解压到单独的位置。把新版 `更新.cmd` 复制到旧目录，替换同名脚本。将含有新版 `RhineWeb.exe` 的文件夹拖到旧目录的 `更新.cmd` 上，完成后从原位置启动。正常升级会保留账号、设置和已有曲库索引。

源码仓库不包含个人曲库、账号令牌、播放缓存或本机日志。

## 从源码运行

需要 Windows 10／11、[Node.js](https://nodejs.org/) ≥ 22.12.0 和 npm。

```sh
npm ci
npm ci --prefix qq-api
npm run build
npm run music -- --port 5175
```

`npm ci --prefix qq-api` 安装 QQ 音乐的独立服务依赖，便携版已包含这些组件。

然后打开终端显示的地址，通常是 [http://127.0.0.1:5175/](http://127.0.0.1:5175/)。

### Windows 原生音频（V0.8.0）

便携版已包含 WASAPI 组件。源码开发时，在 Windows x64 下运行 `python native/windows/build-audio.py`。首次构建会下载并校验 [NAudio 1.10.0](https://www.nuget.org/packages/NAudio/1.10.0)（[Ms-PL](native/windows/NAudio-LICENSE.txt)），也可在命令末尾指定离线 nupkg 路径。

在设置的播放页选择输出设备。共享模式允许其他应用同时发声，独占模式需要设备支持歌曲采样率且可能占用设备。原生播放失败时尝试浏览器输出。系统解码能力因 Windows 版本而异，部分格式仍需 FFmpeg。独占模式包含软件音量处理，不保证逐位一致。

开发模式：

```sh
npm run dev
```

`npm run dev` 只提供前端；本地曲库、QQ 音乐、网易云音乐和歌词查询需要同时运行 `npm run music`。

## 数据与隐私

- 音乐服务只监听 `127.0.0.1`；音乐文件与标签只读，不上传音频。
- 便携版的曲库索引、封面缓存、账号和偏好保存在程序旁的 `data/`；源码运行时默认保存在工程旁的 `music-data-v3/`，可用 `MUSIC_DATA_DIR` 覆盖。
- QQ 音乐和网易云音乐的请求直连平台，不使用播放器的 HTTP 代理。系统层面的 VPN 或网络隧道仍可能影响连接。
- QQ 音乐和网易云音乐的登录令牌只保存在本机。点“退出登录”会清除该平台在本机的账号、令牌和会话文件。
- 在线歌词只发送匹配所需的曲名、歌手等元数据，不上传音频。
- 播放器不包含遥测；在线资料、歌词和音源可用性取决于对应服务。

## 大型本地曲库

首次使用带 SQLite 的便携版时，播放器会在原数据目录中读取旧版 `library-index.json`，校验并生成 `library.sqlite`。迁移保留旧文件，无需重新解析已有音乐。请预留数据库所需的磁盘空间。后续修改以 SQLite 为准，旧 JSON 只是升级时的快照。备份或换电脑前先退出播放器，复制整个 `data` 目录，保留相同的音乐目录路径。

- 在“设置 → 音乐库”中打开“运行时自动同步”，首次核对完成后，文件变化会合并处理。网络盘或不支持监听的目录会定期核对。运行时自动同步和启动时扫描均默认关闭。
- 主界面的“同步”优先处理已记录的变化。没有可靠的监听记录时会核对目录和文件属性，复用已缓存的标签。
- “检查音乐库”适合播放器关闭期间修改过文件、移动过文件夹或重新连接硬盘后使用。文件大小和修改时间均未变化的标签编辑可能无法检测。
- “完整重建”会重新读取所有音频的标签和封面，需要确认。普通更新无需使用此选项。暂停扫描后可继续，已保存的进度会保留。
- 选择“完整重建”前请先确认音乐盘处于在线状态。离线根目录会保留原记录。

## 已知限制

- Windows 便携版依赖 WebView2 运行时；Windows 11 通常已自带，Windows 10 可能需要安装。
- QQ 音乐与网易云音乐使用非官方接口，接口、版权和会员限制可能变化；部分歌曲可能无法播放。
- 在线歌曲的可用音质取决于账号权限和平台返回结果。
- 非代码素材的权利边界见 [NOTICE.md](NOTICE.md)；本项目不声明拥有《明日方舟》相关视觉、第三方字体、模型或歌词的权利。
- 本项目按原样提供，不承诺适销性、特定用途适用性或不中断运行。

## 开发检查

```sh
npm run build
npm run check:online
node scripts/check-distribution.mjs
npm run check:v061
node --test scripts/check-library-database.mjs
node --experimental-strip-types scripts/check-atlas-pressure.mjs
node --expose-gc scripts/check-library-scale.mjs 500000
```

涉及播放器、歌单、账号或界面的改动，仍需在真实 Windows 环境中检查启动、切源、登录、退出登录、扫描和播放。构建通过不等于界面验收。

## 许可与署名

- 程序代码、建模脚本和技术文档沿用 [MIT License](LICENSE)。
- 原版界面与三维档案基础：[LBEILC / RhineLabUI](https://github.com/LBEILC/RhineLabUI)。
- 音乐适配与上游版本：[RonaldDeng / Rhine-Music-Demo](https://github.com/RonaldDeng/Rhine-Music-Demo)。
- Windows 适配与后续修改：SkadiGu。
- 图像、字体、模型、声音及《明日方舟》相关素材不因代码采用 MIT 而自动获得再分发许可；完整说明见 [NOTICE.md](NOTICE.md)。

## 反馈

请使用本仓库的 [Issues](https://github.com/SkadiGu/Rhine-Music-Windows/issues)。反馈 Bug 时请附 Windows 版本、WebView2 版本、复现步骤和实际结果；日志请先删除个人路径、曲库索引、令牌和歌曲信息。

本项目为独立爱好者工程，与《明日方舟》官方、LBEILC 或 RonaldDeng 没有隶属、赞助或授权合作关系。
