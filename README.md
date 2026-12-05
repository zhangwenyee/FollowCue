# 随声字幕 · FollowCue

FollowCue 是一款面向 macOS Chrome 的 YouTube 英中双语字幕扩展。它根据英文原轨重新断句，并把简体中文译文放在同一时间轴上。默认使用金黄色得意黑，英文在上、中文在下，整组位于画面底部。

## 安装到 Chrome

准备桌面版 Chrome、Node.js 和 npm。下面的命令已在 Node.js 18.20.6 和 npm 10.8.2 上验证。

```bash
git clone https://github.com/zhangwenyee/FollowCue.git
cd FollowCue
npm ci
npm run build
```

1. 在 Chrome 地址栏打开 `chrome://extensions/`，开启右上角的「开发者模式」。
2. 点击「加载已解压的扩展程序」，选择刚生成的 `FollowCue/dist` 文件夹。该文件夹里应当有 `manifest.json`。
3. 点击 Chrome 工具栏的拼图图标，固定「随声字幕 · FollowCue」。如果 YouTube 已经打开，刷新播放页。

[Chrome 本地加载扩展说明](https://developer.chrome.com/docs/extensions/get-started/tutorial/hello-world#load-unpacked)

## 配置翻译服务

1. 点击工具栏的 FollowCue 图标，打开「去配置」或「设置」，进入「模型服务与 Prompt」。
2. 选择 **Google Gemini** 或 **OpenAI**，填写对应的 API Key，再选择账户可用的模型。点击「刷新可用模型」可读取账户当前可选的模型。
3. 点击「保存并测试连接」。看到「连接成功」后回到 YouTube 播放页。

OpenAI 默认使用 `https://api.openai.com/v1`。使用兼容服务时，可在「API Base URL（可选）」填写服务方提供的地址并测试连接。设置和密钥保存在当前 Chrome 扩展的本地存储中。分句和翻译所需的字幕文本会发给选中的服务。

## 在 YouTube 上使用

1. 打开带有英文字幕的 YouTube 点播视频，在扩展面板打开「启用随声字幕」。有多条英文轨时，可在「英文原轨」切换。默认优先选择人工英文轨，其次选择自动生成的英文轨。
2. 用播放器右下角的 FollowCue 图标打开快捷面板。可以在底部双语与中文置顶、英文置底之间切换，也可以开启悬停显译，平时只看英文，鼠标移到英文上再显示中文。
3. 在「字幕样式与布局」里分别设置中英文的字体、字号、颜色、阴影或描边，也可以调整底衬。默认预设是得意黑、`#FFCC00` 和黑色阴影。在支持本机字体读取的 Chrome 中，可点击「读取本机已安装字体」，也可以手动输入字体族名。

可以用《Got any hobbies?》的 **0:33–0:37** 试播。面板里的「时间轴诊断浮层」会显示当前字幕段的起止时间。字幕时间以 YouTube 原轨为基础，部分自动字幕的句尾会按词长和相邻时间估算，实际停顿可能仍有偏差。 [试播片段](https://www.youtube.com/watch?v=NFm2Xjx61Q8&t=33s)

## 更新和排查

- **更新扩展**。在项目目录运行 `git pull --ff-only`、`npm ci` 和 `npm run build`。回到 `chrome://extensions/` 重新加载 FollowCue，再刷新 YouTube 播放页。
- **Chrome 提示找不到清单**。先运行 `npm run build`，然后选择包含 `manifest.json` 的 `dist/` 目录。
- **有英文却没有中文**。先测试模型连接，检查模型权限或 API 配额，再确认译文设为「始终显示」。
- **播放器没有显示字幕**。确认视频提供英文轨、扩展已开启，并刷新页面。若同时开着其他字幕扩展，可在这次验证时先关闭它们的字幕显示。

开发验证可运行 `npm test` 和 `npm run typecheck`。

## 字体许可

随包附带的得意黑（Smiley Sans）按 SIL Open Font License 1.1 分发。 [字体项目](https://github.com/atelier-anchor/smiley-sans) · [字体许可](./public/fonts/OFL.txt)
