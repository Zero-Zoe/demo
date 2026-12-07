#!/usr/bin/env node
/* 一键生成演示视频：TTS -> Playwright 录屏 -> SRT -> ffmpeg 合成。
 * 用法：node make-video.js [--url URL] [--voice V] [--bgm FILE] [--no-subs] [--dry-run] [--no-tts] [--snapshot] [--browser msedge|chrome] [--out DIR] */
'use strict';
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { pipeline } = require('stream/promises');
const { pathToFileURL, fileURLToPath } = require('url');

const W = 1920, H = 1080, FPS = 30;
const DEFAULTS = { url: 'http://localhost:3000/?demo=1', voice: 'zh-CN-XiaoxiaoNeural', out: path.join(__dirname, 'out') };
const GAP_SEC = 0.6;      // 旁白结束后的停顿
const ACTION_TIMEOUT = 8000;
const STORYBOARD = path.join(__dirname, 'storyboard.json');

function parseArgs(argv) {
  const a = { ...DEFAULTS, subs: true, dry: false, bgm: null };
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i];
    if (k === '--url') a.url = argv[++i];
    else if (k === '--voice') a.voice = argv[++i];
    else if (k === '--bgm') a.bgm = argv[++i];
    else if (k === '--out') a.out = path.resolve(argv[++i]);
    else if (k === '--no-subs') a.subs = false;
    else if (k === '--dry-run') a.dry = true;
    else if (k === '--no-tts') a.noTts = true;
    else if (k === '--snapshot') a.snapshot = true;
    else if (k === '--browser') a.channel = argv[++i]; // msedge / chrome：用系统已装浏览器，免下载 Chromium
    else if (k === '-h' || k === '--help') { console.log(fs.readFileSync(__filename, 'utf8').split('\n').slice(1, 3).join('\n')); process.exit(0); }
    else console.warn(`[警告] 未知参数 ${k}`);
  }
  return a;
}

const sleep = ms => new Promise(r => setTimeout(r, ms));
const warn = m => console.warn('[警告] ' + m);

function ffmpegPath() {
  if (process.env.FFMPEG_PATH) return process.env.FFMPEG_PATH; // 备选：系统自带 ffmpeg
  try { return require('ffmpeg-static'); } catch { throw new Error('缺少 ffmpeg：请运行 npm run setup，或设置 FFMPEG_PATH 指向系统 ffmpeg'); }
}

// 用 ffmpeg -i 的 stderr 解析时长（避免依赖 ffprobe）
function probeDuration(file) {
  const r = spawnSync(ffmpegPath(), ['-i', file], { encoding: 'utf8' });
  const m = /Duration:\s*(\d+):(\d+):([\d.]+)/.exec(r.stderr || '');
  return m ? (+m[1]) * 3600 + (+m[2]) * 60 + parseFloat(m[3]) : null;
}

// ① 只有音色、原文、可解码时长都匹配的片段才可复用。
async function synthAll(shots, args, audioDir) {
  fs.mkdirSync(audioDir, { recursive: true });
  let tts, unavailable = false;
  try {
    for (const s of shots) {
      const file = path.join(audioDir, s.id + '.mp3');
      const meta = file + '.json';
      const key = JSON.stringify([args.voice, s.narration]);
      const matches = fs.existsSync(file) && fs.existsSync(meta) && fs.readFileSync(meta, 'utf8') === key;
      let duration = matches ? probeDuration(file) : null;
      if (!duration && !unavailable && !args.noTts) {
        const temp = file + '.part';
        try {
          if (!tts) {
            const { MsEdgeTTS, OUTPUT_FORMAT } = require('msedge-tts');
            tts = new MsEdgeTTS();
            let timer;
            try {
              await Promise.race([
                tts.setMetadata(args.voice, OUTPUT_FORMAT.AUDIO_24KHZ_48KBITRATE_MONO_MP3),
                new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('连接超时')), 8000); }),
              ]);
            } finally { clearTimeout(timer); }
          }
          await pipeline(tts.toStream(s.narration), fs.createWriteStream(temp), { signal: AbortSignal.timeout(45000) });
          duration = probeDuration(temp);
          if (!duration) throw new Error('音频无有效时长');
          fs.renameSync(temp, file);
          fs.writeFileSync(meta, key);
          console.log(`[TTS] ${s.id} ${duration.toFixed(1)}s`);
        } catch {
          unavailable = true;
          if (!args.dry) throw new Error(`镜头 ${s.id} 没有可用旁白。请检查 Edge TTS 连接，或按 README 提供本地配音。`);
          warn('Edge TTS 未生成有效音频，缺少配音的镜头将按字数估时。');
        } finally { fs.rmSync(temp, { force: true }); }
      }
      s.audio = duration ? file : null;
      s.narrSec = duration || s.narration.length * 0.2;
      s.estimated = !duration;
    }
  } finally {
    if (tts) tts.close();
  }
}

function shotDuration(s) { return Math.max(s.narrSec + GAP_SEC, s.minSec || 0); }
function destination(action, base) {
  if (action.file) return new URL(action.file, pathToFileURL(STORYBOARD)).href;
  return new URL(action.url || action.path || '', base).href;
}

// ② 回放和正式录屏走同一条交互路径。缺失任一证据或控件就报告对应镜头。
async function runAction(page, a, sb, args) {
  const selector = sb.selectors?.[a.sel] || a.sel;
  const loc = selector && page.locator(selector).nth(a.nth ?? 0);
  switch (a.type) {
    case 'goto': {
      const response = await page.goto(destination(a, args.url), { waitUntil: 'load' });
      if (response && !response.ok()) throw new Error('页面返回 HTTP ' + response.status());
      break;
    }
    case 'waitFor': await loc.waitFor({ state: a.state || 'visible', timeout: a.timeout ?? ACTION_TIMEOUT }); break;
    case 'click': await loc.click(); break;
    case 'hover': await loc.hover(); break;
    case 'type': await loc.pressSequentially(a.text, { delay: a.delay ?? 80 }); break;
    case 'wait': if (!args.noTts) await sleep(a.ms ?? 500); break;
    case 'scroll':
      if (loc) {
        await loc.waitFor({ state: 'visible' });
        await loc.evaluate(el => el.scrollIntoView({ block: 'center', behavior: 'instant' }));
      } else await page.evaluate(y => window.scrollTo({ top: y, behavior: 'smooth' }), a.y || 0);
      break;
    case 'selectText':
      await loc.scrollIntoViewIfNeeded();
      await loc.evaluate(el => {
        const range = document.createRange();
        range.selectNodeContents(el);
        const selection = window.getSelection();
        selection.removeAllRanges();
        selection.addRange(range);
      });
      break;
    case 'eval': await page.evaluate(a.script); break;
    default: throw new Error('未知动作 ' + a.type);
  }
}

async function record(sb, args) {
  const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
  const browser = await chromium.launch({ ...(args.channel ? { channel: args.channel } : {}), args: ['--hide-scrollbars', '--enable-unsafe-swiftshader'] });
  try {
    const viewport = { width: W, height: H };
    const recordVideo = args.noTts ? undefined : { dir: path.join(args.out, 'rec'), size: viewport };
    const ctx = await browser.newContext({ viewport, deviceScaleFactor: 1, recordVideo });
    const page = await ctx.newPage();
    page.setDefaultTimeout(ACTION_TIMEOUT);
    if (args.snapshot) {
      // 走产品已有的“检索不可用 → 读取本题预热快照”路径，保留页面的快照标识。
      await page.route('**/api/search?*', route => route.abort('internetdisconnected'));
    }
    const t0 = performance.now();
    const now = () => (performance.now() - t0) / 1000;
    for (const s of sb.shots) {
      s.start = now();
      for (const [i, a] of s.actions.entries()) {
        try { await runAction(page, a, sb, args); }
        catch (e) {
          const target = sb.selectors?.[a.sel] || a.sel || a.file || a.url || '';
          throw new Error(`${s.id} 动作 ${i + 1}（${a.type} ${target}）失败：${e.message.split('\n')[0]}`);
        }
      }
      if (!args.noTts) {
        const left = s.start + shotDuration(s) - now();
        if (left > 0) await sleep(left * 1000);
      }
      s.end = now();
      console.log(`[${args.noTts ? '回放' : '录制'}] ${s.id} · ${s.actions.length} 个动作通过`);
    }
    const video = page.video();
    await ctx.close();
    return video && await video.path();
  } finally { await browser.close(); }
}

// ③ SRT
const ts = t => {
  const ms = Math.round(t * 1000), p = (n, l = 2) => String(n).padStart(l, '0');
  return `${p(Math.floor(ms / 3600000))}:${p(Math.floor(ms / 60000) % 60)}:${p(Math.floor(ms / 1000) % 60)},${p(ms % 1000, 3)}`;
};
// 按标点切成短句，按字数比例分配时间
function buildSrt(shots) {
  const out = []; let n = 1;
  for (const s of shots) {
    const parts = s.narration.match(/[^，。！？；：,.!?;]+[，。！？；：,.!?;]*[”’」』]*/gu) || [];
    const lines = [];
    let cur = '';
    for (const p of parts) {
      if (cur && (cur + p).length > 22) { lines.push(cur); cur = ''; }
      cur += p;
      if (/[。！？：.!?][”’」』]*$/u.test(p)) { lines.push(cur); cur = ''; }
    }
    if (cur) lines.push(cur);
    const total = lines.reduce((a, l) => a + l.length, 0);
    let t = s.start;
    for (const l of lines) {
      const d = s.narrSec * l.length / total;
      out.push(`${n++}\n${ts(t)} --> ${ts(t + d)}\n${l.replace(/[，。；、]$/, '')}\n`);
      t += d;
    }
  }
  return out.join('\n');
}

// ④ ffmpeg 合成
function compose(sb, args, recFile, srtName) {
  const inputs = ['-i', recFile];
  const filters = [];
  const labels = [];
  sb.shots.forEach((s, i) => {
    if (!s.audio) return;
    inputs.push('-i', s.audio);
    const idx = inputs.filter(x => x === '-i').length - 1;
    const ms = Math.round(s.start * 1000);
    filters.push(`[${idx}:a]adelay=${ms}|${ms},aresample=44100[a${i}]`);
    labels.push(`[a${i}]`);
  });
  if (!labels.length) throw new Error('没有可用旁白音频');
  filters.push(`${labels.join('')}amix=inputs=${labels.length}:normalize=0:dropout_transition=0[narr]`);
  let aout = '[narr]';
  if (args.bgm) {
    inputs.push('-stream_loop', '-1', '-i', path.resolve(args.bgm));
    const bi = inputs.filter(x => x === '-i').length - 1;
    filters.push(`[${bi}:a]volume=-18dB,aresample=44100[bgm]`);
    filters.push(`[narr][bgm]amix=inputs=2:duration=first:normalize=0[mix]`);
    aout = '[mix]';
  }
  const font = process.platform === 'win32' ? 'Microsoft YaHei' : process.platform === 'darwin' ? 'PingFang SC' : 'Noto Sans CJK SC';
  const vf = (args.subs ? `subtitles=${srtName}:force_style='FontName=${font},FontSize=18,Outline=2,MarginV=40',` : '') + `fps=${FPS},format=yuv420p`;
  filters.push(`[0:v]${vf}[v]`);
  const total = sb.shots[sb.shots.length - 1].end;
  const cmd = [...inputs, '-filter_complex', filters.join(';'), '-map', '[v]', '-map', aout,
    '-t', total.toFixed(2), '-c:v', 'libx264', '-preset', 'medium', '-crf', '18', '-r', String(FPS),
    '-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart', '-y', 'kanshan-demo.mp4'];
  // cwd 设为输出目录，字幕用相对路径，避免 Windows 盘符转义问题
  const r = spawnSync(ffmpegPath(), cmd, { cwd: args.out, stdio: ['ignore', 'inherit', 'inherit'] });
  if (r.status !== 0) throw new Error('ffmpeg 合成失败（若报字幕/字体错误，可加 --no-subs）');
}

// 拼接旁白预览（dry-run 也产出，便于试听）
function concatPreview(sb, args) {
  const have = sb.shots.filter(s => s.audio);
  if (have.length !== sb.shots.length) return;
  const inputs = [], fl = [];
  have.forEach((s, i) => { inputs.push('-i', s.audio); const d = Math.round(s.start * 1000); fl.push(`[${i}:a]adelay=${d}|${d}[x${i}]`); });
  fl.push(`${have.map((_, i) => `[x${i}]`).join('')}amix=inputs=${have.length}:normalize=0[o]`);
  spawnSync(ffmpegPath(), [...inputs, '-filter_complex', fl.join(';'), '-map', '[o]', '-y', path.join(args.out, 'narration.mp3')], { stdio: 'ignore' });
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const sb = JSON.parse(fs.readFileSync(STORYBOARD, 'utf8'));
  if (!Array.isArray(sb.shots) || !sb.shots.length) throw new Error('storyboard.json 缺少 shots');
  const ids = new Set();
  for (const s of sb.shots) {
    if (!s.id || !s.narration) throw new Error('镜头缺少 id 或 narration');
    if (ids.has(s.id)) throw new Error('镜头 id 重复：' + s.id);
    ids.add(s.id);
    if (!s.actions?.length) throw new Error(s.id + ' 缺少动作');
    for (const a of s.actions) {
      if (a.type === 'goto') {
        const dest = new URL(destination(a, args.url));
        if (dest.protocol === 'file:' && !fs.existsSync(fileURLToPath(dest))) throw new Error('找不到标题卡 ' + dest.href);
      }
    }
  }
  if (args.noTts && !args.dry) {
    await record(sb, args);
    console.log(`无配音回放完成，${sb.shots.length} 个镜头全部通过。`);
    return;
  }
  fs.mkdirSync(args.out, { recursive: true });
  console.log(`分镜 ${sb.shots.length} 个，音色 ${args.voice}，页面 ${args.url}${args.dry ? '（dry-run）' : ''}`);
  await synthAll(sb.shots, args, path.join(args.out, 'audio'));

  let recFile;
  if (args.dry) {
    // 无录屏：按 max(旁白, minSec) 排时间轴
    let t = 0;
    for (const s of sb.shots) { s.start = t; t += shotDuration(s); s.end = t; }
  } else {
    recFile = await record(sb, args);
  }
  const srtFile = path.join(args.out, 'kanshan.srt');
  fs.writeFileSync(srtFile, buildSrt(sb.shots));
  console.log('字幕：' + srtFile);
  const total = sb.shots[sb.shots.length - 1].end;
  console.log(`总时长约 ${total.toFixed(1)}s` + (sb.shots.some(s => s.estimated) ? '（含按字数估算的镜头）' : ''));

  if (args.dry) { concatPreview(sb, args); console.log('dry-run 完成，未录屏。'); return; }
  compose(sb, args, recFile, 'kanshan.srt');
  console.log('完成：' + path.join(args.out, 'kanshan-demo.mp4'));
}

if (require.main === module) main().catch(e => { console.error('[错误] ' + e.message); process.exit(1); });
module.exports = { buildSrt, parseArgs, ts };
