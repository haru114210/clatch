#!/bin/sh
# CLatch を起動する (Linux 版)。改行は LF のままにする
here=$(dirname "$(readlink -f "$0")")
# 窓を切り離して動かす仕組み (サンドボックス) を、この Linux の設定が許していないときは、なしで起動する (そのままだと、窓が開かずに終わる)
[ -u "$here/chrome-sandbox" ] || unshare -Ur true 2>/dev/null || set -- --no-sandbox "$@"
exec "$here/clatch-app" "$@"
