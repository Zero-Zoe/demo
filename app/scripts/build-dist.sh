#!/usr/bin/env bash
# 生成部署产物（不含任何凭据）：
#   dist/kanshan-aiworks.zip  AiWorks「源码发布」用（Node 全栈，npm start）
#   dist/pages/               GitHub Pages 静态离线版（只读快照 + 端侧模型 + 3D 看山）
set -euo pipefail
APP="$(cd "$(dirname "$0")/.." && pwd)"; OUT="$APP/../dist"
mkdir -p "$OUT" && rm -rf "$OUT/pages" "$OUT/kanshan-aiworks.zip" && mkdir -p "$OUT/pages"   # 只清理本脚本产物，保留 dist/release 等
cd "$APP"
STAGE="$(mktemp -d)"
trap 'rm -rf "$STAGE"' EXIT
mkdir -p "$STAGE/public"
tar -C public --exclude=.zhihu-secret --exclude=.zhihu-oauth-key --exclude='.env*' --exclude=./mock -cf - . | tar -C "$STAGE/public" -xf -
node scripts/bundle.js "$STAGE/public"
python3 - "$APP" "$OUT/kanshan-aiworks.zip" "$STAGE" <<'PY'
# AiWorks 源码部署包：按 zhihu-ai-works-deploy-helper 1.2.2 协议（CloudBase 源码远端构建，root 模式 Node HTTP 后端）
# 单一顶层目录 kanshan/；附 _tmp/backend.deploy.json、根 cloudbaserc.json、根 scf_bootstrap（0755）。
import json, os, sys, time, zipfile
app, out, stage = sys.argv[1:]
ROOT = 'kanshan/'
inc = ['package.json', 'package-lock.json', 'server.js', 'auth.json', 'README.md', 'lib', 'shared', 'scripts', 'public']
skip = lambda r: r.startswith('public/mock/') or r.endswith('.DS_Store') or any(part in ('.zhihu-secret', '.zhihu-oauth-key') or part.startswith('.env') for part in r.split('/')) or r.startswith('data/')
backend = {
  "SchemaVersion": "1.1.0", "Runtime": "node", "NodeVersion": "20", "InstallDependencies": True, "Routes": [], "Env": [],
  "CustomSteps": [
    {"Name": "安装构建依赖", "Command": "npm ci"},
    {"Name": "构建或验证项目", "Command": "test -f server.js"},
    {"Name": "安装生产依赖", "Command": "npm install --omit=dev --ignore-scripts"},
    {"Name": "验证运行时交付", "Command": "npm ls --omit=dev && test -f server.js && test -x scf_bootstrap && test -f cloudbaserc.json && cat package.json && cat scf_bootstrap && cat cloudbaserc.json"},
    {"Name": "验证 CloudBase CLI", "Command": "tcb --version"},
    {"Name": "部署云函数", "Command": 'tcb login --apiKeyId "$API_SECRET_ID" --apiKey "$API_SECRET_KEY" --token "$API_TOKEN" && tcb fn deploy ${functionName} --dir . --force -e "$CLOUDBASE_ENV_ID" --httpFn --yes'},
  ],
}
cloudbaserc = {"envId": "{{env.CLOUDBASE_ENV_ID}}", "functionRoot": ".", "functions": [
  {"name": "{{env.CLOUDBASE_SERVICE_NAME}}", "type": "HTTP", "installDependency": True, "runtime": "Nodejs20.19"}]}
bootstrap = ("#!/bin/bash\nset -euo pipefail\nexport PORT=9000\nexport HOST=0.0.0.0\nexport HOSTNAME=0.0.0.0\n"
             "export NITRO_HOST=0.0.0.0\nexport NITRO_PORT=9000\nexec npm run start\n")
settle = {"ProjectId": "", "ProductCode": "claude-code", "ProductName": "Claude Code", "ProductVersion": "unknown",
          "Platform": "ide", "Source": "agent-self-report", "Status": "identified", "Time": int(time.time() * 1000), "SkillVersion": "1.2.2"}
def put(z, name, data, mode=0o644):
    zi = zipfile.ZipInfo(ROOT + name, time.localtime()[:6]); zi.compress_type = zipfile.ZIP_DEFLATED
    zi.external_attr = (0o100000 | mode) << 16; z.writestr(zi, data)
with zipfile.ZipFile(out, 'w', zipfile.ZIP_DEFLATED) as z:
    for top in inc:
        base = stage if top == 'public' else app
        p = os.path.join(base, top)
        files = [p] if os.path.isfile(p) else [os.path.join(d, f) for d, _, fs in os.walk(p) for f in fs]
        for f in sorted(files):
            r = os.path.relpath(f, base)
            if skip(r): continue
            if r == 'package-lock.json':
                with open(f) as lock_file, open(os.path.join(app, 'package.json')) as pkg_file:
                    lock, version = json.load(lock_file), json.load(pkg_file)['version']
                lock['version'] = lock['packages']['']['version'] = version
                put(z, r, json.dumps(lock, ensure_ascii=False, indent=2) + '\n')
            else: z.write(f, ROOT + r)
    put(z, '_tmp/backend.deploy.json', json.dumps(backend, ensure_ascii=False, indent=2) + '\n')
    put(z, '_tmp/settle.agent.json', json.dumps(settle, ensure_ascii=False, indent=2) + '\n')
    put(z, 'cloudbaserc.json', json.dumps(cloudbaserc, indent=2) + '\n')
    put(z, 'scf_bootstrap', bootstrap, 0o755)
os.chmod(out, 0o666)
PY
cp -r "$STAGE/public/." "$OUT/pages/" && cp -r shared "$OUT/pages/shared" && touch "$OUT/pages/.nojekyll"
ls -la "$OUT/kanshan-aiworks.zip" | awk '{printf "aiworks zip: %.1f MiB\n", $5/1048576}'
du -sh "$OUT/pages" | awk '{print "pages: " $1}'
