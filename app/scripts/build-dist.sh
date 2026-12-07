#!/usr/bin/env bash
# 生成部署产物（不含任何凭据）：
#   dist/kanshan-aiworks.zip  AiWorks「源码发布」用（Node 全栈，npm start）
#   dist/pages/               GitHub Pages 静态离线版（只读快照 + 端侧模型 + 3D 看山）
set -euo pipefail
APP="$(cd "$(dirname "$0")/.." && pwd)"; OUT="$APP/../dist"
mkdir -p "$OUT" && rm -rf "$OUT/pages" "$OUT/kanshan-aiworks.zip" && mkdir -p "$OUT/pages"   # 只清理本脚本产物，保留 dist/release 等
cd "$APP"
python3 - "$APP" "$OUT/kanshan-aiworks.zip" <<'PY'
import os, sys, zipfile
app, out = sys.argv[1], sys.argv[2]
inc = ['package.json', 'server.js', 'README.md', 'lib', 'shared', 'scripts', 'public']
skip = lambda r: r.startswith('public/mock/') or r.endswith('.DS_Store') or r == '.zhihu-secret' or r.startswith('data/')
with zipfile.ZipFile(out, 'w', zipfile.ZIP_DEFLATED) as z:
    for top in inc:
        p = os.path.join(app, top)
        files = [p] if os.path.isfile(p) else [os.path.join(d, f) for d, _, fs in os.walk(p) for f in fs]
        for f in files:
            r = os.path.relpath(f, app)
            if not skip(r): z.write(f, r)
PY
cp -r public/. "$OUT/pages/" && rm -rf "$OUT/pages/mock" && cp -r shared "$OUT/pages/shared" && touch "$OUT/pages/.nojekyll"
ls -la "$OUT/kanshan-aiworks.zip" | awk '{printf "aiworks zip: %.1f MiB\n", $5/1048576}'
du -sh "$OUT/pages" | awk '{print "pages: " $1}'
