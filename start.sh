#!/usr/bin/env bash
# CLatch を起動する (Linux 用)。使い方: このフォルダで bash start.sh
# 最初の1回は、必要なものを入れてから起動する。改行は LF のままにする
cd "$(dirname "$0")" || exit 1

fail() { echo; echo "$@"; exit 1; }
[ -f package.json ] || fail "ファイルがそろっていません。zip を全部展開してから、その中の start.sh を実行してください。"

HELP="https://nodejs.org/ja/download の手順で入れてから、もう一度実行してください (Ubuntu の apt で入るものは、古いことがあります)。"
command -v node >/dev/null && command -v npm >/dev/null || fail "Node.js (npm つき) が見つかりません。22.12 以降が必要です。
$HELP"
node -e 'const [a, b] = process.versions.node.split(".").map(Number); process.exit(a > 22 || (a === 22 && b >= 12) ? 0 : 1)' ||
  fail "Node.js が古いです (今は $(node -v))。22.12 以降が必要です。
$HELP"

STUCK="うまくいきませんでした。上に出ているエラーを確かめてください。
ネットにつながっているのに直らないときは、node_modules フォルダを消して、もう一度実行してください。"
if [ ! -f node_modules/.package-lock.json ] || [ ! -d node_modules/esbuild ]; then
  echo "最初の準備をしています。何も出なくても、数分かかることがあります。Ctrl+C を押さずに待ってください..."
  npm install --include=dev --no-fund --no-audit --loglevel=error || fail "$STUCK"
fi
if [ ! -f node_modules/electron/path.txt ]; then
  echo "Electron をダウンロードしています..."
  # 一時的につながらないことがあるので、3回まで試す
  for i in 1 2 3; do node node_modules/electron/install.js && break; [ "$i" = 3 ] && fail "$STUCK"; echo "もう一度試します..."; sleep 2; done
fi

echo "起動しています..."
node build.cjs || fail "$STUCK"
# 窓を切り離して動かす仕組み (サンドボックス) を、この Linux の設定が許していないときは、なしで起動する (そのままだと、窓が開かずに終わる)
SAFE=""
[ -u node_modules/electron/dist/chrome-sandbox ] || unshare -Ur true 2>/dev/null || SAFE="--no-sandbox"
exec node node_modules/electron/cli.js $SAFE .
