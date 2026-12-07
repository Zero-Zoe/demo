# 看山闻闻 v2 · 真实度搜索演示片

12 个镜头，约 2 分 27 秒，1920 × 1080。两张档案标题卡之间是产品实录。从第一个示例「深圳湾口岸过关要多久」进入，追一条回答的证据和分数，再看读者怎样给出有理由的评价。

## 三条命令出片

从仓库根目录（本机为 `/work`）运行。第一、三条用同一个终端，第二条在另一个终端保持运行。需要 Node 18 或更高版本、系统中文字体，以及首次安装和 Edge TTS 配音所需的网络连接。

```bash
npm --prefix video run setup
node app/server.js
npm --prefix video run make -- --snapshot
```

成片在 `video/out/kanshan-demo.mp4`，可单独交付的字幕在 `video/out/kanshan.srt`。第三条用产品预热时保存的真实检索结果录制，画面会标出「离线快照」。去掉 `--snapshot` 可录实时检索。示例按钮本身就会发起搜索，整片只按一次。投票演示在首次提交提示中选择取消。

## 验收

在 `/work/video` 运行以下命令。第二条使用 3123 端口上已运行的应用，两条均可单独运行。

```bash
node make-video.js --dry-run
node make-video.js --no-tts --snapshot --url http://localhost:3123/
```

- `--dry-run` 生成 SRT，并报告总时长。有完整配音时还会输出 `out/narration.mp3` 供试听。Edge TTS 不可用时，缺音的镜头按字数估时。加 `--no-tts` 可直接用本地缓存或估时校对字幕。
- 单用 `--no-tts` 会在 Chromium 回放全部动作，略过镜头留白。它逐镜报告结果，条件超时会以非零状态退出并指出镜头、动作和选择器。此模式不生成视频。
- `--snapshot` 让录制浏览器在检索时走产品自带的离线回退，再从应用读取本题快照。这样可重复验收，不消耗实时检索额度。端侧模型仍由浏览器从应用加载。
- 默认加载本目录安装的 Playwright。要复用验收机的副本，可在命令前加 `PLAYWRIGHT_MODULE=/tmp/pw/node_modules/playwright`。

## 配音与录制参数

| 参数 | 用途 |
|---|---|
| `--url 地址` | 产品搜索首页，默认 `http://localhost:3000/?demo=1`。使用不含 `q` 的首页地址，避免页面自行发起额外搜索。 |
| `--voice 音色` | Edge TTS 音色，默认 `zh-CN-XiaoxiaoNeural`。 |
| `--bgm 文件` | 循环播放背景音乐，音量衰减 18 dB。 |
| `--no-subs` | 保留 SRT，导出无硬字幕版本。 |
| `--out 目录` | 指定输出路径，默认 `video/out`。 |

每镜配音存于 `out/audio/<id>.mp3`。脚本核对音色、全文和音频时长后复用缓存。自录配音也可放在同一位置，同目录的 `<id>.mp3.json` 写入 `JSON.stringify([音色, 镜头旁白])` 的结果。正式录制按各镜实际音频时长对齐。Linux 烧录字幕需要可用的中文字体，如 Noto Sans CJK SC。

## 修改分镜

- `storyboard.json` 记录每镜的旁白、最短秒数和操作。镜长取最短秒数、配音时长加 0.6 秒、实际操作耗时三者中的最大值。
- `cards/archive.html` 是自包含的本地标题卡。`goto` 的 `file` 相对分镜文件解析成 `file://`，用 `#opening` 和 `#closing` 选画面。省略目标的 `goto` 返回 `--url` 指定的产品页。
- 动作直接用 CSS 选择器，也可引用 `selectors` 中的名字。`waitFor` 默认等待可见，`timeout` 单位为毫秒。例如推荐镜头等待 `#pick:not([hidden])`，证据镜头等待抽屉实际打开。
- `scroll` 以目标元素为中心取景，`selectText` 选中原文并触发页面自己的划线逻辑。录制和无 TTS 验收执行同一份动作表。
