# 看山闻闻 v2 · 真实度搜索演示片

12 个镜头，约 2 分 27 秒，1920 × 1080。两张档案标题卡之间是产品实录。从第一个示例「深圳湾口岸过关要多久」进入，追一条回答的证据和分数，再看读者怎样给出有理由的评价。

## 依赖与备选方案

| 环节 | 默认依赖 | 备选方案 |
|---|---|---|
| 运行时 | Node.js ≥ 18（含 npm） | — |
| 录屏浏览器 | Playwright 自带 Chromium（`npm run setup` 下载，约 150 MB） | `--browser msedge`（Windows 自带 Edge）或 `--browser chrome`，配合 `npm run setup:edge` 免下载 |
| 配音 | `msedge-tts` → 微软 Edge 在线 TTS（需联网，默认音色 `zh-CN-XiaoxiaoNeural`） | ① 换网络（手机热点）重跑，已成功的镜头会缓存；② `--voice zh-CN-YunxiNeural` 等换音色；③ 自己录音放进 `out/audio/<镜头id>.mp3`（见“配音与录制参数”） |
| 合成 | `ffmpeg-static`（`npm i` 时下载，约 80 MB；国内可设 `FFMPEG_BINARIES_URL` 镜像） | 设置环境变量 `FFMPEG_PATH` 指向系统已装的 ffmpeg |
| 字幕字体 | Windows 微软雅黑 / macOS 苹方 / Linux Noto Sans CJK SC | `--no-subs` 出无字幕版，`out/kanshan.srt` 单独交付 |
| 被录制的产品 | 本地 `node app/server.js`（零依赖，无需凭证，`--snapshot` 走离线快照） | `--url` 指向另一台已运行本服务的机器；纯静态预览（GitHub Pages）没有投票接口，录到“有理由评价”镜头会失败，不建议 |
| 磁盘与时间 | 约 400 MB（含 Chromium）；首次 10–15 分钟，之后约 3 分钟 | 用 Edge 时约 250 MB |

都不行时：视频是加分项，不影响提交。体验链接、计划书和宣传图（`app/docs/poster.png`）已足够完成必填项。

## 按系统出片

所有系统都需要 Node 18 或更高版本（https://nodejs.org 下载 LTS），以及能连上微软 Edge TTS 的网络（用于中文配音）。不需要知乎凭证，也不消耗检索额度。全程无需录屏和剪辑，约 10–15 分钟（首次安装占大头）。

### Windows 10 / 11

1. **安装 Node.js**：到 https://nodejs.org 下载 LTS 安装包，一路“下一步”；或在 PowerShell 运行 `winget install OpenJS.NodeJS.LTS`。装完重新打开终端，`node -v` 显示 v18 以上即可。
2. **获取代码**：`git clone https://github.com/Zero-Zoe/demo.git`；没有 git 就在仓库页点 **Code → Download ZIP**，解压后进入 `demo-main` 文件夹。
3. **安装录制工具**（PowerShell，在 `demo` / `demo-main` 文件夹里）：

   ```powershell
   cd video
   npm config set registry https://registry.npmmirror.com          # 国内网络建议，可选
   $env:FFMPEG_BINARIES_URL = "https://cdn.npmmirror.com/binaries/ffmpeg-static"   # 国内网络建议，可选
   npm run setup:edge
   ```

   `setup:edge` 只装依赖，不下载 Chromium，录制时直接用 Windows 自带的 Microsoft Edge。

4. **启动产品**（另开一个 PowerShell 窗口，保持运行）：

   ```powershell
   cd <demo 文件夹>
   node app\server.js
   ```

   看到监听 3000 端口即可。若弹出 Windows 防火墙提示，选“取消”也不影响本机录制。

5. **出片**（回到第 3 步的窗口，仍在 `video` 里）：

   ```powershell
   node make-video.js --snapshot --browser msedge
   ```

   用 `node make-video.js` 直接运行，不要用 `npm run make -- …`：Windows PowerShell 5.1 可能吞掉 `--`，参数就传不进去。没有 Edge 时改用 `npm run setup` 下载 Chromium，再去掉 `--browser msedge`。

成片在 `video\out\kanshan-demo.mp4`，字幕用系统自带的微软雅黑烧录。

### macOS

```bash
cd demo/video
npm run setup
node ../app/server.js &          # 或另开终端运行
node make-video.js --snapshot
```

字幕字体用系统自带的苹方（PingFang SC）。

### Linux

```bash
cd demo/video
npm run setup                    # 若缺系统依赖：npx playwright install-deps chromium
node ../app/server.js &
node make-video.js --snapshot
```

需安装中文字体（如 `fonts-noto-cjk`），否则字幕会显示方框，可加 `--no-subs` 只导出无字幕版本并单独交付 SRT。

### 常见问题

| 现象 | 处理 |
|---|---|
| `镜头 opening-file 没有可用旁白` | 连不上 Edge TTS。换个网络（手机热点通常可行）后重跑；已生成的配音会缓存复用。 |
| 下载 Chromium / ffmpeg 很慢或失败 | 按 Windows 第 3 步设置镜像；Chromium 可跳过：用 `npm run setup:edge` 并加 `--browser msedge`（macOS/Linux 装了 Chrome 可用 `--browser chrome`）。 |
| `ffmpeg 合成失败` | 多为字幕字体问题，加 `--no-subs` 重跑，字幕文件 `out/kanshan.srt` 可单独上传。 |
| 某镜头等待超时 | 确认第 4 步的服务仍在运行，且浏览器打开 http://localhost:3000/ 能看到页面。 |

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
| `--browser 浏览器` | `msedge` 或 `chrome`：用系统已装的浏览器录制，免下载 Chromium。 |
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
