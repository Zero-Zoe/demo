# 看山闻闻 v2 · 一键生成演示视频

代码驱动：Playwright 录屏 + 微软 Edge 神经网络 TTS（免费）+ ffmpeg 合成。无需录屏、无需剪辑。
需要 Node ≥ 18，Windows / Linux 均可，首次需联网（下载 Chromium、调用 Edge TTS）。

## 三条命令

```bash
cd video
npm run setup                      # 1. 安装依赖 + Chromium（一次即可）
# 2. 启动应用（另开终端：cd ../app && node server.js），或改用线上地址（见 --url）
npm run make                       # 3. 生成 out/kanshan-demo.mp4
```

线上地址：`npm run make -- --url https://你的线上地址/?demo=1`

## 参数

| 参数 | 说明 |
|---|---|
| `--url` | 录制页面，默认 `http://localhost:3000/?demo=1` |
| `--voice` | 音色，默认 `zh-CN-XiaoxiaoNeural`；可选 `zh-CN-YunxiNeural`（男声）等 |
| `--bgm 路径` | 背景音乐（自动循环，-18dB） |
| `--no-subs` | 不烧录字幕（`out/kanshan.srt` 仍会生成） |
| `--dry-run` | 只生成旁白音频、字幕和时间轴，不录屏（用于试听、校对文案） |
| `--out 目录` | 输出目录，默认 `video/out` |

## 修改分镜

编辑 `storyboard.json`：
- `selectors`：页面选择器常量（`#q`、`.example`、`.card`、`.why`、`.drawer`、`.vote`、`[data-tab="about"]`），动作里用 `"sel": "名字"` 引用，也可直接写 CSS 选择器；`"nth"` 选第几个。
- 每个镜头 `{id, narration, actions, minSec}`；镜头时长 = max(旁白时长+0.6s, minSec)。
- 动作：`goto`(path/url) `click` `type`(text, delay) `wait`(ms) `scroll`(y 或 sel) `hover` `eval`(script)。
- 找不到元素时只打印警告并跳过，不会中断。
- 旁白音频缓存在 `out/audio/`，文案或音色变化才会重新合成。

## 常见问题

- 提示 TTS 失败：需能访问微软 Edge TTS 服务（联网）。
- 字幕乱码或字体报错：Linux 请安装 `fonts-noto-cjk`；或加 `--no-subs`。
- 画面空白：确认应用已启动、`--url` 可访问。

## 附录：更高质量 TTS（可选，非默认）

本机 RTX 3080 可运行 CosyVoice2 或 IndexTTS。做法：用它们按 `storyboard.json` 每个镜头的 `narration` 生成 `out/audio/<镜头id>.mp3`
（同时写入同名 `<id>.mp3.json`，内容为 `["<voice>","<narration>"]` 的 JSON，即可被识别为缓存而跳过 Edge TTS），然后照常 `npm run make`。
