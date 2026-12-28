<picture><source media="(prefers-color-scheme: dark)" srcset="editor/logo/clatch.png"><img src="editor/logo/clatch-light.png" alt="CLatch" width="420"></picture>

日本語 | [English](README.en.md) | [ホームページ](https://haru114210.github.io/clatch/)

# CLatch — C++学習用ブロックエディタ

読みは「クラッチ」。前の名前は BlockLab。前の名前のときのプロジェクト (`.blocklab.json`)・設定・自動保存・バックパックは、そのまま使える。

## 使い始める
すぐ使うなら、[ダウンロードページ](https://haru114210.github.io/clatch/download/)の **Windows 版** (zip・約 150MB) か **Linux 版** (tar.gz・約 130MB) を展開して開く。Node.js は要らない。始め方は、中の `README.txt` にある。

ブロックを動かすには、どの版でも g++ が要る (Windows では SDL3 も)。ないときは、エディタが入れ方を教える。

## ソース版を動かす (Electron)
このフォルダ (ソース版の zip) から動かすとき。必要: Node.js 22.12 以降 (npm つき)。

**Windows では `start.bat` をダブルクリックする。** 最初の1回は、必要なものを入れてから起動する (数分かかることがある)。Node.js がないときは、入れ方が出る。
zip でもらったときは、先に全部展開する。

**Linux では、フォルダの中で `bash start.sh` を実行する。** `start.bat` は Windows 専用。
- 必要なもの: Node.js 22.12 以降と g++ (Ubuntu なら `sudo apt install -y g++`)。Ubuntu の apt で入る Node.js は古いことがあるので、https://nodejs.org/ja/download から入れる
- SDL3 は入れなくてよい。ふつうの PC (x64) 用のものを `vendor/` に同梱している (Ubuntu 24.04 で組み立てたもの。それより古い Linux では使えないので、自分で SDL3 を入れる)
- 「ゲームを書き出す」は、フォルダと zip が使える (「exe 1個」は Windows だけ)。できたゲームは、作った Linux と同じか、それより新しい Linux で動く

コマンドで動かすときは、フォルダの中で次の2つを実行する。

    npm install      # 最初の1回だけ (electron, esbuild, typescript が入る。数分かかる)
    npm start        # ビルドしてエディタを起動する

- g++ と SDL3 がそろっているかは、起動したときに調べる。足りなければ、入れ方とコピーできるコマンドが出る (option →「g++ と SDL3 の確認…」でも出せる)
- 不具合のときは F12 で開発者ツール (Console に出たエラーを教えてください)
- 実行: 「▶ 実行」(F5)。ブロックが変わっていれば、自動で C++ を作り直してから動かす (g++ が PATH に必要。画面を使うときは SDL3 も)。「■ 停止」(Shift+F5) はビルド中にも効く
- 1回目の「実行」のときに、共通の部品を先に読んだものを裏で作る。次からは、始まるまでが短くなる。
  エラーのないブロックになった時点で、「実行」を押す前から裏で作り始める。
  一時フォルダの `clatch-pch` に、最近使った3つまで残す (1つ約160MB。消してもよく、要るときにまた作る)
- 人に渡す: 「コンパイル ▽」→「ゲームを書き出す (フォルダ)…」か「(zip)…」で、exe・SDL3.dll・画像と音 (data) の入ったフォルダができる (Linux では、ゲーム・libSDL3.so.0・data)。Windows で作ったものは Windows で、Linux で作ったものは Linux で動く。フォルダごと (zip なら、もらった人が全部展開してから) 使えば、g++ や SDL3 のない PC でも遊べる。プログラムが読むファイルも、プロジェクトと同じフォルダにあって、名前がプログラムに書いてあれば一緒に入る (「exe 1個」には入らない。書き込みもするプログラムでは、読むブロックに名前をじかに書いたものだけ)
  名前は「画面」で決めたウィンドウの名前 (なければプロジェクトの名前)。プログラムが読むテキストファイルは、自分でフォルダに入れる (zip には入らない)。
  「(exe 1個)…」は、SDL3 と画像も中に入れて、exe だけで遊べる形にする (その分、exe は大きくなる)
- エラー: ブロックを変えるたびに自動で調べ、右上に「エラー 1」のように出る (押すと一覧。選ぶとそのブロックへ移動)。
  実行中のエラー (リストの範囲外など) も、元のブロックに赤い枠で出る。範囲外の場所が分かるのは「確認用 (-O0)」のとき
- 入力: `std::cin >>` や「1 行入力」のブロックを使うプログラムを動かすと、コンソールの下に入力欄が出る
- 画像: costumes タブで追加するか、窓に落とすと、「画像 … をかく」のブロックで使える (JPG などや、インターレースの PNG も、ふつうの PNG に直して取り込む)
- 画面: 右のパネルの「画面 640×480」で、ゲームの画面の大きさ・ウィンドウの名前・全画面・fps (1 秒に画面をかき直す回数。ふつうは 60、0 なら上限なし) を決める (プロジェクトに保存)。途中で変えるときは、入出力の「画面の大きさ」「ウィンドウの名前」「全画面」「fps を … にする」のブロック
  計算の多い作品は、ここの「いつも速く動かす」をオンにすると、速さが「確認用」のままでも最適化して動く (始まるまで少し待つ。変数の今の値は見られない)
- お絵描き: costumes タブの「＋ 新しく描く」で白紙から描く。取り込んだ画像も直せる。レイヤーは3種類で、1枚の絵に混ぜて重ねられる
  - 点: ペン・消しゴム・塗りつぶし・範囲選択 (移動・コピー・切り抜き)。「ドット絵」に印をつけると、ふちがぼけない
  - 図形: 四角・円・線を、あとから動かす・大きさを変える・回す・色を変える
  - CSS: `.名前 { … }` と書くと箱が1つでき、`.a .b { … }` だと a の中に b の箱が入る。絵全体は `.pic`。動き (animation) は最初の1コマだけ
  - 中央に合わせる: 「選ぶ」の「中央へ」(C)。ドラッグ中も、まん中に近づくと吸いつく (Alt を押している間は吸いつかない)
  - キー: S 選ぶ / B ペン / E 消しゴム / G 塗る / I 色を取る / L 直線 / R 四角 / O 円。Shift で正方形・まっすぐ。Ctrl+ホイールで拡大
- 音: sounds タブの「＋ 音を追加」か、窓に落として入れる (MP3・WAV・OGG・M4A・FLAC、1 個 30MB まで)。「▶」で試しに聞ける。「音」のブロックで、鳴らす・終わるまで待つ・音量と速さを変える・くり返す (BGM)・止める、ができる。同じ音も重ねて鳴る (64 個まで)。音のブロックを使うと、ゲームの画面が開く
- 音の編集: 音の「編集」で開く。波をドラッグするか、秒の数字で範囲を選んで、消す・ここだけ残す・大きく・小さく・だんだん大きく/小さく・無音にする・逆向き・速く (高く)・遅く (低く)・もう 1 回つなげる・前後の無音を消す・選んだ所を別の音にする ができる (選ばないときは全体)。入れたファイルはそのまま残るので、保存して開き直したあとでも元に戻せる
- 画像や音の名前を変えると、その名前を書いてあるブロックも、全部のスプライトで一緒に変わる (式の中に書いた名前は変わらない)
- 画像をコマに分ける: 1 枚に並んだ絵 (スプライトシート) は、costumes タブの「コマに分ける…」で、同じ大きさの画像に切り分けられる。`walk1` `walk2` … のように名前が付き、何もかいていないコマは入らない
- ヒットボックス: costumes タブの画像にある「ヒットボックス」で、四角と円をグループごとに作る。入出力の「画像のヒットボックス」のブロックで調べる
- 文字: 描画の「文字 … をかく」で、日本語もかける。フォントはパソコンに入っているもの (Windows は游ゴシックなど) を使う。
  変えたいときは、環境変数 CLATCH_FONT に .ttf / .ttc の場所を入れる。絵文字は □ になる
- 図形: 円・四角形・三角形・線のほかに、枠だけの円と四角形、だ円、回した四角形がある。「色 色合い あざやかさ 明るさ」(`hsv`) は、色を虹のように変えたいときに使う
- 3D: 描画の「3D の箱・回した箱・玉・円柱・円すい・線・三角形」を置くと、前後の重なりと影は GPU (OpenGL 3.3) が計算する。置く順番は関係ない。
  x は右、y は上、z は手前がプラス。「3D のカメラ」で、どこからどこを見るかを決める (何もしなければ、少し上から真ん中を見る)。
  「3D モデル・回したモデル」は、Blender などで作った `.obj` のファイルを置く。ファイルはプロジェクトと同じフォルダに入れる (書き出したゲームにも一緒に入る)。使えるのは 面・点の色・面の向き・材料 (`.mtl`) の基本の色 `Kd` と絵 `map_Kd` (テクスチャ)。絵は PNG だけで、モデルと同じフォルダに入れる。絵のすけた所 (葉のすき間など) は見えず、影も落とさない。絵を読めないときは、色だけでかく。1 つのファイルの形は、全部まとめて 1 個として置く。読むのは最初の 1 回だけ。ファイル名の欄を押すと、プロジェクトのフォルダにある `.obj` から選べる
  2D の図形や文字は、3D のあとに置くと上にかける。「地面の x・z」はマウスの指す場所、「画面の x・y (3D の…)」は敵の上に名前を出すときに使う。半透明の色は、すけて影が付かない
- 1 画素ずつかく: 幅 1・高さ 1 の四角形を、整数の場所に、不透明の色で大量にかくときは、まとめて 1 枚の絵にして出すので速い (640 × 480 を全部うめても 60 fps で動く目安。PC による)
- キー・マウス: 「押されている」は押している間ずっと、「押した瞬間」「はなした瞬間」はそのフレームだけ true
- かく順番: C++ と同じで、後からかいたものが上に重なる
- 保存: Ctrl+S は同じファイルに上書き。option →「別の名前で保存」。途中の状態は自動で残り、次に起動すると続きから始まる。「new」で新しく始める
- 開く: load の横の「▾」で、最近使ったファイルとサンプルを開ける (サンプルは上書きされない)。プログラムが読むファイルは、開いているプロジェクトと同じフォルダに置く。`.clatch.json` (前の名前の `.blocklab.json` も) を窓に落としても開く。次に起動したときも、Ctrl+S は前と同じファイルに保存する (ほかの所でそのファイルが変わっていたら、場所を聞く)
- ほかの作品からスプライトを持ってくる: load の横の「▾」のいちばん下。友だちと分けて作ったものを、1つにできる。同じ名前のものがぶつかったら、持ってきたほうの名前を (使っている所ごと) 変える。中身も同じ関数・型・画像・音は、1つにまとめる。`main()` は1つだけなので、持ってきたほうは `main2()` という関数になる。変えたことは、コンソールに出る
- ブロックの説明: ブロックにマウスを乗せると出る。検索 (Ctrl+K) は、説明の言葉 (「四捨五入」など) でも見つかる
- 変数の中身を見る: 動かしている間、右の「今の値」に、変数の値がずっと出る (0.1 秒ごとに変わる。ゲームでは、フレームの切れ目の値)。リストやクラスは、押すと中身が開く。ブロックにマウスを乗せても、そこに書いてある変数の値が出る。終わったあとも、最後の値が残る `std::thread` や `async` を使うプログラムでは、動いている間は出ない (止めたときに見られる)
- 止めて、ゆっくり見る: 実行中に「⏸ 止める」(F8) を押すと、今動いているブロックが光り、右に今の値が並ぶ。「1 ブロック」(F10)・「1 フレーム」(F11) で少しずつ進め、変わった値には色が付く。ゲームの窓の中でも、同じキーが使える。最初から 1 つずつ動かすときは「1 つずつ」(止まっているときの F10)。エラーで止まったときも、その瞬間の値が出る
  - 見たい所で止める: ブロックを右クリックして「ここで止まる」印を付ける (F9)。赤い ● が付き、動かすと、そのブロックの前で自動で止まる。動かしている間に付けたり外したりしてもよい。全部外すのは、何もない所の右クリックから
  - 使えるのは「確認用 (-O0)」のとき。少し遅くなるので、「コンパイル ▾」で外せる。書き出したゲームには入らない
  - 「C++ { }」に書いた所は、1 ブロックとして通りすぎる。CPU for と GPU for の中では止まらない。codes で直したコードでは使えない
- codes で直した C++ は、作品のファイルには入らないが、自動保存には入るので、CLatch を開き直しても続きから始められる
- 消したものを戻す: 画像・音・スプライト・バックパックのブロックは、消した直後の「元に戻す」か Ctrl+Z で戻せる。あとからでも、「↶ 消した…を戻す」のボタンで戻せる (エディタを閉じるか、別の作品を開くまで)
- キー操作: F1 で一覧。Tab で次の欄 / Delete でそのブロックだけ削除 / Shift+ドラッグでそのブロックだけ抜く / Ctrl+ドラッグで複製 / Ctrl+/ で無効 / F2 で名前を (使っている場所ごと。ほかのスプライトも) 変更。変数・関数のほか、構造体の項目・メソッド・型の名前も変えられる / Esc でドラッグをやめる
- バックパック: 下の帯へブロックをドラッグすると、写しをしまえる (元のブロックは残る)。しまったものは、ドラッグで好きな所に出せる (クリックなら左上に出る)。別のプロジェクトでも使える
- 右クリック: 複製・削除・無効・名前の変更・説明・C++ のコードを見る・バックパックに入れる・類似ブロックに変換。何もない所では、並べ直しなど
- codes タブ: できた C++ を表示・編集できる (ブロックには戻らない)。行をダブルクリックすると、元のブロックへ移動する。型・文字列・コメントなどに色が付き、元のブロックの場所の印 (`// L12`) は薄く出る
  - スプライトが 2 つ以上あると、本物の C++ と同じように、スプライトごとの `.hpp` (型と宣言) と `.cpp` (中身)、`main.cpp` に分かれる。グローバル変数は、`.hpp` に `extern int score;`、`.cpp` に `int score = 5;` と出る。たがいに相手の型を使うものは `types.hpp`、「C++ (関数の外)」に書いたものは `common.hpp` に入る
  - どのファイルも直せる (直したものは、名前に ● が付く)。直したあとの「実行」は、本物と同じように `.cpp` を別々にコンパイルしてつなぐ。直していなければ、1 つにまとめた C++ を使うので、待ち時間は変わらない
  - 「書き出し (.cpp)」は、分かれているときは、部品 (`runtime`) と画像・音も入れたフォルダを作る。その中で `g++ -std=c++20 -I runtime *.cpp` とすれば、CLatch なしでもビルドできる (ステージや音を使う作品では、SDL3 を入れて、後ろに `-DRT_SDL3 -lSDL3` も付ける)
  - Ctrl+F で検索、Tab / Shift+Tab で字下げ、Ctrl+/ でコメント、「全部コピー」。g++ のエラーの行は赤くなり、コンソールのエラーの行を押すとそこへ移動する
- まとめて選ぶ: 何もない所を Shift + ドラッグで囲むと、かかった塊を全部選ぶ。ドラッグで一緒に動かす、Ctrl+D で複製、Delete で消す、右クリックで画像にする
- ブロックを画像にする: 右クリックの「画像としてコピー」で、そのブロックから下を画像にして、Discord などに Ctrl+V で貼れる。何もない所の右クリックなら、全部を画像にする。「画像として保存…」もある (付せんは入らない)
- コメント (付せん): 何もない所の右クリックの「コメントを追加」で好きな所に、ブロックの右クリックの「コメントを付ける」でブロックに付く。付けたものは、動かす・複製する・消すときも一緒。帯で動かし、右下の角で大きさを変え、左の三角でたたむ。C++ (codes) には出ない。C++ にも残したいメモは、関数の中に「// メモ」のブロックを置く
- 折りたたみ: ブロックの左の三角で、中身をたたむ・開く。何もない所の右クリックに「全部折りたたむ」「全部開く」
- 移動: 右下の「関数」「変数」の一覧を押すと、そのブロックへ。右クリックの「使っている場所…」「〜の定義へ」でも行ける。中ボタンのドラッグで置き場を動かせる。置き場は上下左右のどちらへも動かせて、ブロックを置くと、その先がまた広がる
- 色の欄: 色の見本が出る。欄を押すと、色を選ぶボタンも出る
- 暗い画面: 標準は暗い画面。右上の「☀」「☾」で切りかえる (次に起動しても同じ)。暗い画面のブロックは、中が黒に近い色 (背景より少し明るい) で、枠線だけに種類の色が付く。ブロックの色は option →「色の設定」で、種類ごとに変えられる
- パネルとコンソールの大きさは、境目をドラッグして変える (次に起動しても同じ。右クリックで元に戻す)。コンソールの入力欄は ↑↓ で前の入力を出せる

### サンプル作品
- `examples/endless_island.clatch.json` はてしない島 3D: 海・雲・雪山・森・桜・赤い岩の荒れ地・洞窟・浮き島のある世界を歩く。歩いた先も作られ続け、地面は掘ったり盛ったりできる。
  W A S D で歩き、ドラッグか矢印で見回す。Space 跳ぶ・Shift 走る・F 飛ぶ・Z 掘る・X 盛る・Q E 時刻・R 別の世界・C 洞窟へ・V 浮き島へ・G 絵の細かさ。
  光の進み方を GPU for で計算するパストレーシングの見本 (約 1800 ブロック。一部は C++ を直に書くブロック)。OpenGL 4.3 が要る。GPU がないと、とても遅い。
  ビルドに 15 秒ほど、GPU の準備に最初だけ 10 秒ほどかかる。木や鳥居の形は `examples/island_models.obj` に入っている
- `examples/star_catch.clatch.json` 流れ星キャッチ: 船を動かして星を集め、いん石をよけるゲーム。← → か A D、またはマウスを押して動かす。画像は使わず、図形のブロックだけでかいている。
  struct・enum・リスト・関数・当たり判定の使い方の見本
- `examples/star_shooter.clatch.json` スターシューター: 上から来る敵を撃つゲーム。矢印キーか W A S D で動き、Space で撃つ。マウスを押している間も、動きながら撃つ。
  ゲームを Game・Player・Bullet・Enemy・Effect の 5 つのスプライトに分けた見本。「コンパイル」して codes を見ると、スプライトごとの .hpp と .cpp に分かれている (付せんに説明あり)
- `examples/coin_jump.clatch.json` コインジャンプ: 横スクロールのジャンプゲーム。← → か A D で歩き、Space か ↑ でジャンプ。BGM と効果音つき (音は計算で作ったもの)。
  画像・ヒットボックス・クラス・文字で書いた地図の見本。「loadMap」の文字を変えると、ステージを作り変えられる

- `examples/wrecking_ball.clatch.json` 鉄球クラッシュ 3D: 歩いてくる建物を、クレーン車の鉄球でこわす 3D のゲーム。マウスで走り、押している間は鉄球が回り、はなすと飛ぶ。
  3D のブロック・カメラ・マウスの指す地面・struct のリスト・飛びちるかけら・効果音 (計算で作ったもの) の見本
- `examples/wave_grid.clatch.json` 水面の波: 水面を 320 × 240 のマスに分け、マスごとの高さを計算する。ドラッグで波を立てる。Space で雨、R で静かにする。
  リストをマス目として使う書き方・GPU for・点の色のリストで画面全体をかく見本

### たくさんの計算を手分けする (CPU for / GPU for)
- `CPU for` は CPU の全部のコアで、`GPU for` は GPU で、くり返しを同時に進める。1 回ごとに別の場所 (`a[i]` など) へ書く計算に使う。外側の変数への代入はエラーになる。`continue` でその回をとばせる (`break` は使えない)
- 自分で作った関数も呼べる。ただし、外側の変数に代入する・表示する・外側の変数を `&` で受け取るなど、同時に進めると壊れる関数は、理由を付けてエラーになる
- 構造体のメソッドも使える (`balls[i].move()` など。外側の変数 1 つの中身を変えるメソッドはエラー)。ループの中で作ったリストには `push_back` もできる
- 辞書の `tab[i]` は、読むだけでも中身が増えるのでエラー (読むなら `tab.at(i)`)。`vector<bool>` への代入もエラー (`vector<char>` か `vector<int>` にする)。2 次元の表は `g[i][x]` のように、手分けする番号でリストが分かれるときだけ使える
- 縦と横の二重のくり返しは、外側だけを `CPU for` にするとよい (行ごとに手分けする)
- 手分けするのは `int i = 0; i < 個数; i++` の形 (`size_t` や `>=`・`i -= 2` なども可)。`i != 9`、`i < 4.5`、`i < n - i` のような形は、警告を出して、ふつうの for と同じように順番に回す
- GPU を使うのは、option →「エディタ設定」の「GPU for を本当に GPU で計算する」がオンで、画面を使うプログラムのとき。作品ごとに使うときは、右のパネルの「画面 640×480」の「GPU for を GPU で計算する」(作品と一緒に保存する)。OpenGL 4.3 が必要。ほかのときは CPU で手分けする
- 大きな GPU for は、最初の 1 回だけ GPU の準備に何秒かかかる。準備したものは一時フォルダの `clatch-gpu` に取っておき、次からはすぐ始まる (消してもよい。30 日たった古いものは、次に何かを取っておくときに消える)
- どちらで計算したかと、GPU を使えなかった理由は、実行したときにコンソールに出る
- GPU で使えるもの: int・unsigned・float・double の計算、数のリスト・配列 (`array<array<>>` の2次元も)、外側の変数や構造体の項目を読むこと、if、中のふつうの for・while・do-while (break・continue も)、数を受け取って数を返す自分の関数、`min` `max` `abs` `clamp` `sqrt` `pow` `sin` などの数学、`rgba`
- GPU で使えないもの (CPU で計算する): `vector<vector<>>`、bool・char・構造体のリスト、switch、乱数、long long、自分を呼ぶ関数 (再帰)、構造体を使う関数、リスト8個以上
- 軽い計算では、GPU へ送る時間のほうが長く、CPU for のほうが速いことが多い

### ブロックの欄に書けるもの
- C++ の書き方がそのまま使える: `std::max(a, b)` `State::Walk` `p->hp` `this->hp` `static_cast<int>(x)` `xs.push_back(3)` `s.substr(0, 2)` `1.5f` `0b101` `{1, 2, 3}` など。全角で打っても半角に直して読む
- 型: `int` `unsigned` `short` `long long` `size_t` `uint8_t` `float` `double` `bool` `char` `string` / `list<int>` (= `std::vector<int>`) / `array<int, 5>` / `dict<string, int>` (= `std::map`) / `unordered_map`
  `set` `unordered_set` `multiset` `deque` `queue` `stack` `priority_queue` / `pair` `tuple` `optional` / `int*` `int&` `const string&` `const char*` / `unique_ptr<T>` `shared_ptr<T>` `weak_ptr<T>` / `function<int(int)>` / 自分で作った struct・class・enum・using
- 名前の欄に `a[3]` や `g[H][W]` と書くと C の配列になる (大きさは決まった整数か const)。`std::array` には専用のブロックがあり、まるごと代入したり、`a.size()` で大きさを調べたりできる
- 無名ラムダ: `sort(v.begin(), v.end(), [](auto a, auto b) { return a > b; })` のように、文字でそのまま書ける。中の { } には if や for も書ける
- 「 ; 」のブロック: `int a = 1, b = 2; for (auto& x : v) x *= 2;` のように、C++ の文を何個でも書ける。名前と型も調べる。`struct`・`enum`・`using` もこの中に書けて、その { } の中だけで使える (その型の変数と、`[](auto x)` の中の計算は、間違いが実行するまで分からない)
- `std::` を付けた標準ライブラリの名前 (`std::variant<int, string>` `std::chrono::…` など) は、型を調べずにそのまま C++ に出す
- `d["キー"]` は C++ と同じで、ないキーを使うと 0 や空の値で作られる。ないときにエラーにしたいなら `d.at("キー")`
- リストの最初の値は `{1, 2, 3}`、2次元なら `{{1, 2}, {3, 4}}`
- 関数の引数は「型 名前, 型 名前 = 省略したときの値」
- `int main()` につながっていない「変数」だけのかたまりは、グローバル変数になる。上に「グローバル変数」と見出しが出る。ほかのブロックが1つでも混ざると、グローバル変数にはならない (見出しも消える)

### クラス
- `class` の中に `public:` / `protected:` / `private:` を置き、その中に変数とメソッドを置く。外に出した分は private
- コンストラクタ (引数の違うものを何個でも)、親クラスに値を渡すコンストラクタ、デストラクタ、const / static のメソッド、virtual / = 0 / override、演算子 (`+` `==` `+=` `[]` `()` など) のブロックがある
- クラスの template (`Box<int>`)、多重継承 (`class C : public A, public B`)、virtual 継承、friend、`: hp(h), Base(1)` の形の初期化、標準の例外クラスの継承もできる
- 引数が違えば、同じ名前の関数を何個でも作れる。内側の { } では、外側と同じ名前の変数を作れる
- クラスの中に struct・class・union・enum・using を置ける。外からは `List::Node` のように書く。名前のない union も置ける
- 型変換の演算子: `operator int() const` と `explicit operator bool() const` のブロックがある。`if (p)` のように使える
- 値 1 つで呼べるコンストラクタがあれば、`Money a = 30;` や `show(30)` のように、自動でその型になる。止めたいときは、コンストラクタの名前の欄に `explicit Money` と書く
- `begin()` と `end()` のメソッドを作ったクラスは、範囲 for で回せる (`for (int x : 自分のクラス)`)。返すのは、ポインタ・リストのイテレータ・`*` と `++` と `!=` (か `==`) を作ったクラス
- `operator ->` と `<=>` も作れる。`a <=> b` は、数や文字列どうしでも使える。変数の型に `mutable int` と書くと、const のメソッドの中でも変えられる
- `initializer_list<int>` を受け取るコンストラクタを作ると、`Bag b{1, 2, 3}` のように、中身を並べて作れる
- クラスの中の `static const int N = 3;` は、`char c[N][N]` のように配列の大きさに使える
- 並べ方やハッシュのクラスを付けられる: `set<Point, Less>`、`map<string, int, ByLen>`、`unordered_map<Point, string, PointHash>`、`priority_queue<Node, vector<Node>, Cheap>`

### goto・union・template・concept
- `goto` と、飛び先の `名前:` のブロックがある。変数を作る所を飛びこえるような、C++ で書けない飛び方はエラーになる
- `union`: いくつかの変数で同じ場所を分け合う。中に置けるのは、数・ポインタと、それだけでできた構造体
- 引数の数が決まっていない template: `typename... Ts` と `Ts... args`。`(args + ...)` でまとめて計算し、`f(args...)` でそのまま渡す。数は `sizeof...(args)`。クラス (`Event<int, string>`) も作れる
- `concept`: 型への条件に名前を付ける。`integral<T> || floating_point<T>` や `requires (T a) { a + a; }` のように書く。中に条件のブロックを並べる形もある
- `template < Number T >`、`requires ( … )`、`if constexpr ( … )` のブロックがある。関数の返す値の型には `auto` も書ける
- 関数の引数にも `auto x` や `integral auto x` と書ける。`static_assert` のブロックもある

### メソッドの template
- クラスの中に `template < typename T > void add ( T x )` のブロックを置く。`static` 用とコンストラクタ用もある。`typename... Ts` や `int N`、`integral T` のような条件、( ) の後ろの `requires (条件)` も書ける。ふつうのメソッドのブロックで、引数を `auto x` にしてもよい
- 呼ぶときは `p.add(1)`。型を書くなら `p.get<int>()`、static は `Player::twice<double>(1.5)`。名前を `operator <<` や `operator ()` にした演算子も作れる
- クラスの外の演算子は、`template < typename T > ostream& operator << ( ostream& os, const Box<T>& b )` のブロックで作る。`vector<T>` や `pair<A, B>`、`string`、`enum` を受け取る演算子も作れる (ふつうの演算子のブロックでも)
- virtual と override の関数は、C++ の決まりで template にできない

### 右辺値参照とムーブ
- 引数・変数・返す値の型に `T&&` と書ける。変数を渡すときは `std::move(a)` が要る。template の `T&& x` と `Ts&&... args`、`auto&& x` は、変数も計算した値も受け取れて、`std::forward<T>(x)` でそのまま次へ渡せる (`auto&&` なら `std::forward<decltype(x)>(x)`)
- ムーブコンストラクタは `名前 ( 名前&& o ) noexcept : …` のブロック。ムーブ代入は、( ) の後ろの言葉を選べる関数のブロックで、名前を `operator =` にする。`noexcept` `const noexcept override` などもここで選ぶ
- `= default` と `= delete` は、中身のないブロック (コンストラクタ用と関数用)。`~名前` や `bool operator == (…) const = default`、`auto operator <=> (…) const = default` にも使える
- `f(const T&)` と `f(T&&)` の両方を作ると、渡した値で選ばれる。ムーブだけできるクラスをコピーしたときなどは、理由の付いたエラーになる
- ( ) の後ろに `&` を付けた関数は変数からだけ、`&&` を付けた関数は `std::move(a)` や `Player()` のような、もう使わない値からだけ呼べる。`const &` `&& noexcept` のように組み合わせられる。同じ名前と引数で作るときは、全部に `&` か `&&` を付ける
- クラスの外の関数・template の関数・演算子にも、`noexcept` の付いたブロックがある
- ラムダの `[p = std::move(p)]`、`std::exchange(p, nullptr)`、返す値の型の `decltype(auto)` も使える
- クラスの関数の中では、`Enemy::hit(n)` で親クラスの関数を、`Enemy::hp` で親クラスの変数を使える (親と子の両方に同じ名前の変数があるときは、まだ使えない)
- 後ろに付ける `++` は、名前を `operator ++`、引数を `int` にした関数で作る。`[*this]` は、そのときの自分の写しを持つ
- 範囲 for は、`for (double x : xs)` や `for (const string& s : names)` のように、型を書ける

### ホームページ
`docs/` にある (日本語は `docs/index.html` と `docs/download/`、英語は `docs/en/`)。直すときは `home/page.html` (英語の訳は `home/en.mjs`) か、ダウンロードページの `home/download.html` (`home/en-download.mjs`) を変えて、`node home/page.mjs` で作り直す。訳が足りないと、止まって知らせる。

### まだのもの
- C++ では、`template <typename T> operator T()`、static や virtual の関数の `noexcept`、`noexcept(条件)`、`template <>` (決まった型のときだけ別の中身にする)、`f<N - 1>()` のような型の計算、`constexpr` の関数、関数ポインタの配列・vector、`void*`、型を書く所の `decltype(…)`、`using Base::Base` (親のコンストラクタをそのまま使う)、namespace の中のクラス、`&Person::age` (項目を指すもの)、項目の最初の値に同じクラスのほかの項目を使うこと (static は使える)。`list<int>` は `vector<int>` と同じで、つながったリスト (`std::list`) ではない。「C++ { }」のブロックに書けば使える
- codes の本格的なエディタ (Monaco)、マイクの録音

## 試作 (IR・テキスト表現・型検査・C++生成・ステージ)

必要: Node.js 22.18 以降 (LTS 推奨)。追加のインストールは不要。
(22.6〜22.17 の場合は `node --experimental-strip-types ...` と書く)

    node tests/run.ts                          # 規則のテスト
    node src/cli.ts check examples/ok_basic.ir   # 型検査
    node src/cli.ts ir examples/ok_basic.ir      # IR を JSON で表示
    node src/cli.ts gen examples/hello.ir        # 生成された C++ を表示
    node src/cli.ts run examples/hello.ir        # 生成 -> g++ でコンパイル -> 実行 (out/ に出力)
    node src/cli.ts run examples/hello.ir --frames=60 --opt=O2
    node tests/e2e.ts                            # 生成したC++を実際に動かして確認 (g++ が必要)

    node src/cli.ts run examples/ball.ir         # ステージを使うプログラム: SDL3 のウィンドウが開く (要 SDL3)
    node src/cli.ts run examples/pixels.ir       # 画素の直接書き込み (グラデーションを1回で書く)
    node src/cli.ts run examples/stamp.ir        # スタンプ: 星が回りながら流れ、船はマウスの方を向く (Space で大きく)
    node src/cli.ts run examples/ball.ir --headless --frames=3   # ウィンドウなし。描画命令を文字で出す

- ステージ(実行ウィンドウ)は、描画・入力の関数を使うプログラムだけ開く。閉じると終了
- SDL3: MSYS2 の UCRT64 ターミナルで `pacman -S mingw-w64-ucrt-x86_64-sdl3` (Linux のエディタでは、同梱の `vendor/sdl3-linux-x64` を使う。このコマンドラインの `run` は、入っている SDL3 を使う)
- `run` の `--frames=N` は N フレームで止める (`main` 内の `while (true)` 用。試作専用)
- `print(式)` は試作専用の確認用出力で、生成C++の `std::cout` に出力する

- src/ir.ts    IRの型定義
- src/parse.ts テキスト表現 -> IR  (参照は必ず「名前#ID」)
- src/check.ts 型検査・意味検査 (設計書 第3〜5章) とコルーチン判定
- src/gen.ts   型検査済みIR -> C++20
- src/split.ts できた C++ を、スプライトごとの .hpp と .cpp に分ける (codes タブと書き出しで使う)
- src/gpu.ts   GPU for の中身 -> GLSL (OpenGL 4.3 の計算シェーダー)。変えられない形なら、理由を返す
- src/build.ts C++の生成・g++でのコンパイル・実行
- src/builtins.ts 組み込み関数の表 (ペン・色・入力。ステージAPI)
- src/generics.ts 型に合わせて働く標準関数の表 (min / sort / to_string など) / src/methods.ts リスト・文字列・辞書のメソッドの表 / src/algos.ts イテレータの範囲に働く関数の表 (std::sort(b, e) など) / src/stdlib.ts 標準のクラス (例外・ストリーム) と名前の表 / src/types.ts 型の計算
- runtime/rt_debug.hpp 確認用 (-O0) のとき、範囲外アクセスなどの行を覚えておく仕掛け
- runtime/rt.hpp 生成コードが使うランタイム (境界チェック・コルーチン等)。テンプレートでない関数は `inline` ではなく `RT_PART` と書く。
  エディタの「実行」では、その中身を先に -O2 で `parts.o` にしておき、あとからつなぐ (pch.cjs)。作品のほうには、中身を抜いて形だけにした部品 (`slim`) を読ませるので、訳す時間が短い。
  「確認用」は、部品がそろっていれば、人が書いた所も軽い最適化 (-O1 と、くり返しに効く指定をいくつか) で訳す。値を見る仕掛けがあっても、くり返しの中の計算は手元の写しで行い、止まるときやエラーのときにだけ書き戻すので、値は正しいまま速い。20 秒で終わらなければ、最適化なしでやり直す (runner.cjs の `LIMIT`)。値を見る・1 ブロックずつ進める働きは、どちらも同じ
- 何も変えずにもう一度「実行」したときは、前にできたプログラムをそのまま動かす (runner.cjs の `keyOf`)
- エディタの「実行」は、x64 の PC では、その PC の CPU にある命令を全部使う (`-march=native`。runner.cjs の `FAST`)。書き出したゲームは、どの PC でも動くように使わない
- 「速い」(-O2) と書き出しには、短いくり返しをほどく `-fpeel-loops` と、一度読んだ値を使い回す `-ftree-partial-pre` も付ける
- 途中で待たない main は、ふつうの関数として出す (`gen.ts` の `canBePlain`)。待てる関数 (`rt_task`) だと、変数がメモリに置かれて、くり返しが 2〜3 倍遅くなる。大きい配列を置く main は、スタックに入りきらないことがあるので、待てる関数のままにする
- Windows でも、スタックは Linux と同じ 8 MB にする (`-Wl,--stack`)
- runtime/rt_alloc.hpp 速い `new` と `delete` (「実行」と、書き出したゲームで使う)。同じものを 2 回 delete したら、エラーで知らせる (「とても速い」と書き出しでは調べない)。自分で `operator new` を書いた作品には入れない
- runtime/rt_ready.hpp `vector<int>` など、よく使うひな形 (template) を `parts.o` に入れておくための一覧
- runtime/rt_parallel.hpp CPU for (スレッドの組) / runtime/rt_gpu.hpp GPU for (OpenGL の呼び出し)
- runtime/rt_text.hpp 文字の描画 (フォントの読み込み) / runtime/stb_truetype.h フォントを読むライブラリ (パブリックドメイン。Sean Barrett 作)
- runtime/rt_watch.hpp 止めて、今の値を見る (そのときだけ入る)
- runtime/rt_fast.hpp 「速い」「とても速い」と書き出しのときに、裏で使う速い書き方 (codes には出ない。答えは同じ)
- runtime/rt_sound.hpp 音 (音を使うプログラムだけに入る)
- runtime/rt_3d.hpp   3D の図形・カメラ・影 (OpenGL 3.3 で 1 枚の絵にして、2D の画面に重ねる)
- runtime/rt_stage.hpp ステージ (描画命令の一括処理。SDL3 と確認用の2つの出力先)
- 画素の書き込み: `put_pixels(list<unsigned>)` (ペン面全体) / `put_pixels_rect(x, y, 幅, 高さ, list<unsigned>)`。
  添字 = y * 幅 + x、色は 0xRRGGBBAA、長さが 幅×高さ と合わなければエラー停止。「読む」はまだない
- コスチューム: `costume 名前#ID "ファイル.png" [ref x y] [hit "グループ" rect x y 幅 高さ | hit "グループ" circle x y 半径]...` (ファイルはプロジェクトフォルダ=.irのあるフォルダ内の相対パス、PNGのみ)。
  宣言の並び順が番号 (0始まり)。基準点 ref は画像内のピクセル座標 (既定は中心)
- スタンプ: `stamp(名前, x, y)` / `stamp_rad(名前, x, y, 拡大, 角度ラジアン)` / `stamp_i(番号, x, y)` / `stamp_i_rad(...)`。
  ペン面に描く (消すまで残る)。角度は 0 が右、増えると時計回り。拡大は負で反転
- 音: `sound 名前#ID "ファイル.wav"`。`sound_play(名前)` / `sound_play_ex(名前, 音量, 速さ)` / `sound_loop(名前, 音量)` / `sound_stop(名前)` / `sound_stop_all()` / `sound_volume(音量)` / `sound_playing(名前)`。
  音量は 0〜10、速さは 0.05〜20 (どちらも 1 で元のまま)
- 数学: sin cos atan2 sqrt pi to_rad to_deg to_int (三角関数はラジアン)
- 乱数: random_int(最小, 最大) (両端を含む) / random_double() (0以上1未満) / random_seed(n) / random_randomize()
  標準のシードは固定なので、実行のたびに同じ数列になる (環境・最適化が違っても同じ)。毎回変えたいときだけ random_randomize()
- PNG は自前のデコーダ (runtime/rt_png.hpp)。インターレース PNG は未対応 (エディタの costumes タブでは、取り込むときに直す)
- editor/core/ エディタの中身 (画面に依存しない純粋な処理): edit.ts (ドラッグ・吸着・保存) / model.ts (ブロックのモデル) / defs.ts (ブロック定義表) /
  layout.ts (配置計算: 大きさ・位置・形・当たり判定) / svg.ts (SVG出力) /
  highlight.ts (codes タブの色分け)
  textedit.ts (codes タブの字下げ・コメント・検索)
  theme.ts (色の設定。ブロックの種類・型・背景の色を、JSONで保存・読み込み。editor/themes/pastel.json は例)。editor/tools/preview.ts は開発用の画像出力 (ImageMagick)
    node tests/editor_layout.ts                  # 配置計算のテスト (画面なし)
    node tests/editor_edit.ts                    # ドラッグ・吸着・保存のテスト (画面なし)
    node tests/paint.ts                          # お絵描きの計算のテスト (画面なし)
    node tests/highlight.ts                      # codes タブの色分けのテスト (画面なし)
    node tests/textedit.ts                       # codes タブの字下げ・検索と、最近使ったファイルのテスト (画面なし)
    node tests/editor_convert.ts                 # ブロック -> IR の変換 と、ブロック -> C++ -> 実行 の通しの確認 (g++ が必要)
    node tests/all_blocks.ts                     # 全部のブロックを組んで、コンパイル・実行し、出力を比べる (g++ が必要)
    node tests/split.ts                          # スプライトごとに分けた C++ が、そのまま g++ でビルドできて、同じ答えになるか (g++ が必要)
    node tests/cpp_programs.ts                   # よくある C++ のプログラムをブロックで組んで動かす (g++ が必要)
    node tests/cpp_more.ts                       # goto・union・クラスの中の型・可変長 template・concept・右辺値参照 (g++ が必要)
    node tests/book.ts                           # 教科書によくある C++ (tests/book) をブロックに組みかえて動かし、g++ で直接ビルドした答えと比べる (g++ が必要)
    node tests/three.ts                          # 3D の図形を本当にかいて、重なり・影・場所を画素で確かめる (OpenGL 3.3 が必要)
    node tests/dots.ts                           # 1 画素の四角を速くかく道が、ふつうの四角と同じ絵になるか (SDL3 の窓が一瞬開く)
    node tests/fps.ts                            # fps の設定どおりの速さで動くか (SDL3 の窓が 4 秒ほど開く)
    node tests/gpu_for.ts                        # CPU for と GPU for。GPU と CPU の答えを比べる (g++・SDL3・OpenGL 4.3 が必要)
    node tests/runner.ts                         # ビルド・実行・停止の管理 (runner.cjs) を、偽の g++ で確かめる
    node tests/pch.ts                            # ビルドを速くする仕掛け (本物の g++ を使う)
    node tests/jp_path.ts                        # 日本語の入った場所・ファイル名で動くか (本物の g++ と SDL3 を使う)
    node tests/sound.ts                          # 音。本物の SDL3 で鳴らした波を、ファイルに出して調べる (音は出ない)
    node tests/fuzz.ts 1 2                       # でたらめなプログラムを自動で作って、ふつうの C++・裏で速くした C++・値を見る C++ の答えが同じになるかを比べる (1 = 種、2 = 回数)
    node tests/watch.ts                          # 止めて、今の値を見る。本物のプログラムを止めながら、値を調べる (CLATCH_WATCH=1 を付けると、エディタと同じ速くする仕掛けも使う)
    node tests/fast.ts                           # 裏で使う速い書き方が、もとの C++ と同じ答えになるか (CLATCH_FAST=1 を付けると、cpp_programs などもその C++ で動かす)
    node bench/editor.ts                         # 速さを測る: エディタ (先に npm run build)。ONLY=blocks / codes / costumes / sounds、SIZES=300,1000 で一部だけ
    node bench/build.ts                          # 速さを測る: ビルドと書き出し。ONLY=コイン のように、名前の一部で選べる
    node bench/run.ts                            # 速さを測る: 実行中。ONLY=calc / par / draw、CASE=sort で一部だけ (draw はゲームの窓が開く)。前の結果は bench/ の before-*.json (速くする前) と after-*.json
    node bench/table.ts                          # 速さを測る: 分野ごとの「1 秒に何回」を 1 枚の表にする (bench/table.html。約 2 分)。CLatch の 3 つの設定と、手で書いた C++ を比べる
    node bench/scratch.ts                        # 速さを測る: ScratchBench と同じ種類のテストを測って、公開されている xyo-cpp や TurboWarp の数字と並べる (bench/scratch.html。約 1 分)。上に、種目ごとに CLatch と相手を並べたグラフ (目盛り 1 つで 10 倍。CLatch の設定と、負けている種目だけを選べる)、下に数字の表。色は、どちらの表も、その列の 1 位を 100% とした割合。CASE=種目の名前 や MODE=はじめ・O2・O3 を付けると、そこだけ測る (表は作らない)。CPP=ファイル (はじめの設定) や CPPF=ファイル (O2・O3) で、測った C++ も書き出す。くり返しは、CLatch も相手も g++ などが消してよい、同じ条件 (KEEP=1 を付けると、CLatch には本当に回させる)。相手の数字は bench/scratch-bench.json
    node pack.cjs                                # Node.js のいらない Windows 版と Linux 版を作る (out/clatch-win-x64.zip と out/clatch-linux-x64.tar.gz。Windows で動かす。win か linux を付けると片方だけ。Linux 用の Electron は、最初の 1 回だけダウンロードする)
    node bench/gpu.ts                            # 速さを測る: ふつうの for・CPU for・GPU for をゲームの中で比べる (小さい窓が開く。約 1 分)
                                                 # bench/build.ts と run.ts は、MODE=確認用 で最適化の種類を選べる。B_PCH=フォルダ で、先に作った部品を次も使う
    node tests/exporter.ts                       # ゲームの書き出し。本物の g++ と SDL3 で書き出して動かす (Windows・Linux)
    node tests/rename.ts                         # F2 の名前の変更のテスト
    node tests/merge.ts                          # ほかの作品から持ってくる (合体) のテスト
    node tests/dom_smoke.ts                      # 画面のつなぎ (renderer.ts) を、偽のDOMの上で通しで動かす確認
    node editor/tools/preview.ts out.png         # サンプルのブロックを画像にする (convert が必要。私の確認用)
    node editor/tools/preview.ts out.png editor/themes/pastel.json   # テーマを指定して画像にする
- 方針: C++の基本構文を学びながら、今の描画・入力機能でゲームも作れるエディタにする。GPU for は OpenGL 4.3 の計算シェーダーで動かす (設定でオンにしたときだけ)
