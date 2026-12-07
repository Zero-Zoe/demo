# 看山闻闻 · 真实度搜索

![看山闻闻 · 真实度搜索](app/docs/poster.png)

> 知乎黑客松 S3 · 湾区共创季 ｜ 赛道：AI × 知识与探索
> 在线预览（离线快照版）：https://zero-zoe.github.io/demo/ ｜ 产品说明计划书：[docs/产品说明计划书.md](app/docs/产品说明计划书.md)

“先问是不是”早就是知乎的传统。但 2026 年，单纯的 AI 检测已有失偏颇——人人都在用 AI，真人也写“不是……而是……”。真正值得问的是：**这件事有没有真实的人经历过，有没有别人能印证？**

看山闻闻在知乎搜一个经验型问题，把站内和全网翻一遍，**把“被多位互不相识的人讲过同一件事”的亲历回答排到最前面**，每一分都能点开溯源。我们希望把 **“真实”的新知**，还给这个 AI 泛滥的时代。

## 核心竞争力

- **五条标准，公开透明**：具体 · 可核对 · 被印证 · 不冲突 · 非搬运。
- **文本之外的证据**：措辞能改写，三个互不相识的人在不同地方讲出同一个细节，改写不出来。传统 AI 检测看统计特征、改写即绕过、易误伤；我们只奖励证据，**未印证 ≠ 假**。
- **独立来源聚簇**：同作者、转载/洗稿、同源通稿（共享同一组具体数字）、机构账号矩阵，都只算一个来源，并在“证据档案”里写明理由。
- **确定性定分，模型有上限**：`T = clamp(E + 15·Corr − 12·Contra − 10·Copy + L)`；端侧模型只判断“两段话是否在说同一件事”，且只能补强已有字面证据；模型贡献合计 ≤ 20 分。
- **端侧隐私**：bge-small-zh（int8，24MB）+ transformers.js 在浏览器运行，全部自托管、不访问 HuggingFace，比对文本不出本机。
- **真人分独立**：有理由赞同 / 反对（证据扎实、逻辑缜密、认同观点 / 证据不实、逻辑谬误、反对观点），与算法分分开展示、分开排序。
- **刘看山不只是装饰**：零依赖手写 WebGL 低多边形刘看山，随“嗅探 → 核对 → 推荐”切换状态。

## 快速开始

```bash
cd app                            # 仓库根目录下的 app/
# 知乎开放平台 Access Secret 写成一行放在 app/.zhihu-secret（已 gitignore；AiWorks 云函数不注入自定义环境变量）
npm start                         # http://localhost:3000   （Node ≥ 18，零第三方依赖，无数据库）
npm test                          # 全部模块测试
```

无凭证、额度耗尽或静态托管时，6 个湾区示例自动使用离线快照（预热时完整检索与印证），仍可完整演示。

### 依赖与备选方案

| 环节 | 默认 | 备选 / 降级 |
|---|---|---|
| 服务端 | Node.js ≥ 18，零第三方依赖，无数据库 | — |
| 检索 | 知乎开放平台搜索 + 全网搜索（需 Access Secret） | 无凭证 / 频控 / 额度耗尽 → 离线快照；静态托管（GitHub Pages）→ 只读快照版 |
| 端侧语义 | transformers.js 3.8.1 + bge-small-zh-v1.5 int8，自托管于 `public/vendor`、`public/models`（首次约 46 MB，之后浏览器缓存） | 浏览器不支持 WebAssembly 或加载失败 → 自动退回纯字面印证，分数仍可复算 |
| 学术 / 存档佐证 | OpenAlex、Wayback Machine（可选，3 秒超时） | 不可达时不显示该栏，不影响总分 |
| 投票存储 | `data/votes.json` | 目录只读 → 内存存储（重启清空） |
| 刘看山 | 手写 WebGL 3D | 不支持 WebGL → 待机 GIF；系统开启“减少动态效果” → 静态图 |
| 部署 | AiWorks 源码部署（`scripts/build-dist.sh` 按 deploy-helper 1.2.2 协议生成 `_tmp/backend.deploy.json`、`cloudbaserc.json`、`scf_bootstrap`，ZIP ≤ 50 MiB） | 任意能跑 Node 的主机；或 `dist/pages` 静态托管 |

## 架构

```
浏览器                                              Node（零依赖、无数据库）                 知乎开放平台
public/app.js        编排与界面（知乎原生 × RhineLab）  server.js         路由、召回池、并发共享     知乎搜索
shared/*.js          与服务端同一份公式，可在浏览器复算  lib/zhihuClient   串行队列/退避/缓存/预算 ──▶ 全网搜索
public/embed.js      端侧语义（bge-small-zh）          lib/extras        OpenAlex / Wayback（可选）
public/kanshan3d.js  手写 WebGL 刘看山                 lib/votesStore    投票（JSON 文件，只读时退化内存）
```

| 模块 | 职责 |
|---|---|
| `shared/claims.js` | 从原文抽取可核对断言（必须是原文子串），主题词降权，构造检索词 |
| `shared/independence.js` | 转载/洗稿（shingle Jaccard、最长公共子串）、同源通稿（数字指纹）、账号矩阵聚簇 |
| `shared/corroborate.js` | 锚点窗口支持度、事实冲突、经验区间、Noisy-OR 印证强度、语义门控 |
| `shared/score.js` | 总分、徽章、真人分；全部常量集中导出，原理页直接读取 |
| `public/signals.js` | 亲历信号规则引擎（正向 7 类、负向：模板腔/营销导流/节奏单一） |

HTTP 契约：`GET /api/search?q=` · `GET /api/verify?q=&id=` · `GET /api/extras?q=&id=` · `GET|POST /api/votes` · `GET /api/health`。

## 方法与先例

FActScore / SAFE（断言 → 检索 → 核对，迁移到个人经历）· Wikipedia 独立来源准则 · Broder shingling · Noisy-OR · SpamAssassin / 《A Plan for Spam》· GPTZero burstiness · Community Notes（展示原则；桥接算法见后续计划）。

## 工程规范

- 高内聚低耦合：`shared/` 为纯函数 UMD，服务端与浏览器共用，离线可测。
- 测试：`test/*.test.js`（断言抽取、独立性、印证、计分、服务端边界与故障注入、信号引擎）。
- 安全：凭证只从环境变量或 `.zhihu-secret` 读取，日志脱敏，响应不含凭证；路径穿越、请求体大小、单 IP 限流、投票输入校验。
- 稳健：开放平台频控（30001）退避、日预算软上限、上游超时与坏 JSON 降级、离线快照兜底。

## 目录

```
app/
  server.js  lib/  shared/  public/（index.html · app.js · style.css · signals.js · embed.js · kanshan3d.js · votes.js · vendor/ · models/ · snapshots/）
  scripts/（prewarm.js 预热快照 · build-dist.sh 部署产物）  test/  docs/（产品说明计划书）
video/        一键生成演示视频（Playwright 录制 + Edge TTS + ffmpeg）
```

## 致谢与许可

transformers.js（Apache-2.0）、onnxruntime-web（MIT）、bge-small-zh-v1.5（MIT，BAAI）。刘看山形象与素材版权归知乎，仅用于本次黑客松。页面只展示知乎开放平台返回的摘录并链接原文，内容版权归原作者。

## 演示视频
一键出片脚本在 [video/](video/)，Windows 10/11、macOS、Linux 的步骤见 [video/README.md](video/README.md)。
