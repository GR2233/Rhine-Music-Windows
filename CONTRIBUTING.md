# 参与 Rhine Music Windows

这是一个独立维护的 Windows 衍生版。欢迎反馈问题、提交小型修复或在 Fork 中继续开发；不要求把改动合并回上游。

## 反馈问题

请使用 [Issues](https://github.com/SkadiGu/Rhine-Music-Windows/issues)，并尽量附上：

- Windows 版本、WebView2 版本和播放器版本；
- 复现步骤、预期结果和实际结果；
- 相关日志或截图，但先删除个人路径、曲库索引、账号令牌、歌曲文件和封面。

功能建议请先说明使用场景。提交 Issue 不代表一定会实现。

## 提交代码

- 本版以 Issue 反馈为主，不承诺处理未经讨论的 Pull Request；较大的功能、界面重构或新平台支持，请先开 Issue 说明方向。
- 不要向 [RonaldDeng/Rhine-Music-Demo](https://github.com/RonaldDeng/Rhine-Music-Demo) 提交本衍生版的 PR；上游主线不接收这类改动。
- 保留现有的作者署名、MIT 许可、NOTICE 和 Git 历史，不把上游代码或第三方素材改成其他许可。
- 不要提交个人曲库、真实歌曲、商业封面、账号令牌、Cookie、日志、缓存或本机路径。
- 不要上传没有明确授权的字体、模型、图片、声音或歌词正文。

## 开发与验证

```sh
npm ci
npm run build
npm run check:v061
```

涉及播放器、歌单、账号或界面的改动，需要在真实 Windows 环境检查启动、切源、登录、退出登录、扫描和播放。构建通过不等于界面验收。

提交前请确认：

- 没有把 `node_modules`、`dist`、`data`、个人配置或日志加入提交；
- 没有留下临时调试入口、探测代码或测试截图；
- 改动说明写清楚平台、版本、测试范围和已知限制。

## 素材与许可

代码采用 [MIT License](LICENSE)。图像、字体、模型、声音、《明日方舟》相关视觉和第三方歌词不自动跟随 MIT；提交前请阅读 [NOTICE.md](NOTICE.md)，并只提交你有权分发的素材。
