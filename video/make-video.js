#!/usr/bin/env node
/* 一键生成演示视频：TTS -> Playwright 录屏 -> SRT -> ffmpeg 合成。
 * 用法：node make-video.js [--url URL] [--voice V] [--bgm FILE] [--no-subs] [--dry-run] [--out DIR] */
'use strict';
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const W = 1920, H = 1080, FPS = 30;
const DEFAULTS = { url: 'http://localhost:3000/?demo=1', voice: 'zh-CN-XiaoxiaoNeural', out: path.join(__dirname, 'out') };
const GAP_SEC = 0.6;      // 旁白结束后的停顿
const ACTION_TIMEOUT = 2500; // 找元素的最长等待（找不到就跳过）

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
    else if (k === '-h' || k === '--help') { console.log(fs.readFileSync(__filename, 'utf8').split('\n').slice(1, 3).join('\n')); process.exit(0); }
    else console.warn(`[警告] 未知参数 ${k}`);
  }
  return a;
}

const sleep = ms => new Promise(r => setTimeout(r, ms));
const warn = m => console.warn('[警告] ' + m);

function ffmpegPath() {
  try { return require('ffmpeg-static'); } catch { throw new Error('缺少 ffmpeg-static，请先运行 npm run setup'); }
}

// 用 ffmpeg -i 的 stderr 解析时长（避免依赖 ffprobe）
function probeDuration(file) {
  const r = spawnSync(ffmpegPath(), ['-i', file], { encoding: 'utf8' });
  const m = /Duration:\s*(\d+):(\d+):([\d.]+)/.exec(r.stderr || '');
  return m ? (+m[1]) * 3600 + (+m[2]) * 60 + parseFloat(m[3]) : null;
}

// ① 合成旁白；已存在且文案未变则复用缓存
async function synthAll(shots, args, audioDir) {
  fs.mkdirSync(audioDir, { recursive: true });
  let tts = null, ttsFailed = false;
  for (const s of shots) {
    const file = path.join(audioDir, `${s.id}.mp3`);
    const meta = file + '.json';
    const key = JSON.stringify([args.voice, s.narration]);
    const cached = fs.existsSync(file) && fs.existsSync(meta) && fs.readFileSync(meta, 'utf8') === key;
    if (!cached && !ttsFailed) {
      try {
        if (!tts) {
          const { MsEdgeTTS, OUTPUT_FORMAT } = require('msedge-tts');
          tts = new MsEdgeTTS();
          await tts.setMetadata(args.voice, OUTPUT_FORMAT.AUDIO_24KHZ_48KBITRATE_MONO_MP3);
        }
        const tmp = path.join(audioDir, `_tmp_${s.id}`);
        fs.mkdirSync(tmp, { recursive: true });
        const r = await tts.toFile(tmp, s.narration);
        fs.copyFileSync(r.audioFilePath || path.join(tmp, 'audio.mp3'), file);
        fs.rmSync(tmp, { recursive: true, force: true });
        fs.writeFileSync(meta, key);
        console.log(`[TTS] ${s.id} ok`);
      } catch (e) {
        ttsFailed = true;
        warn(`TTS 失败（${e.message || e.code || e}）。需要联网访问微软 Edge TTS 服务。`);
        if (!args.dry) throw new Error('TTS 不可用，无法合成完整视频；可用 --dry-run 仅验证分镜与字幕');
      }
    }
    const ok = fs.existsSync(file);
    s.audio = ok ? file : null;
    const d = ok ? probeDuration(file) : null;
    s.narrSec = d || s.narration.length * 0.2;       // 无音频时按字数估算
    s.estimated = !d;
  }
}

// ② 录屏：每镜头先执行动作，再补足到 max(旁白, minSec)
function resolveSel(sb, s) { return (sb.selectors && sb.selectors[s]) || s; }

async function runAction(page, a, sb, base) {
  const loc = () => page.locator(resolveSel(sb, a.sel)).nth(a.nth || 0);
  const needEl = async () => {
    try { await loc().waitFor({ state: 'visible', timeout: ACTION_TIMEOUT }); return true; }
    catch { warn(`找不到元素 ${a.sel}[${a.nth || 0}]，跳过 ${a.type}`); return false; }
  };
  switch (a.type) {
    case 'goto': await page.goto(a.url || new URL(a.path || '', base).href, { waitUntil: 'load' }); break;
    case 'click': if (await needEl()) await loc().click({ timeout: ACTION_TIMEOUT }).catch(e => warn('click 失败：' + e.message.split('\n')[0])); break;
    case 'hover': if (await needEl()) await loc().hover({ timeout: ACTION_TIMEOUT }).catch(() => {}); break;
    case 'type': if (await needEl()) await loc().pressSequentially(a.text, { delay: a.delay || 80 }); break;
    case 'wait': await sleep(a.ms || 500); break;
    case 'scroll':
      if (a.sel) { if (await needEl()) await loc().scrollIntoViewIfNeeded(); }
      else await page.evaluate(y => window.scrollTo({ top: y, behavior: 'smooth' }), a.y || 0);
      break;
    case 'eval': await page.evaluate(a.script).catch(e => warn('eval 失败：' + e.message.split('\n')[0])); break;
    default: warn('未知动作类型 ' + a.type);
  }
}

async function record(sb, args, recDir) {
  let chromium;
  try { ({ chromium } = require('playwright')); } catch { throw new Error('缺少 playwright，请先运行 npm run setup'); }
  fs.rmSync(recDir, { recursive: true, force: true });
  let browser;
  try { browser = await chromium.launch({ args: ['--hide-scrollbars'] }); }
  catch (e) { throw new Error('无法启动 Chromium，请先运行 npm run setup（npx playwright install chromium）。' + e.message.split('\n')[0]); }
  const ctx = await browser.newContext({
    viewport: { width: W, height: H }, deviceScaleFactor: 1,
    recordVideo: { dir: recDir, size: { width: W, height: H } },
  });
  const page = await ctx.newPage();
  const t0 = Date.now();
  const now = () => (Date.now() - t0) / 1000;
  for (const s of sb.shots) {
    s.start = now();
    const dur = Math.max(s.narrSec + GAP_SEC, s.minSec || 0);
    console.log(`[录制] ${s.id} (${dur.toFixed(1)}s)`);
    for (const a of s.actions || []) {
      try { await runAction(page, a, sb, args.url); } catch (e) { warn(`${s.id} 动作 ${a.type} 出错：${e.message.split('\n')[0]}`); }
    }
    const left = s.start + dur - now();
    if (left > 0) await sleep(left * 1000);
    s.end = now();
  }
  const video = page.video();
  await ctx.close();
  const file = await video.path();
  await browser.close();
  return file;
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
    const parts = s.narration.split(/(?<=[，。！？；,.!?;])/).map(x => x.trim()).filter(Boolean);
    const lines = []; let cur = '';
    for (const p of parts) { if ((cur + p).length > 22 && cur) { lines.push(cur); cur = p; } else cur += p; }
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
  if (!have.length) return;
  const inputs = [], fl = [];
  have.forEach((s, i) => { inputs.push('-i', s.audio); const d = Math.round(s.start * 1000); fl.push(`[${i}:a]adelay=${d}|${d}[x${i}]`); });
  fl.push(`${have.map((_, i) => `[x${i}]`).join('')}amix=inputs=${have.length}:normalize=0[o]`);
  spawnSync(ffmpegPath(), [...inputs, '-filter_complex', fl.join(';'), '-map', '[o]', '-y', path.join(args.out, 'narration.mp3')], { stdio: 'ignore' });
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const sb = JSON.parse(fs.readFileSync(path.join(__dirname, 'storyboard.json'), 'utf8'));
  if (!Array.isArray(sb.shots) || !sb.shots.length) throw new Error('storyboard.json 缺少 shots');
  const ids = new Set();
  for (const s of sb.shots) {
    if (!s.id || !s.narration) throw new Error('镜头缺少 id 或 narration');
    if (ids.has(s.id)) throw new Error('镜头 id 重复：' + s.id);
    ids.add(s.id);
  }
  fs.mkdirSync(args.out, { recursive: true });
  console.log(`分镜 ${sb.shots.length} 个，音色 ${args.voice}，页面 ${args.url}${args.dry ? '（dry-run）' : ''}`);
  await synthAll(sb.shots, args, path.join(args.out, 'audio'));

  if (args.dry) {
    // 无录屏：按 max(旁白, minSec) 排时间轴
    let t = 0;
    for (const s of sb.shots) { s.start = t; t += Math.max(s.narrSec + GAP_SEC, s.minSec || 0); s.end = t; }
  } else {
    var recFile = await record(sb, args, path.join(args.out, 'rec'));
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
