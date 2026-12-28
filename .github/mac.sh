#!/bin/bash
# テストを 3 つずつ同時に流し、結果を mac-log/ とお知らせ (annotation) に出す。使い方: bash .github/mac.sh 組の名前
part=$1; log=$PWD/mac-log/$part; mkdir -p "$log" "$HOME/gpp"
brew=$(brew --prefix)
# Mac の g++ は、中身が Apple の clang。clang の組のほかは、Homebrew の本物の g++ を先に見つかるようにする
if [ "$part" != clang ]; then
  real=$(ls "$brew"/bin/g++-[0-9]* | sort -V | tail -1); ln -sf "$real" "$HOME/gpp/g++"; export PATH="$HOME/gpp:$PATH"
fi
export CPATH="$brew/include" LIBRARY_PATH="$brew/lib" DYLD_FALLBACK_LIBRARY_PATH="$brew/lib"
{ sw_vers; uname -m; sysctl -n machdep.cpu.brand_string; g++ --version | head -2; node -v; ls "$brew"/lib/libSDL3*; } 2>&1 | tee "$log/0-info.txt"

# one 名前 環境変数… コマンド…: 15 分で打ち切る
one() { local n=$1; shift; env "$@" > "$log/$n.txt" 2>&1; echo "exit $?" >> "$log/$n.txt"; }
T() { perl -e 'alarm 900; exec @ARGV' node "tests/$1.ts" "${@:2}"; }
export -f T
list=()
add() { list+=("$1"); }
go() { local i=0; for x in "${list[@]}"; do while [ "$(jobs -rp | wc -l)" -ge 3 ]; do sleep 0.5; done; IFS='|' read -r n v c <<< "$x"; one "$n" $v bash -c "T $c" & done; wait; }

npx tsc -p . > "$log/1-typecheck.txt" 2>&1; echo "exit $?" >> "$log/1-typecheck.txt"
npm run build > "$log/1-build.txt" 2>&1; echo "exit $?" >> "$log/1-build.txt"
case $part in
  editor)
    for t in run editor_layout editor_edit paint highlight textedit dom_smoke runner merge editor_convert pch jp_path exporter sound watch split dots fuzz fast three gpu_for; do add "$t|A=1|$t"; done; go
    one fps SHOW=1 bash -c "T fps"
    node_modules/.bin/electron . > "$log/electron.txt" 2>&1 & e=$!
    sleep 25; screencapture -x "$log/editor.png" 2>> "$log/electron.txt"
    kill -0 $e 2>/dev/null && echo "エディタは動いている" >> "$log/electron.txt"; kill $e 2>/dev/null; echo "exit 0" >> "$log/electron.txt" ;;
  blocks) add "blocks|A=1|all_blocks"; add "blocks_watch|CLATCH_WATCH=1|all_blocks"; add "blocks_fast|CLATCH_FAST=1|all_blocks"; add "blocks_split|CLATCH_SPLIT=1|all_blocks"; add "e2e|A=1|e2e"; add "e2e_watch|CLATCH_WATCH=1|e2e"; go ;;
  more) for i in 0 1 2 3; do add "more$i|SH=$i/4|cpp_more"; done; for i in 0 1; do add "book$i|SH=$i/2|book"; done; go ;;
  programs) add "programs|A=1|cpp_programs"; add "programs_watch|CLATCH_WATCH=1|cpp_programs"; add "programs_fast|CLATCH_FAST=1|cpp_programs"; go ;;
  clang) add "blocks|A=1|all_blocks"; add "e2e|A=1|e2e"; add "convert|A=1|editor_convert"; add "programs|A=1|cpp_programs"; add "sound|A=1|sound"; add "three|A=1|three"; go ;;
esac

# お知らせにまとめる (ログインしなくても読める)
sum=""
for f in "$log"/*.txt; do
  n=$(basename "$f" .txt); [ "$n" = 0-info ] && { sum+="$(cat "$f")"$'\n'; continue; }
  sum+="== $n: $(tail -2 "$f" | tr '\n' ' ' | cut -c1-160) / NG $(grep -c '^ *NG' "$f")"$'\n'
  sum+="$(grep -A2 -m4 -E '^ *NG|[Ee]rror|error:' "$f" | cut -c1-260 | head -10)"$'\n'
done
echo "$sum"
esc=${sum//'%'/%25}; esc=${esc//$'\r'/}; esc=${esc//$'\n'/%0A}
echo "::notice title=$part::${esc:0:60000}"
