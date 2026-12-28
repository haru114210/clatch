// ステージ(実行ウィンドウ)のランタイム。rt.hpp から include される (単体では使わない)。
//   -DRT_SDL3 を付けてコンパイルすると SDL3 のウィンドウ+GPU描画 (コマンドキューを介さず頂点バッファへ直接書き込み)。
//   ※ 互換性より速度を優先: put_pixels は CPU でのプリマルチプライド変換を省き、生 RGBA8888 をそのまま高速転送する。
//   付けなければウィンドウなしで、溜めた命令を文字で出力する (確認用)。
#pragma once

struct rt_stage_t {
  bool enabled = false; // ステージを使うプログラムだけ true になる
  bool quit = false;    // ウィンドウが閉じられた
  int w = 640, h = 480; // 論理座標 = 実ピクセル (1対1)。原点は左上、y は下がプラス
  long frame = 0;
#ifndef RT_SDL3
  // 確認用バックエンド用のコマンドキュー (SDL3 モードでは頂点バッファへ直接書くため不要)
  struct cmd_t;
  std::vector<std::uint32_t> px_pool;
#endif
};
inline bool rt_closed = false; // 窓を片付けたあと。グローバル変数のデストラクタで画面の命令を使っても、何もしないようにする
RT_PART rt_stage_t& rt_st() {
  static rt_stage_t s;
  return s;
}

#ifdef RT_SOUNDS
RT_PART void rt_sound_shutdown(); // rt_sound.hpp
#endif

#ifdef RT_COSTUMES
#include <filesystem>
#include <fstream>
#include "rt_png.hpp"
// コスチューム: 並び順がそのまま番号 (0始まり)。基準点は画像内のピクセル座標 (既定は中心)。
struct rt_hit_shape { // ヒットボックスの形ひとつ。座標は画像の左上からのピクセル
  std::string group;
  bool circle;
  double x, y, w, h; // 四角: 左上 x y 幅 高さ / 円: 中心 x y 半径 (w)
};
struct rt_costume_def {
  const char* name;
  const char* path; // プロジェクトフォルダからの相対パス (実行時の作業フォルダ = プロジェクトフォルダ)
  bool has_ref;
  double rx, ry;
  std::vector<rt_hit_shape> hits;
  const char* bid;
};
struct rt_costume_t {
  std::string name;
  rt_image img;
  double rx = 0, ry = 0;
  std::vector<rt_hit_shape> hits;
  void* tex = nullptr; // SDL3 のとき SDL_Texture*
};
RT_PART std::vector<rt_costume_t>& rt_costumes() {
  static std::vector<rt_costume_t> v;
  return v;
}
RT_PART void rt_backend_costume_loaded(rt_costume_t& c); // バックエンドごとの後処理 (下で定義)
#ifdef RT_EMBED
bool rt_embedded(const std::string& name, const std::uint8_t*& data, std::size_t& size); // exe の中に入れた画像 (exporter.cjs が作る)
#endif
RT_PART void rt_costumes_load(std::initializer_list<rt_costume_def> defs) {
  for (const rt_costume_def& d : defs) {
    const std::string p = d.path;
#ifdef RT_EMBED
    const std::uint8_t* data = nullptr;
    std::size_t size = 0;
    if (!rt_embedded(p, data, size)) rt_fail(("コスチュームが exe の中にありません: " + p).c_str(), d.bid);
    std::vector<std::uint8_t> bytes(data, data + size);
#else
    const std::filesystem::path rel = rt_path(p);
    // エディタの costumes タブの画像は、エディタが用意した場所 (CLATCH_ASSETS) にある
    rt_str assets;
    const bool given = rt_env("CLATCH_ASSETS", assets);
    std::ifstream in(given ? rt_path(assets) / rel : rel, std::ios::binary);
    if (!in && given) { in.clear(); in.open(rel, std::ios::binary); }
    if (!in) rt_fail(("コスチュームのファイルを開けません: " + p).c_str(), d.bid);
    in.seekg(0, std::ios::end);
    std::vector<std::uint8_t> bytes(static_cast<std::size_t>(std::max<std::streamoff>(0, in.tellg())));
    in.seekg(0);
    in.read(reinterpret_cast<char*>(bytes.data()), static_cast<std::streamsize>(bytes.size()));
#endif
    rt_costume_t c;
    c.name = d.name;
    c.hits = d.hits;
    std::string err;
    if (!rt_png_decode(bytes, c.img, err)) rt_fail(("コスチューム「" + std::string(d.name) + "」(" + p + "): " + err).c_str(), d.bid);
    c.rx = d.has_ref ? d.rx : c.img.w / 2.0;
    c.ry = d.has_ref ? d.ry : c.img.h / 2.0;
    rt_costumes().push_back(std::move(c));
    rt_backend_costume_loaded(rt_costumes().back());
  }
}
#endif

#ifdef RT_SDL3
// =====================================================================
//  SDL3 最速バックエンド:
//   - コマンドキューを完全に廃止し、API 呼び出しから直接 GPU 頂点バッファへ書く
//   - std::vector の resize/ゼロ初期化オーバーヘッドを排除した生ポインタバッファ
//   - 単位円・半円 LUT キャッシュで描画ループ内の trig 呼び出しゼロ
//   - clear_all の遅延実行で上書きされる描画・複数回の clear を完全スキップ
//   - put_pixels は CPU でのプリマルチプライド変換を廃止し、生 RGBA8888 を
//     SDL_UpdateTexture でそのままゼロ変換・高速転送 (互換外し)
//   - 1 秒のフレーム数は、ふつう 60 (rt_set_fps で変える)。CLATCH_TURBO=1 で上限を解除可能
// =====================================================================
#include <SDL3/SDL.h>

#if defined(__GNUC__) || defined(__clang__)
#define RT_LIKELY(x) __builtin_expect(!!(x), 1)
#define RT_UNLIKELY(x) __builtin_expect(!!(x), 0)
#define RT_FORCE_INLINE inline __attribute__((always_inline))
#else
#define RT_LIKELY(x) (x)
#define RT_UNLIKELY(x) (x)
#define RT_FORCE_INLINE inline
#endif
// かくブロックの関数。確認用 (-O0) では、先に -O2 で作った部品 (pch.cjs) を呼ぶほうが速い
#ifdef RT_QUICK
#define RT_DRAW RT_PART
#else
#define RT_DRAW RT_FORCE_INLINE
#endif

struct rt_cs {
  float c, s;
};
struct rt_trig_cache_t {
  std::vector<rt_cs> circle[201];
  std::vector<rt_cs> semi[101];
  RT_FORCE_INLINE const rt_cs* get_circle(int n) {
    auto& tbl = circle[n];
    if (RT_UNLIKELY(tbl.empty())) {
      constexpr double TWO_PI = 6.28318530717958647692;
      tbl.resize(static_cast<std::size_t>(n));
      for (int i = 0; i < n; i++) {
        const double a = TWO_PI * i / n;
        tbl[i] = {static_cast<float>(std::cos(a)), static_cast<float>(std::sin(a))};
      }
    }
    return tbl.data();
  }
  RT_FORCE_INLINE const rt_cs* get_semi(int s) {
    auto& tbl = semi[s];
    if (RT_UNLIKELY(tbl.empty())) {
      constexpr double HALF_PI = 1.57079632679489661923;
      constexpr double PI = 3.14159265358979323846;
      tbl.resize(static_cast<std::size_t>(s + 1));
      for (int i = 0; i <= s; i++) {
        const double a = -HALF_PI + PI * i / s;
        tbl[i] = {static_cast<float>(std::cos(a)), static_cast<float>(std::sin(a))};
      }
    }
    return tbl.data();
  }
};

struct rt_sdl_t {
  SDL_Window* win = nullptr;
  SDL_Renderer* ren = nullptr;
  SDL_Texture* pen = nullptr;     // ペン面 (プリマルチプライド・アルファで持つ)
  SDL_Texture* pxTex = nullptr;   // RT_PIXELS 用の使い回しストリーミングテクスチャ
  int pxW = 0, pxH = 0;
  SDL_BlendMode penBlend = SDL_BLENDMODE_NONE;
  std::uint64_t next = 0;         // 次のフレームの開始時刻 (ns)
  std::uint64_t step = 1000000000ull / 60; // 1 フレームの長さ (ns)。0 なら待たない
  bool uncapped = false;          // CLATCH_TURBO=1 のとき、いつも待たない
  bool keyDown[SDL_SCANCODE_COUNT] = {}, keyUp[SDL_SCANCODE_COUNT] = {}; // このフレームで押した・はなしたキー
  bool btnDown[8] = {}, btnUp[8] = {};
  double wheel = 0;
  std::map<std::string, int> keys; // キー名 -> スキャンコード (キャッシュ)

  // 生ポインタによる高速バッチバッファ (ゼロ初期化なし、CPU キャッシュに収まるサイズで自動フラッシュ)
  static constexpr int MAX_VERTS = 65536;
  static constexpr int MAX_INDICES = 196608;
  SDL_Vertex* vs = nullptr;
  int* is = nullptr;
  int vs_len = 0;
  int is_len = 0;
  SDL_Texture* bt = nullptr;      // いま溜めている図形が使うテクスチャ (nullptr=図形、非null=スタンプ)
  // 1 画素の四角 (整数の場所・不透明) をためておく所。少ないうちは list、多くなったら画面と同じ大きさの px に直接書く
  static constexpr int MAX_DOTS = 2048;
  struct dot { int x, y; std::uint32_t color; };
  dot list[MAX_DOTS];
  int dots = 0;                   // たまっている数 (px に書いているときは 1 以上なら何でもよい)
  bool scene = false;             // 3D の図形がたまっている (rt_3d.hpp)。そのあいだ dots は MAX_DOTS より大きい
  std::uint32_t* px = nullptr;    // 非 null のとき px に書いている
  std::uint32_t* pxBuf = nullptr; // px の本体。使っていないときは全部 0 (透明)
  int dotW = 0, dotH = 0, dotY0 = 0, dotY1 = -1;
  SDL_Texture* dotTex = nullptr;
  bool targetIsPen = false;
  bool blendIsPen = false;
  bool needClear = false;
  float sw = 640.0f, sh = 480.0f;
  bool shown = false; // ウィンドウを見せたか

  float u8f[256] = {};
  rt_trig_cache_t trig;
};
RT_PART rt_sdl_t& rt_g() {
  static rt_sdl_t g;
  return g;
}
[[noreturn]] RT_PART void rt_sdl_die(const char* what) {
  std::fprintf(stderr, "SDL3 エラー: %s: %s\n", what, SDL_GetError());
#ifdef RT_EXPORT
  rt_export_error((std::string("画面を開けませんでした: ") + what + "\n" + SDL_GetError()).c_str());
#endif
  std::exit(1);
}

RT_FORCE_INLINE void rt_ensure_pen_target(rt_sdl_t& g) {
  if (RT_UNLIKELY(!g.targetIsPen)) {
    SDL_SetRenderTarget(g.ren, g.pen);
    g.targetIsPen = true;
  }
}
RT_FORCE_INLINE void rt_ensure_pen_blend(rt_sdl_t& g) {
  if (RT_UNLIKELY(!g.blendIsPen)) {
    SDL_SetRenderDrawBlendMode(g.ren, g.penBlend);
    g.blendIsPen = true;
  }
}
RT_FORCE_INLINE void rt_do_clear_if_needed(rt_sdl_t& g) {
  if (RT_UNLIKELY(g.needClear)) {
    rt_ensure_pen_target(g);
    if (g.blendIsPen) {
      SDL_SetRenderDrawBlendMode(g.ren, SDL_BLENDMODE_NONE);
      g.blendIsPen = false;
    }
    SDL_SetRenderDrawColor(g.ren, 0, 0, 0, 0);
    SDL_RenderClear(g.ren);
    g.needClear = false;
  }
}
// ためた画素を、かかずに捨てる
RT_PART void rt_3d_drop(rt_sdl_t& g); // rt_3d.hpp
RT_PART void rt_3d_show(rt_sdl_t& g);
RT_PART void rt_drop_dots(rt_sdl_t& g) {
  if (g.scene) rt_3d_drop(g);
  if (g.px && g.dotY1 >= g.dotY0) std::fill(g.pxBuf + static_cast<std::size_t>(g.dotY0) * g.dotW, g.pxBuf + static_cast<std::size_t>(g.dotY1 + 1) * g.dotW, 0u);
  g.px = nullptr;
  g.dots = 0;
}
RT_PART void rt_end_dots(rt_sdl_t& g);
RT_PART void rt_flush_batch(rt_sdl_t& g) {
  if (RT_UNLIKELY(rt_closed)) { rt_drop_dots(g); g.vs_len = 0; g.is_len = 0; return; }
  if (RT_UNLIKELY(g.dots)) rt_end_dots(g);
  rt_do_clear_if_needed(g);
  if (g.vs_len == 0) return;
  rt_ensure_pen_target(g);
  rt_ensure_pen_blend(g);
  SDL_RenderGeometry(g.ren, g.bt, g.vs, g.vs_len, g.is, g.is_len);
  g.vs_len = 0;
  g.is_len = 0;
}
RT_FORCE_INLINE void rt_use_tex(rt_sdl_t& g, SDL_Texture* t) {
  if (RT_UNLIKELY(g.dots)) rt_end_dots(g);
  if (RT_UNLIKELY(t != g.bt)) {
    rt_flush_batch(g);
    g.bt = t;
  }
}
RT_FORCE_INLINE void rt_reserve(rt_sdl_t& g, int nv, int ni) {
  if (RT_UNLIKELY(g.vs_len + nv > rt_sdl_t::MAX_VERTS || g.is_len + ni > rt_sdl_t::MAX_INDICES)) {
    rt_flush_batch(g);
  }
}
RT_FORCE_INLINE SDL_FColor rt_fcolor(const rt_sdl_t& g, std::uint32_t c) {
  return SDL_FColor{g.u8f[(c >> 24) & 0xFF], g.u8f[(c >> 16) & 0xFF], g.u8f[(c >> 8) & 0xFF], g.u8f[c & 0xFF]};
}
RT_FORCE_INLINE int rt_segments(float r) {
  if (r <= 4.0f) return 12;
  if (r >= 1112.0f) return 200;
  return std::clamp(static_cast<int>(std::ceil(std::sqrt(r) * 6.0f)), 12, 200);
}
RT_FORCE_INLINE void rt_emit_fan_indices(rt_sdl_t& g, int base, int count) {
  const int ntris = count - 2;
  int* ip = g.is + g.is_len;
  for (int i = 1; i <= ntris; i++) {
    *ip++ = base;
    *ip++ = base + i;
    *ip++ = base + i + 1;
  }
  g.is_len += ntris * 3;
}
RT_FORCE_INLINE void rt_emit_quad_indices(rt_sdl_t& g, int base) {
  int* ip = g.is + g.is_len;
  ip[0] = base; ip[1] = base + 1; ip[2] = base + 2;
  ip[3] = base; ip[4] = base + 2; ip[5] = base + 3;
  g.is_len += 6;
}
RT_FORCE_INLINE void rt_emit_circle_sdl(rt_sdl_t& g, float cx, float cy, float r, std::uint32_t color) {
  if (RT_UNLIKELY(r <= 0.0f || cx + r < 0.0f || cx - r > g.sw || cy + r < 0.0f || cy - r > g.sh)) return;
  rt_use_tex(g, nullptr);
  const int n = rt_segments(r);
  rt_reserve(g, n, (n - 2) * 3);
  const rt_cs* tbl = g.trig.get_circle(n);
  const SDL_FColor col = rt_fcolor(g, color);
  const int base = g.vs_len;
  SDL_Vertex* vp = g.vs + base;
  for (int i = 0; i < n; i++) {
    vp[i].position.x = cx + r * tbl[i].c;
    vp[i].position.y = cy + r * tbl[i].s;
    vp[i].color = col;
    vp[i].tex_coord.x = 0.0f;
    vp[i].tex_coord.y = 0.0f;
  }
  g.vs_len = base + n;
  rt_emit_fan_indices(g, base, n);
}

RT_FORCE_INLINE void rt_emit_rect_sdl(rt_sdl_t& g, float fx, float fy, float fw, float fh, std::uint32_t color) {
  rt_reserve(g, 4, 6);
  const SDL_FColor col = rt_fcolor(g, color);
  const int base = g.vs_len;
  SDL_Vertex* vp = g.vs + base;
  vp[0] = {{fx, fy}, col, {0.0f, 0.0f}};
  vp[1] = {{fx + fw, fy}, col, {0.0f, 0.0f}};
  vp[2] = {{fx + fw, fy + fh}, col, {0.0f, 0.0f}};
  vp[3] = {{fx, fy + fh}, col, {0.0f, 0.0f}};
  g.vs_len = base + 4;
  rt_emit_quad_indices(g, base);
}
// ためた画素をかく。少なければふつうの四角として、多ければ 1 枚の絵として出す
RT_PART void rt_end_dots(rt_sdl_t& g) {
  if (g.scene) return rt_3d_show(g);
  const int n = g.dots;
  g.dots = 0;
  if (!g.px) {
    rt_use_tex(g, nullptr);
    for (int i = 0; i < n; i++) rt_emit_rect_sdl(g, static_cast<float>(g.list[i].x), static_cast<float>(g.list[i].y), 1.0f, 1.0f, g.list[i].color);
    return;
  }
  rt_flush_batch(g); // 画素より前にかいたもの
  rt_do_clear_if_needed(g);
  if (!g.dotTex) {
    g.dotTex = SDL_CreateTexture(g.ren, SDL_PIXELFORMAT_RGBA8888, SDL_TEXTUREACCESS_STREAMING, g.dotW, g.dotH);
    if (!g.dotTex) rt_sdl_die("画素用のテクスチャを作れません");
    SDL_SetTextureScaleMode(g.dotTex, SDL_SCALEMODE_NEAREST);
    SDL_SetTextureBlendMode(g.dotTex, g.penBlend); // かいていない画素は透明なので、下の絵が残る
  }
  const SDL_Rect up{0, g.dotY0, g.dotW, g.dotY1 - g.dotY0 + 1};
  SDL_UpdateTexture(g.dotTex, &up, g.pxBuf + static_cast<std::size_t>(g.dotY0) * g.dotW, g.dotW * 4);
  rt_ensure_pen_target(g);
  SDL_FRect r;
  SDL_RectToFRect(&up, &r);
  SDL_RenderTexture(g.ren, g.dotTex, &r, &r);
  rt_drop_dots(g);
}
// list がいっぱいになったので、px に書く形に切りかえる
RT_PART void rt_dots_to_px(rt_sdl_t& g) {
  const bool scene = g.scene;
  if (scene) rt_3d_show(g); // 3D の上に点をかく
  if (!g.pxBuf) {
    g.dotW = static_cast<int>(g.sw);
    g.dotH = static_cast<int>(g.sh);
    g.pxBuf = static_cast<std::uint32_t*>(std::calloc(static_cast<std::size_t>(g.dotW) * g.dotH, 4));
    if (!g.pxBuf) rt_sdl_die("画素の置き場を確保できません");
  }
  g.px = g.pxBuf;
  g.dotY0 = g.dotH;
  g.dotY1 = -1;
  for (int i = 0; i < g.dots; i++) {
    const auto& d = g.list[i];
    g.px[static_cast<std::size_t>(d.y) * g.dotW + d.x] = d.color;
    g.dotY0 = std::min(g.dotY0, d.y);
    g.dotY1 = std::max(g.dotY1, d.y);
  }
  if (scene) g.dots = 1;
}
RT_FORCE_INLINE void rt_add_dot(rt_sdl_t& g, int x, int y, std::uint32_t color) {
  if (!g.px) {
    if (g.dots < rt_sdl_t::MAX_DOTS) { g.list[g.dots++] = {x, y, color}; return; }
    rt_dots_to_px(g);
  }
  g.px[static_cast<std::size_t>(y) * g.dotW + x] = color;
  if (y < g.dotY0) g.dotY0 = y;
  if (y > g.dotY1) g.dotY1 = y;
}

// ペン面を作る (大きさを変えるときは作り直す。かいたものは消える)
RT_PART void rt_make_pen(rt_sdl_t& g, int w, int h) {
  if (g.pen) SDL_DestroyTexture(g.pen);
  g.pen = SDL_CreateTexture(g.ren, SDL_PIXELFORMAT_RGBA8888, SDL_TEXTUREACCESS_TARGET, w, h);
  if (!g.pen) rt_sdl_die("ペン面を作れません");
  // 画面へ重ねるときはプリマルチプライドとして扱う
  SDL_SetTextureBlendMode(g.pen, SDL_BLENDMODE_BLEND_PREMULTIPLIED);
  g.sw = static_cast<float>(w);
  g.sh = static_cast<float>(h);
}
// ウィンドウの中で、絵を出す場所。全画面などで大きさが違うときは、割合を保って真ん中に広げる
RT_PART SDL_FRect rt_fit_rect(float ww, float wh, float w, float h) {
  const float s = std::min(ww / w, wh / h);
  return SDL_FRect{(ww - w * s) / 2, (wh - h * s) / 2, w * s, h * s};
}
RT_PART void rt_backend_resize(int w, int h) {
  if (rt_closed) return;
  auto& g = rt_g();
  rt_drop_dots(g); // まだ塗っていない分は、前の画面のものなので捨てる
  std::free(g.pxBuf);
  g.pxBuf = nullptr;
  if (g.dotTex) SDL_DestroyTexture(g.dotTex);
  g.dotTex = nullptr;
  g.vs_len = 0;
  g.is_len = 0;
  SDL_SetRenderTarget(g.ren, nullptr);
  g.targetIsPen = false;
  rt_make_pen(g, w, h);
  g.needClear = true;
  rt_do_clear_if_needed(g);
  SDL_SetWindowSize(g.win, w, h);
  SDL_SetWindowPosition(g.win, SDL_WINDOWPOS_CENTERED, SDL_WINDOWPOS_CENTERED);
}
RT_PART void rt_backend_title(const std::string& s) { SDL_SetWindowTitle(rt_g().win, s.c_str()); }
RT_PART void rt_backend_fullscreen(bool on) { SDL_SetWindowFullscreen(rt_g().win, on); }

RT_PART void rt_backend_init(int w, int h) {
  auto& g = rt_g();
  for (int i = 0; i < 256; i++) g.u8f[i] = static_cast<float>(i) * (1.0f / 255.0f);
  const char* turbo = std::getenv("CLATCH_TURBO");
  if (!turbo) turbo = std::getenv("BLOCKLAB_TURBO"); // 前の名前でも効く
  g.uncapped = (turbo && turbo[0] == '1' && turbo[1] == '\0');
  if (!SDL_Init(SDL_INIT_VIDEO)) rt_sdl_die("初期化に失敗しました");
  // 最初の絵ができるまでは隠しておく (main の最初で大きさを変えても、ちらつかない)
  if (!SDL_CreateWindowAndRenderer("CLatch", w, h, SDL_WINDOW_HIDDEN, &g.win, &g.ren)) rt_sdl_die("ウィンドウを作れません");
  rt_make_pen(g, w, h);
  // ペン面へ描くときの混ぜ方: 色 = src*a + dst*(1-a) / 透明度 = a + dst*(1-a)
  g.penBlend = SDL_ComposeCustomBlendMode(SDL_BLENDFACTOR_SRC_ALPHA, SDL_BLENDFACTOR_ONE_MINUS_SRC_ALPHA,
                                          SDL_BLENDOPERATION_ADD, SDL_BLENDFACTOR_ONE,
                                          SDL_BLENDFACTOR_ONE_MINUS_SRC_ALPHA, SDL_BLENDOPERATION_ADD);
  g.vs = static_cast<SDL_Vertex*>(std::malloc(sizeof(SDL_Vertex) * rt_sdl_t::MAX_VERTS));
  g.is = static_cast<int*>(std::malloc(sizeof(int) * rt_sdl_t::MAX_INDICES));
  if (!g.vs || !g.is) rt_sdl_die("頂点バッファを確保できません");
  g.vs_len = 0;
  g.is_len = 0;
  g.bt = nullptr;
  g.targetIsPen = false;
  g.blendIsPen = false;
  g.needClear = true;
  rt_do_clear_if_needed(g);
  SDL_SetRenderTarget(g.ren, nullptr);
  g.targetIsPen = false;
  g.next = SDL_GetTicksNS();
}

#ifdef RT_COSTUMES
RT_PART void rt_backend_costume_loaded(rt_costume_t& c) {
  auto& g = rt_g();
  SDL_Texture* t = SDL_CreateTexture(g.ren, SDL_PIXELFORMAT_RGBA32, SDL_TEXTUREACCESS_STATIC, c.img.w, c.img.h);
  if (!t) rt_sdl_die("コスチュームのテクスチャを作れません");
  SDL_UpdateTexture(t, nullptr, c.img.rgba.data(), c.img.w * 4);
  SDL_SetTextureScaleMode(t, SDL_SCALEMODE_LINEAR); // 拡大・回転をなめらかに
  SDL_SetTextureBlendMode(t, g.penBlend);           // ペン面へ描くときの混ぜ方 (図形と同じ)
  c.tex = t;
}
#endif

RT_PART void rt_backend_flush() {
  auto& g = rt_g();
  rt_flush_batch(g);
  if (g.targetIsPen) {
    SDL_SetRenderTarget(g.ren, nullptr);
    g.targetIsPen = false;
  }
}

// ここまでにかいたものを、画面へ出す
RT_PART void rt_backend_show() {
  auto& g = rt_g();
  if (g.targetIsPen) {
    SDL_SetRenderTarget(g.ren, nullptr);
    g.targetIsPen = false;
  }
  if (g.blendIsPen) {
    SDL_SetRenderDrawBlendMode(g.ren, SDL_BLENDMODE_NONE);
    g.blendIsPen = false;
  }
  if (RT_UNLIKELY(!g.shown)) {
    SDL_ShowWindow(g.win);
    g.shown = true;
  }
  int ow = 0, oh = 0;
  SDL_GetCurrentRenderOutputSize(g.ren, &ow, &oh);
  if (RT_LIKELY(ow == static_cast<int>(g.sw) && oh == static_cast<int>(g.sh)) || ow <= 0 || oh <= 0) {
    SDL_SetRenderDrawColor(g.ren, 255, 255, 255, 255);
    SDL_RenderClear(g.ren);
    SDL_RenderTexture(g.ren, g.pen, nullptr, nullptr);
  } else { // 全画面など: 余った所は黒
    const SDL_FRect r = rt_fit_rect(static_cast<float>(ow), static_cast<float>(oh), g.sw, g.sh);
    SDL_SetRenderDrawBlendMode(g.ren, SDL_BLENDMODE_NONE);
    SDL_SetRenderDrawColor(g.ren, 0, 0, 0, 255);
    SDL_RenderClear(g.ren);
    SDL_SetRenderDrawColor(g.ren, 255, 255, 255, 255);
    SDL_RenderFillRect(g.ren, &r);
    SDL_RenderTexture(g.ren, g.pen, nullptr, &r);
  }
  SDL_RenderPresent(g.ren);
}
RT_PART void rt_backend_fps(int fps) { rt_g().step = fps > 0 ? 1000000000ull / static_cast<std::uint64_t>(fps) : 0; }
// 画面へ出し、決めた速さ (ふつうは 1 秒 60 回) になるよう待つ (CLATCH_TURBO=1 で上限解除)
RT_PART void rt_backend_present() {
  rt_backend_show();
  auto& g = rt_g();
  if (g.uncapped || !g.step) return;
  g.next += g.step;
  const std::uint64_t now = SDL_GetTicksNS();
  if (g.next > now) SDL_DelayPrecise(g.next - now);
  else if (now - g.next > 100000000ull) g.next = now; // 大きく遅れたら追いつこうとしない
}
RT_PART void rt_backend_poll() {
  auto& g = rt_g();
  std::fill(std::begin(g.keyDown), std::end(g.keyDown), false);
  std::fill(std::begin(g.keyUp), std::end(g.keyUp), false);
  std::fill(std::begin(g.btnDown), std::end(g.btnDown), false);
  std::fill(std::begin(g.btnUp), std::end(g.btnUp), false);
  g.wheel = 0;
  SDL_Event e;
  while (SDL_PollEvent(&e)) {
    switch (e.type) {
      case SDL_EVENT_QUIT: rt_st().quit = true; break;
#ifdef RT_WATCH
      case SDL_EVENT_KEY_DOWN: if (e.key.key == SDLK_F8) { rt_w_mode = 1; break; } // ゲームの窓でも、F8 で止められる
        if (!e.key.repeat) g.keyDown[e.key.scancode] = true; break;
#else
      case SDL_EVENT_KEY_DOWN: if (!e.key.repeat) g.keyDown[e.key.scancode] = true; break; // 押しっぱなしの繰り返しは数えない
#endif
      case SDL_EVENT_KEY_UP: g.keyUp[e.key.scancode] = true; break;
      case SDL_EVENT_MOUSE_BUTTON_DOWN: if (e.button.button < 8) g.btnDown[e.button.button] = true; break;
      case SDL_EVENT_MOUSE_BUTTON_UP: if (e.button.button < 8) g.btnUp[e.button.button] = true; break;
      case SDL_EVENT_MOUSE_WHEEL: g.wheel += e.wheel.y; break;
      default: break;
    }
  }
}
RT_PART void rt_backend_shutdown() {
  auto& g = rt_g();
#ifdef RT_SOUNDS
  rt_sound_shutdown();
#endif
  // vs と is は、わざと片付けない。このあとに動くグローバル変数のデストラクタが、図形をかくことがある (どこにも出ない)
  if (g.pxTex) SDL_DestroyTexture(g.pxTex);
  if (g.dotTex) SDL_DestroyTexture(g.dotTex);
  g.dotTex = nullptr;
  if (g.pen) SDL_DestroyTexture(g.pen);
  if (g.ren) SDL_DestroyRenderer(g.ren);
  if (g.win) SDL_DestroyWindow(g.win);
  g.pxTex = nullptr; g.pen = nullptr; g.ren = nullptr; g.win = nullptr; g.bt = nullptr;
  g.vs_len = 0; g.is_len = 0;
  rt_closed = true;
  SDL_Quit();
}
RT_PART bool rt_backend_is_open() { return !rt_st().quit; }
RT_PART int rt_scancode(const std::string& name) {
  auto& g = rt_g();
  auto it = g.keys.find(name);
  if (it == g.keys.end()) it = g.keys.emplace(name, static_cast<int>(SDL_GetScancodeFromName(name.c_str()))).first;
  return it->second;
}
// 戻り値: 1=押している 0=押していない -1=未知のキー名
RT_PART int rt_backend_key(const std::string& name) {
  const int c = rt_scancode(name);
  if (c == static_cast<int>(SDL_SCANCODE_UNKNOWN)) return -1;
  return SDL_GetKeyboardState(nullptr)[c] ? 1 : 0;
}
RT_PART int rt_backend_key_edge(const std::string& name, bool down) {
  const int c = rt_scancode(name);
  if (c == static_cast<int>(SDL_SCANCODE_UNKNOWN)) return -1;
  return (down ? rt_g().keyDown : rt_g().keyUp)[c] ? 1 : 0;
}
RT_PART int rt_backend_mouse_edge(const std::string& name, bool down) {
  const int b = name == "left" ? SDL_BUTTON_LEFT : name == "right" ? SDL_BUTTON_RIGHT : name == "middle" ? SDL_BUTTON_MIDDLE : -1;
  return b < 0 ? -1 : (down ? rt_g().btnDown : rt_g().btnUp)[b] ? 1 : 0;
}
RT_PART double rt_backend_wheel() { return rt_g().wheel; }
RT_PART double rt_backend_mouse(bool wantX) {
  float x = 0, y = 0;
  SDL_GetMouseState(&x, &y);
  // ウィンドウの場所から、絵の中の場所に直す (全画面では絵が拡大されている)
  int ww = 0, wh = 0;
  SDL_GetWindowSize(rt_g().win, &ww, &wh);
  const float w = rt_g().sw, h = rt_g().sh;
  if (ww > 0 && wh > 0 && (ww != static_cast<int>(w) || wh != static_cast<int>(h))) {
    const SDL_FRect r = rt_fit_rect(static_cast<float>(ww), static_cast<float>(wh), w, h);
    x = (x - r.x) * w / r.w;
    y = (y - r.y) * h / r.h;
  }
  return wantX ? x : y;
}
RT_PART int rt_backend_mouse_held(const std::string& name) {
  float x, y;
  const SDL_MouseButtonFlags f = SDL_GetMouseState(&x, &y);
  if (name == "left") return (f & SDL_BUTTON_LMASK) ? 1 : 0;
  if (name == "right") return (f & SDL_BUTTON_RMASK) ? 1 : 0;
  if (name == "middle") return (f & SDL_BUTTON_MMASK) ? 1 : 0;
  return -1;
}

// =====================================================================
//  共通ステージAPI (SDL3: キューを使わず頂点バッファへ直接出力)
// =====================================================================
RT_PART void rt_stage_enable(int w, int h) {
  auto& s = rt_st();
  s.enabled = true;
  s.w = w;
  s.h = h;
  rt_backend_init(w, h);
}
RT_PART void rt_stage_begin_frame() {
  if (rt_st().enabled) rt_backend_poll();
}
RT_PART void rt_stage_end_frame() {
  if (!rt_st().enabled) return;
  rt_backend_flush();
  rt_backend_present();
}
RT_PART bool rt_stage_open() { return rt_st().enabled && rt_backend_is_open(); }
RT_PART void rt_stage_shutdown() {
  if (rt_st().enabled) rt_backend_shutdown();
}

RT_FORCE_INLINE void rt_size(double v, const char* bid) {
  if (RT_UNLIKELY(v < 0)) rt_fail("半径・幅・高さ・太さは 0 以上にしてください", bid);
}
RT_FORCE_INLINE std::uint32_t rt_rgba(rt_int r, rt_int g, rt_int b, rt_int a, const char* bid) {
  if (RT_UNLIKELY(r < 0 || r > 255 || g < 0 || g > 255 || b < 0 || b > 255 || a < 0 || a > 255))
    rt_fail("色の成分 (r, g, b, a) は 0〜255 の int です", bid);
  return static_cast<std::uint32_t>((r << 24) | (g << 16) | (b << 8) | a);
}
// 色合い (度)・あざやかさ・明るさ (0〜100) から色を作る
RT_PART std::uint32_t rt_hsv(double h, double s, double v, const char* bid) {
  if (!(s >= 0 && s <= 100 && v >= 0 && v <= 100)) rt_fail("あざやかさと明るさは 0〜100 です", bid);
  if (!std::isfinite(h)) rt_fail("色合いが数ではありません", bid);
  h = std::fmod(h, 360.0);
  if (h < 0) h += 360.0;
  s /= 100; v /= 100;
  const auto f = [&](double n) { const double k = std::fmod(n + h / 60, 6.0); return static_cast<std::uint32_t>(std::lround(255 * (v - v * s * std::clamp(std::min(k, 4 - k), 0.0, 1.0)))); };
  return (f(5) << 24) | (f(3) << 16) | (f(1) << 8) | 255u;
}
RT_DRAW void rt_clear_all(const char*) {
  auto& g = rt_g();
  if (g.dots) rt_drop_dots(g);
  g.vs_len = 0;
  g.is_len = 0;
  g.needClear = true;
}
RT_PART void rt_clear_rect(double x, double y, double w, double h, const char* bid) {
  rt_size(w, bid); rt_size(h, bid);
  if (RT_UNLIKELY(rt_closed)) return;
  auto& g = rt_g();
  const float fx = static_cast<float>(x), fy = static_cast<float>(y);
  const float fw = static_cast<float>(w), fh = static_cast<float>(h);
  if (RT_UNLIKELY(fw <= 0.0f || fh <= 0.0f || fx + fw < 0.0f || fx > g.sw || fy + fh < 0.0f || fy > g.sh)) return;
  rt_flush_batch(g);
  rt_ensure_pen_target(g);
  if (g.blendIsPen) {
    SDL_SetRenderDrawBlendMode(g.ren, SDL_BLENDMODE_NONE);
    g.blendIsPen = false;
  }
  SDL_SetRenderDrawColor(g.ren, 0, 0, 0, 0);
  SDL_FRect r{fx, fy, fw, fh};
  SDL_RenderFillRect(g.ren, &r);
}
RT_DRAW void rt_fill_circle(double x, double y, double r, std::uint32_t color, const char* bid) {
  rt_size(r, bid);
  if (RT_UNLIKELY((color & 0xFF) == 0)) return;
  rt_emit_circle_sdl(rt_g(), static_cast<float>(x), static_cast<float>(y), static_cast<float>(r), color);
}
RT_DRAW void rt_fill_rect(double x, double y, double w, double h, std::uint32_t color, const char* bid) {
  rt_size(w, bid); rt_size(h, bid);
  if (RT_UNLIKELY((color & 0xFF) == 0)) return;
  auto& g = rt_g();
  const float fx = static_cast<float>(x), fy = static_cast<float>(y);
  const float fw = static_cast<float>(w), fh = static_cast<float>(h);
  if (RT_UNLIKELY(fw <= 0.0f || fh <= 0.0f || fx + fw < 0.0f || fx > g.sw || fy + fh < 0.0f || fy > g.sh)) return;
  if (fw == 1.0f && fh == 1.0f && (color & 0xFF) == 0xFF && fx >= 0.0f && fy >= 0.0f && fx < g.sw && fy < g.sh) {
    const int ix = static_cast<int>(fx), iy = static_cast<int>(fy);
    if (static_cast<float>(ix) == fx && static_cast<float>(iy) == fy) { rt_add_dot(g, ix, iy, color); return; }
  }
  rt_use_tex(g, nullptr);
  rt_emit_rect_sdl(g, fx, fy, fw, fh, color);
}
RT_DRAW void rt_fill_triangle(double x1, double y1, double x2, double y2, double x3, double y3, std::uint32_t color, const char*) {
  if (RT_UNLIKELY((color & 0xFF) == 0)) return;
  auto& g = rt_g();
  const float fx1 = static_cast<float>(x1), fy1 = static_cast<float>(y1);
  const float fx2 = static_cast<float>(x2), fy2 = static_cast<float>(y2);
  const float fx3 = static_cast<float>(x3), fy3 = static_cast<float>(y3);
  if (RT_UNLIKELY(std::max({fx1, fx2, fx3}) < 0.0f || std::min({fx1, fx2, fx3}) > g.sw ||
                  std::max({fy1, fy2, fy3}) < 0.0f || std::min({fy1, fy2, fy3}) > g.sh)) return;
  rt_use_tex(g, nullptr);
  rt_reserve(g, 3, 3);
  const SDL_FColor col = rt_fcolor(g, color);
  const int base = g.vs_len;
  SDL_Vertex* vp = g.vs + base;
  vp[0] = {{fx1, fy1}, col, {0.0f, 0.0f}};
  vp[1] = {{fx2, fy2}, col, {0.0f, 0.0f}};
  vp[2] = {{fx3, fy3}, col, {0.0f, 0.0f}};
  g.vs_len = base + 3;
  int* ip = g.is + g.is_len;
  ip[0] = base; ip[1] = base + 1; ip[2] = base + 2;
  g.is_len += 3;
}
RT_DRAW void rt_draw_line(double x1, double y1, double x2, double y2, double width, std::uint32_t color, const char* bid) {
  rt_size(width, bid);
  if (RT_UNLIKELY((color & 0xFF) == 0)) return;
  const float hw = static_cast<float>(width * 0.5);
  if (RT_UNLIKELY(hw <= 0.0f)) return;
  auto& g = rt_g();
  const float fx1 = static_cast<float>(x1), fy1 = static_cast<float>(y1);
  const float fx2 = static_cast<float>(x2), fy2 = static_cast<float>(y2);
  if (RT_UNLIKELY(std::max(fx1, fx2) + hw < 0.0f || std::min(fx1, fx2) - hw > g.sw ||
                  std::max(fy1, fy2) + hw < 0.0f || std::min(fy1, fy2) - hw > g.sh)) return;
  const float dx = fx2 - fx1, dy = fy2 - fy1;
  const float len2 = dx * dx + dy * dy;
  if (RT_UNLIKELY(len2 <= 1e-12f)) {
    rt_emit_circle_sdl(g, fx1, fy1, hw, color);
    return;
  }
  const float inv = 1.0f / std::sqrt(len2);
  const float ux = dx * inv, uy = dy * inv;
  rt_use_tex(g, nullptr);
  // 極細線 (太さ 1.2px 以下) は四角形 4 頂点で代用
  if (hw <= 0.6f) {
    rt_reserve(g, 4, 6);
    const SDL_FColor col = rt_fcolor(g, color);
    const float ex = ux * hw, ey = uy * hw;
    const float nx = -ey, ny = ex;
    const int base = g.vs_len;
    SDL_Vertex* vp = g.vs + base;
    vp[0] = {{fx1 - ex + nx, fy1 - ey + ny}, col, {0.0f, 0.0f}};
    vp[1] = {{fx2 + ex + nx, fy2 + ey + ny}, col, {0.0f, 0.0f}};
    vp[2] = {{fx2 + ex - nx, fy2 + ey - ny}, col, {0.0f, 0.0f}};
    vp[3] = {{fx1 - ex - nx, fy1 - ey - ny}, col, {0.0f, 0.0f}};
    g.vs_len = base + 4;
    rt_emit_quad_indices(g, base);
    return;
  }
  const int s = hw <= 2.0f ? 3 : std::max(6, rt_segments(hw) / 2);
  const int nverts = (s + 1) * 2;
  rt_reserve(g, nverts, (nverts - 2) * 3);
  const rt_cs* tbl = g.trig.get_semi(s);
  const SDL_FColor col = rt_fcolor(g, color);
  const int base = g.vs_len;
  SDL_Vertex* vp = g.vs + base;
  const float hux = hw * ux, huy = hw * uy;
  for (int i = 0; i <= s; i++) {
    const float ct = tbl[i].c, st = tbl[i].s;
    vp[i] = {{fx2 + hux * ct - huy * st, fy2 + huy * ct + hux * st}, col, {0.0f, 0.0f}};
  }
  for (int i = 0; i <= s; i++) {
    const float ct = tbl[i].c, st = tbl[i].s;
    vp[s + 1 + i] = {{fx1 - hux * ct + huy * st, fy1 - huy * ct - hux * st}, col, {0.0f, 0.0f}};
  }
  g.vs_len = base + nverts;
  rt_emit_fan_indices(g, base, nverts);
}
// 4 つの角で四角をかく
RT_PART void rt_emit_corners(rt_sdl_t& g, const float (&p)[8], std::uint32_t color) {
  rt_use_tex(g, nullptr);
  rt_reserve(g, 4, 6);
  const SDL_FColor col = rt_fcolor(g, color);
  for (int i = 0; i < 4; i++) g.vs[g.vs_len + i] = {{p[i * 2], p[i * 2 + 1]}, col, {0.0f, 0.0f}};
  rt_emit_quad_indices(g, g.vs_len);
  g.vs_len += 4;
}
RT_PART void rt_draw_circle(double x, double y, double r, double width, std::uint32_t color, const char* bid) {
  rt_size(r, bid); rt_size(width, bid);
  if ((color & 0xFF) == 0 || width == 0) return;
  auto& g = rt_g();
  const float cx = static_cast<float>(x), cy = static_cast<float>(y), out = static_cast<float>(r + width / 2), in = static_cast<float>(r - width / 2);
  if (in <= 0.0f) { rt_emit_circle_sdl(g, cx, cy, out, color); return; }
  if (cx + out < 0.0f || cx - out > g.sw || cy + out < 0.0f || cy - out > g.sh) return;
  rt_use_tex(g, nullptr);
  const int n = rt_segments(out);
  rt_reserve(g, n * 2, n * 6);
  const rt_cs* tbl = g.trig.get_circle(n);
  const SDL_FColor col = rt_fcolor(g, color);
  const int base = g.vs_len;
  int* ip = g.is + g.is_len;
  for (int i = 0; i < n; i++) {
    g.vs[base + i * 2] = {{cx + out * tbl[i].c, cy + out * tbl[i].s}, col, {0.0f, 0.0f}};
    g.vs[base + i * 2 + 1] = {{cx + in * tbl[i].c, cy + in * tbl[i].s}, col, {0.0f, 0.0f}};
    const int a = base + i * 2, b = base + (i + 1) % n * 2;
    *ip++ = a; *ip++ = b; *ip++ = b + 1;
    *ip++ = a; *ip++ = b + 1; *ip++ = a + 1;
  }
  g.vs_len = base + n * 2;
  g.is_len += n * 6;
}
RT_PART void rt_draw_rect(double x, double y, double w, double h, double t, std::uint32_t color, const char* bid) {
  rt_size(w, bid); rt_size(h, bid); rt_size(t, bid);
  if (t * 2 >= w || t * 2 >= h) { rt_fill_rect(x, y, w, h, color, bid); return; } // 線が太くて、中が残らない
  if (t == 0) return;
  rt_fill_rect(x, y, w, t, color, bid); // 半透明でも濃くならないように、重ねない
  rt_fill_rect(x, y + h - t, w, t, color, bid);
  rt_fill_rect(x, y + t, t, h - t * 2, color, bid);
  rt_fill_rect(x + w - t, y + t, t, h - t * 2, color, bid);
}
RT_PART void rt_fill_ellipse(double x, double y, double w, double h, std::uint32_t color, const char* bid) {
  rt_size(w, bid); rt_size(h, bid);
  if ((color & 0xFF) == 0) return;
  auto& g = rt_g();
  const float cx = static_cast<float>(x), cy = static_cast<float>(y), rx = static_cast<float>(w / 2), ry = static_cast<float>(h / 2);
  if (rx <= 0.0f || ry <= 0.0f || cx + rx < 0.0f || cx - rx > g.sw || cy + ry < 0.0f || cy - ry > g.sh) return;
  rt_use_tex(g, nullptr);
  const int n = rt_segments(std::max(rx, ry));
  rt_reserve(g, n, (n - 2) * 3);
  const rt_cs* tbl = g.trig.get_circle(n);
  const SDL_FColor col = rt_fcolor(g, color);
  const int base = g.vs_len;
  for (int i = 0; i < n; i++) g.vs[base + i] = {{cx + rx * tbl[i].c, cy + ry * tbl[i].s}, col, {0.0f, 0.0f}};
  g.vs_len = base + n;
  rt_emit_fan_indices(g, base, n);
}
RT_PART void rt_fill_rect_rad(double x, double y, double w, double h, double angle, std::uint32_t color, const char* bid) {
  rt_size(w, bid); rt_size(h, bid);
  if ((color & 0xFF) == 0 || w == 0 || h == 0) return;
  auto& g = rt_g();
  const double c = std::cos(angle), s = std::sin(angle), far = std::hypot(w, h) / 2;
  if (!(x + far >= 0 && x - far <= g.sw && y + far >= 0 && y - far <= g.sh)) return;
  float p[8];
  const double cx[4] = {-w / 2, w / 2, w / 2, -w / 2}, cy[4] = {-h / 2, -h / 2, h / 2, h / 2};
  for (int i = 0; i < 4; i++) { p[i * 2] = static_cast<float>(x + cx[i] * c - cy[i] * s); p[i * 2 + 1] = static_cast<float>(y + cx[i] * s + cy[i] * c); }
  rt_emit_corners(g, p, color);
}
// 互換性外し高速パス: CPU でのプリマルチプライド変換ループを完全に廃止し、
// SDL_UpdateTexture へ生 RGBA8888 をそのまま 1 パスで渡す。
// (不透明画素 0xRRGGBBFF と完全透明 0x00000000 は従来と同一の見た目)
RT_PART void rt_put_pixels_impl(rt_int x, rt_int y, rt_int w, rt_int h, const rt_list<std::uint32_t>& px, const char* bid) {
  if (RT_UNLIKELY(w < 0 || h < 0)) rt_fail("幅と高さは 0 以上にしてください", bid);
  if (RT_UNLIKELY(static_cast<rt_int>(px.size()) != w * h)) {
    char buf[128];
    std::snprintf(buf, sizeof buf, "リストの長さが画素数と合いません: 必要 %lld / 渡された %llu", static_cast<long long>(w * h),
                  static_cast<unsigned long long>(px.size()));
    rt_fail(buf, bid);
  }
  if (RT_UNLIKELY(rt_closed)) return;
  auto& g = rt_g();
  const int iw = static_cast<int>(w), ih = static_cast<int>(h);
  const float fx = static_cast<float>(x), fy = static_cast<float>(y);
  if (RT_UNLIKELY(iw <= 0 || ih <= 0 || fx + iw < 0.0f || fx > g.sw || fy + ih < 0.0f || fy > g.sh)) return;
  rt_flush_batch(g);
  if (RT_UNLIKELY(!g.pxTex || g.pxW < iw || g.pxH < ih)) {
    if (g.pxTex) SDL_DestroyTexture(g.pxTex);
    g.pxW = std::max(iw, g.pxW);
    g.pxH = std::max(ih, g.pxH);
    g.pxTex = SDL_CreateTexture(g.ren, SDL_PIXELFORMAT_RGBA8888, SDL_TEXTUREACCESS_STREAMING, g.pxW, g.pxH);
    if (!g.pxTex) rt_sdl_die("画素用のテクスチャを作れません");
    SDL_SetTextureScaleMode(g.pxTex, SDL_SCALEMODE_NEAREST);
    SDL_SetTextureBlendMode(g.pxTex, SDL_BLENDMODE_NONE);
  }
  const SDL_Rect upRect{0, 0, iw, ih};
  SDL_UpdateTexture(g.pxTex, &upRect, px.data(), iw * 4);
  rt_ensure_pen_target(g);
  if (g.blendIsPen) {
    SDL_SetRenderDrawBlendMode(g.ren, SDL_BLENDMODE_NONE);
    g.blendIsPen = false;
  }
  SDL_FRect srcrect{0.0f, 0.0f, static_cast<float>(iw), static_cast<float>(ih)};
  SDL_FRect dstrect{fx, fy, static_cast<float>(iw), static_cast<float>(ih)};
  SDL_RenderTexture(g.ren, g.pxTex, &srcrect, &dstrect);
}
RT_PART void rt_put_pixels(const rt_list<std::uint32_t>& px, const char* bid) {
  rt_put_pixels_impl(0, 0, rt_st().w, rt_st().h, px, bid);
}
RT_PART void rt_put_pixels_rect(rt_int x, rt_int y, rt_int w, rt_int h, const rt_list<std::uint32_t>& px, const char* bid) {
  rt_put_pixels_impl(x, y, w, h, px, bid);
}
RT_PART rt_int rt_stage_width(const char*) { return rt_st().w; }
RT_PART rt_int rt_stage_height(const char*) { return rt_st().h; }
#ifdef RT_COSTUMES
RT_PART void rt_stamp_idx(rt_int i, double x, double y, double scale, double angle, const char* bid) {
  if (RT_UNLIKELY(rt_closed)) return;
  if (RT_UNLIKELY(i < 0 || i >= static_cast<rt_int>(rt_costumes().size()))) {
    char buf[96];
    std::snprintf(buf, sizeof buf, "コスチュームの番号 %lld は範囲外です (0〜%llu)", static_cast<long long>(i),
                  static_cast<unsigned long long>(rt_costumes().size()) - 1);
    rt_fail(buf, bid);
  }
  if (RT_UNLIKELY(scale == 0.0)) return;
  auto& g = rt_g();
  const rt_costume_t& co = rt_costumes()[static_cast<std::size_t>(i)];
  rt_use_tex(g, static_cast<SDL_Texture*>(co.tex));
  rt_reserve(g, 4, 6);
  const float cw = static_cast<float>(co.img.w), ch = static_cast<float>(co.img.h);
  const float rx = static_cast<float>(co.rx), ry = static_cast<float>(co.ry);
  const float sc = static_cast<float>(scale);
  const float cs = std::cos(static_cast<float>(angle)), sn = std::sin(static_cast<float>(angle));
  const float fx = static_cast<float>(x), fy = static_cast<float>(y);
  const float cx[4] = {0.0f, cw, cw, 0.0f}, cy[4] = {0.0f, 0.0f, ch, ch};
  constexpr SDL_FColor white{1.0f, 1.0f, 1.0f, 1.0f};
  const int base = g.vs_len;
  SDL_Vertex* vp = g.vs + base;
  for (int k = 0; k < 4; k++) {
    const float lx = (cx[k] - rx) * sc, ly = (cy[k] - ry) * sc;
    vp[k] = {{fx + lx * cs - ly * sn, fy + lx * sn + ly * cs},
             white,
             {k == 1 || k == 2 ? 1.0f : 0.0f, k >= 2 ? 1.0f : 0.0f}};
  }
  g.vs_len = base + 4;
  rt_emit_quad_indices(g, base);
}
RT_PART rt_int rt_costume_find(const rt_str& name, const char* bid) {
  const std::string n = rt_utf8(name);
  for (std::size_t i = 0; i < rt_costumes().size(); i++)
    if (rt_costumes()[i].name == n) return static_cast<rt_int>(i);
  rt_fail(("コスチュームが見つかりません: " + n).c_str(), bid);
}
RT_PART void rt_stamp(const rt_str& n, double x, double y, const char* bid) { rt_stamp_idx(rt_costume_find(n, bid), x, y, 1.0, 0.0, bid); }
RT_PART void rt_stamp_rad(const rt_str& n, double x, double y, double scale, double angle, const char* bid) {
  rt_stamp_idx(rt_costume_find(n, bid), x, y, scale, angle, bid);
}
RT_PART void rt_stamp_i(rt_int i, double x, double y, const char* bid) { rt_stamp_idx(i, x, y, 1.0, 0.0, bid); }
RT_PART void rt_stamp_i_rad(rt_int i, double x, double y, double scale, double angle, const char* bid) { rt_stamp_idx(i, x, y, scale, angle, bid); }
#endif

#ifdef RT_TEXT
#include "rt_text.hpp"
#endif

#else
// =====================================================================
//  確認用バックエンド: ウィンドウなし。溜めた命令をフレームごとに文字で出す。
// =====================================================================
enum rt_cmd_kind { RT_CLEAR_ALL, RT_CLEAR_RECT, RT_CIRCLE, RT_RECT, RT_TRI, RT_RING, RT_FRAME, RT_ELLIPSE, RT_RECT_RAD, RT_LINE, RT_PIXELS, RT_STAMP, RT_GLYPHS, RT_SHAPE3 };
struct rt_stage_t::cmd_t {
  rt_cmd_kind kind = RT_CLEAR_ALL;
  std::uint32_t color = 0; // 0xRRGGBBAA
  double v[6] = {0, 0, 0, 0, 0, 0};
  std::string text;
  std::size_t px_off = 0;
  std::size_t px_len = 0;
};
RT_PART std::vector<rt_stage_t::cmd_t>& rt_hl_q() {
  static std::vector<rt_stage_t::cmd_t> q;
  return q;
}
RT_PART std::string rt_fmt(double v) {
  char buf[64];
  auto r = std::to_chars(buf, buf + sizeof buf, v);
  return std::string(buf, r.ptr);
}
#ifdef RT_COSTUMES
// 確認用: 読み込めた画像の寸法と、画素 (R<<24|G<<16|B<<8|A) の FNV-1a ハッシュを出す
RT_PART void rt_backend_costume_loaded(rt_costume_t& c) {
  std::uint32_t hsh = 2166136261u;
  for (std::size_t i = 0; i + 3 < c.img.rgba.size(); i += 4) {
    const std::uint32_t p = (static_cast<std::uint32_t>(c.img.rgba[i]) << 24) | (static_cast<std::uint32_t>(c.img.rgba[i + 1]) << 16) |
                            (static_cast<std::uint32_t>(c.img.rgba[i + 2]) << 8) | c.img.rgba[i + 3];
    hsh ^= p;
    hsh *= 16777619u;
  }
  char buf[48];
  std::snprintf(buf, sizeof buf, " %dx%d hash=%08X", c.img.w, c.img.h, static_cast<unsigned>(hsh));
  rt_out("costume " + c.name + buf);
}
#endif
RT_PART void rt_backend_init(int, int) {}
RT_PART void rt_backend_resize(int w, int h) { rt_out("window_size " + std::to_string(w) + " " + std::to_string(h)); }
RT_PART void rt_backend_title(const std::string& s) { rt_out("window_title " + s); }
RT_PART void rt_backend_fps(int fps) { rt_out("fps " + std::to_string(fps)); }
RT_PART void rt_backend_fullscreen(bool on) { rt_out(on ? "fullscreen on" : "fullscreen off"); }
RT_PART void rt_backend_flush() {
  auto& s = rt_st();
  auto& q = rt_hl_q();
  static const char* names[] = {"clear_all", "clear_rect", "fill_circle", "fill_rect", "fill_triangle", "draw_circle", "draw_rect", "fill_ellipse", "fill_rect_rad", "draw_line", "put_pixels", "stamp"};
  static const int nv[] = {0, 4, 3, 4, 6, 4, 5, 4, 5, 5, 4, 4};
  const std::uint32_t* pxBase = s.px_pool.data();
  for (const auto& c : q) {
    if (c.kind == RT_STAMP) { // stamp コスチューム名 x y 拡大 角度
#ifdef RT_COSTUMES
      rt_out("f" + std::to_string(s.frame) + " stamp " + rt_costumes()[static_cast<std::size_t>(c.v[4])].name + " " + rt_fmt(c.v[0]) + " " +
             rt_fmt(c.v[1]) + " " + rt_fmt(c.v[2]) + " " + rt_fmt(c.v[3]));
#endif
      continue;
    }
    if (c.kind == RT_SHAPE3) { rt_out("f" + std::to_string(s.frame) + " " + c.text); continue; } // 3D (rt_3d.hpp)
    if (c.kind == RT_GLYPHS) { // draw_text x y 大きさ 色 文字 (1行ずつ。x, y は左上)
      char buf[16];
      std::snprintf(buf, sizeof buf, "%08X", static_cast<unsigned>(c.color));
      rt_out("f" + std::to_string(s.frame) + " draw_text " + rt_fmt(c.v[0]) + " " + rt_fmt(c.v[1]) + " " + rt_fmt(c.v[2]) + " " + buf + " " + c.text);
      continue;
    }
    std::string line = "f" + std::to_string(s.frame) + " " + names[c.kind];
    for (int i = 0; i < nv[c.kind]; i++) line += " " + rt_fmt(c.v[i]);
    if (c.kind >= RT_CIRCLE && c.kind <= RT_LINE) {
      char buf[16];
      std::snprintf(buf, sizeof buf, " %08X", static_cast<unsigned>(c.color));
      line += buf;
    }
    if (c.kind == RT_PIXELS) {
      char buf[48];
      if (c.px_len <= 16) {
        for (std::size_t i = 0; i < c.px_len; i++) {
          std::snprintf(buf, sizeof buf, " %08X", static_cast<unsigned>(pxBase[c.px_off + i]));
          line += buf;
        }
      } else { // 多いときは個数とハッシュ (FNV-1a を要素ごとに)
        std::uint32_t hsh = 2166136261u;
        for (std::size_t i = 0; i < c.px_len; i++) {
          hsh ^= pxBase[c.px_off + i];
          hsh *= 16777619u;
        }
        std::snprintf(buf, sizeof buf, " #%llu hash=%08X", static_cast<unsigned long long>(c.px_len), static_cast<unsigned>(hsh));
        line += buf;
      }
    }
    rt_out(line);
  }
  q.clear();
  s.px_pool.clear();
}
RT_PART void rt_backend_present() {}
RT_PART void rt_backend_poll() {}
RT_PART void rt_backend_shutdown() {}
RT_PART bool rt_backend_is_open() { return false; } // ウィンドウがないので、スクリプトが終われば終了
RT_PART int rt_backend_key(const std::string&) { return 0; }
RT_PART double rt_backend_mouse(bool) { return 0.0; }
RT_PART int rt_backend_mouse_held(const std::string& name) {
  return (name == "left" || name == "right" || name == "middle") ? 0 : -1;
}
RT_PART int rt_backend_key_edge(const std::string&, bool) { return 0; }
RT_PART int rt_backend_mouse_edge(const std::string& name, bool) { return rt_backend_mouse_held(name); }
RT_PART double rt_backend_wheel() { return 0.0; }

// =====================================================================
//  共通ステージAPI (確認用バックエンド)
// =====================================================================
RT_PART void rt_stage_enable(int w, int h) {
  auto& s = rt_st();
  s.enabled = true;
  s.w = w;
  s.h = h;
  rt_backend_init(w, h);
}
RT_PART void rt_stage_begin_frame() {
  if (rt_st().enabled) rt_backend_poll();
}
RT_PART void rt_stage_end_frame() {
  if (!rt_st().enabled) return;
  rt_backend_flush();
  rt_backend_present();
}
RT_PART bool rt_stage_open() { return rt_st().enabled && rt_backend_is_open(); }
RT_PART void rt_stage_shutdown() {
  if (rt_st().enabled) rt_backend_shutdown();
}

RT_PART rt_stage_t::cmd_t& rt_emit(rt_cmd_kind k, std::uint32_t color = 0) {
  auto& q = rt_hl_q();
  q.emplace_back();
  auto& c = q.back();
  c.kind = k;
  c.color = color;
  return c;
}
RT_PART std::uint32_t rt_color(std::uint32_t c, const char*) { return c; }
#ifdef RT_TEXT
// 確認用: フォントを使わず、英数字は大きさの半分、それ以外は大きさと同じ幅として数える
RT_PART double rt_text_line_width(const std::u32string& s, double size, const char*) {
  double w = 0;
  for (char32_t c : s) w += c < 0x80 ? size / 2 : size;
  return w;
}
RT_PART void rt_text_line(const std::u32string& s, double x, double y, double size, std::uint32_t color, const char*) {
  auto& c = rt_emit(RT_GLYPHS, color);
  c.v[0] = x; c.v[1] = y; c.v[2] = size;
  for (char32_t ch : s) { // UTF-8 に戻す
    if (ch < 0x80) c.text += static_cast<char>(ch);
    else {
      const int n = ch < 0x800 ? 2 : ch < 0x10000 ? 3 : 4;
      c.text += static_cast<char>((0xF00 >> n) | (ch >> (6 * (n - 1))));
      for (int k = n - 2; k >= 0; k--) c.text += static_cast<char>(0x80 | ((ch >> (6 * k)) & 0x3F));
    }
  }
}
#endif
RT_PART void rt_size(double v, const char* bid) {
  if (v < 0) rt_fail("半径・幅・高さ・太さは 0 以上にしてください", bid);
}
RT_PART std::uint32_t rt_rgba(rt_int r, rt_int g, rt_int b, rt_int a, const char* bid) {
  if (r < 0 || r > 255 || g < 0 || g > 255 || b < 0 || b > 255 || a < 0 || a > 255)
    rt_fail("色の成分 (r, g, b, a) は 0〜255 の int です", bid);
  return static_cast<std::uint32_t>((r << 24) | (g << 16) | (b << 8) | a);
}
// 色合い (度)・あざやかさ・明るさ (0〜100) から色を作る
RT_PART std::uint32_t rt_hsv(double h, double s, double v, const char* bid) {
  if (!(s >= 0 && s <= 100 && v >= 0 && v <= 100)) rt_fail("あざやかさと明るさは 0〜100 です", bid);
  if (!std::isfinite(h)) rt_fail("色合いが数ではありません", bid);
  h = std::fmod(h, 360.0);
  if (h < 0) h += 360.0;
  s /= 100; v /= 100;
  const auto f = [&](double n) { const double k = std::fmod(n + h / 60, 6.0); return static_cast<std::uint32_t>(std::lround(255 * (v - v * s * std::clamp(std::min(k, 4 - k), 0.0, 1.0)))); };
  return (f(5) << 24) | (f(3) << 16) | (f(1) << 8) | 255u;
}
RT_PART void rt_clear_all(const char*) { rt_emit(RT_CLEAR_ALL); }
RT_PART void rt_clear_rect(double x, double y, double w, double h, const char* bid) {
  rt_size(w, bid); rt_size(h, bid);
  auto& c = rt_emit(RT_CLEAR_RECT);
  c.v[0] = x; c.v[1] = y; c.v[2] = w; c.v[3] = h;
}
RT_PART void rt_fill_circle(double x, double y, double r, std::uint32_t color, const char* bid) {
  rt_size(r, bid);
  auto& c = rt_emit(RT_CIRCLE, rt_color(color, bid));
  c.v[0] = x; c.v[1] = y; c.v[2] = r;
}
RT_PART void rt_fill_rect(double x, double y, double w, double h, std::uint32_t color, const char* bid) {
  rt_size(w, bid); rt_size(h, bid);
  auto& c = rt_emit(RT_RECT, rt_color(color, bid));
  c.v[0] = x; c.v[1] = y; c.v[2] = w; c.v[3] = h;
}
RT_PART void rt_fill_triangle(double x1, double y1, double x2, double y2, double x3, double y3, std::uint32_t color, const char* bid) {
  auto& c = rt_emit(RT_TRI, rt_color(color, bid));
  c.v[0] = x1; c.v[1] = y1; c.v[2] = x2; c.v[3] = y2; c.v[4] = x3; c.v[5] = y3;
}
RT_PART void rt_draw_line(double x1, double y1, double x2, double y2, double width, std::uint32_t color, const char* bid) {
  rt_size(width, bid);
  auto& c = rt_emit(RT_LINE, rt_color(color, bid));
  c.v[0] = x1; c.v[1] = y1; c.v[2] = x2; c.v[3] = y2; c.v[4] = width;
}
RT_PART void rt_draw_circle(double x, double y, double r, double width, std::uint32_t color, const char* bid) {
  rt_size(r, bid); rt_size(width, bid);
  auto& c = rt_emit(RT_RING, rt_color(color, bid));
  c.v[0] = x; c.v[1] = y; c.v[2] = r; c.v[3] = width;
}
RT_PART void rt_draw_rect(double x, double y, double w, double h, double t, std::uint32_t color, const char* bid) {
  rt_size(w, bid); rt_size(h, bid); rt_size(t, bid);
  auto& c = rt_emit(RT_FRAME, rt_color(color, bid));
  c.v[0] = x; c.v[1] = y; c.v[2] = w; c.v[3] = h; c.v[4] = t;
}
RT_PART void rt_fill_ellipse(double x, double y, double w, double h, std::uint32_t color, const char* bid) {
  rt_size(w, bid); rt_size(h, bid);
  auto& c = rt_emit(RT_ELLIPSE, rt_color(color, bid));
  c.v[0] = x; c.v[1] = y; c.v[2] = w; c.v[3] = h;
}
RT_PART void rt_fill_rect_rad(double x, double y, double w, double h, double angle, std::uint32_t color, const char* bid) {
  rt_size(w, bid); rt_size(h, bid);
  auto& c = rt_emit(RT_RECT_RAD, rt_color(color, bid));
  c.v[0] = x; c.v[1] = y; c.v[2] = w; c.v[3] = h; c.v[4] = angle;
}
RT_PART void rt_put_pixels_impl(rt_int x, rt_int y, rt_int w, rt_int h, const rt_list<std::uint32_t>& px, const char* bid) {
  if (w < 0 || h < 0) rt_fail("幅と高さは 0 以上にしてください", bid);
  if (w > 65536 || h > 65536 || x < -1000000000 || x > 1000000000 || y < -1000000000 || y > 1000000000)
    rt_fail("範囲が大きすぎます", bid);
  if (static_cast<rt_int>(px.size()) != w * h) {
    char buf[128];
    std::snprintf(buf, sizeof buf, "リストの長さが画素数と合いません: 必要 %lld / 渡された %llu", static_cast<long long>(w * h),
                  static_cast<unsigned long long>(px.size()));
    rt_fail(buf, bid);
  }
  auto& st = rt_st();
  const std::size_t off = st.px_pool.size();
  const std::size_t len = px.size();
  if (len > 0) st.px_pool.insert(st.px_pool.end(), px.begin(), px.end());
  auto& c = rt_emit(RT_PIXELS);
  c.v[0] = static_cast<double>(x); c.v[1] = static_cast<double>(y);
  c.v[2] = static_cast<double>(w); c.v[3] = static_cast<double>(h);
  c.px_off = off;
  c.px_len = len;
}
RT_PART void rt_put_pixels(const rt_list<std::uint32_t>& px, const char* bid) {
  rt_put_pixels_impl(0, 0, rt_st().w, rt_st().h, px, bid);
}
RT_PART void rt_put_pixels_rect(rt_int x, rt_int y, rt_int w, rt_int h, const rt_list<std::uint32_t>& px, const char* bid) {
  rt_put_pixels_impl(x, y, w, h, px, bid);
}
RT_PART rt_int rt_stage_width(const char*) { return rt_st().w; }
RT_PART rt_int rt_stage_height(const char*) { return rt_st().h; }
#ifdef RT_COSTUMES
RT_PART void rt_stamp_idx(rt_int i, double x, double y, double scale, double angle, const char* bid) {
  if (i < 0 || i >= static_cast<rt_int>(rt_costumes().size())) {
    char buf[96];
    std::snprintf(buf, sizeof buf, "コスチュームの番号 %lld は範囲外です (0〜%llu)", static_cast<long long>(i),
                  static_cast<unsigned long long>(rt_costumes().size()) - 1);
    rt_fail(buf, bid);
  }
  auto& c = rt_emit(RT_STAMP);
  c.v[0] = x; c.v[1] = y; c.v[2] = scale; c.v[3] = angle; c.v[4] = static_cast<double>(i);
}
RT_PART rt_int rt_costume_find(const rt_str& name, const char* bid) {
  const std::string n = rt_utf8(name);
  for (std::size_t i = 0; i < rt_costumes().size(); i++)
    if (rt_costumes()[i].name == n) return static_cast<rt_int>(i);
  rt_fail(("コスチュームが見つかりません: " + n).c_str(), bid);
}
RT_PART void rt_stamp(const rt_str& n, double x, double y, const char* bid) { rt_stamp_idx(rt_costume_find(n, bid), x, y, 1.0, 0.0, bid); }
RT_PART void rt_stamp_rad(const rt_str& n, double x, double y, double scale, double angle, const char* bid) {
  rt_stamp_idx(rt_costume_find(n, bid), x, y, scale, angle, bid);
}
RT_PART void rt_stamp_i(rt_int i, double x, double y, const char* bid) { rt_stamp_idx(i, x, y, 1.0, 0.0, bid); }
RT_PART void rt_stamp_i_rad(rt_int i, double x, double y, double scale, double angle, const char* bid) { rt_stamp_idx(i, x, y, scale, angle, bid); }
#endif
#endif

// 入力API (バックエンド共通)
// よくある別の書き方も受け付ける (SDL の名前は "Return" "Left Shift" など)
RT_PART std::string rt_key_name(const rt_str& name) {
  static const std::map<std::string, std::string> alias = {{"Enter", "Return"}, {"Shift", "Left Shift"}, {"Ctrl", "Left Ctrl"}, {"Alt", "Left Alt"}, {"Esc", "Escape"}, {" ", "Space"}};
  const auto a = alias.find(name);
  return a == alias.end() ? rt_utf8(name) : a->second;
}
RT_PART bool rt_key_held(const rt_str& name, const char* bid) {
  int r = rt_backend_key(rt_key_name(name));
  if (r < 0) rt_fail("未知のキー名です (例: \"A\" \"Space\" \"Left\" \"Return\")", bid);
  return r == 1;
}
RT_PART double rt_mouse_x(const char*) { return rt_backend_mouse(true); }
RT_PART double rt_mouse_y(const char*) { return rt_backend_mouse(false); }
RT_PART bool rt_mouse_held(const rt_str& name, const char* bid) {
  int r = rt_backend_mouse_held(rt_utf8(name));
  if (r < 0) rt_fail("ボタン名は \"left\" \"right\" \"middle\" のどれかです", bid);
  return r == 1;
}

// ================ 両方のバックエンドで使うもの ================
// ---- 画面の大きさ・名前・全画面 ----
RT_PART void rt_window_size(rt_int w, rt_int h, const char* bid) {
  if (w < 1 || h < 1 || w > 8192 || h > 8192) rt_fail("画面の幅と高さは 1〜8192 にしてください", bid);
  auto& s = rt_st();
  if (s.w == static_cast<int>(w) && s.h == static_cast<int>(h)) return; // 毎フレーム呼んでも、かいたものは消えない
  s.w = static_cast<int>(w);
  s.h = static_cast<int>(h);
  rt_backend_resize(s.w, s.h);
}
RT_PART void rt_window_title(const rt_str& t, const char*) { rt_backend_title(rt_utf8(t)); }
RT_PART void rt_fullscreen(bool on, const char*) { rt_backend_fullscreen(on); }
RT_PART void rt_set_fps(rt_int fps, const char* bid) { // 0: 上限なし
  if (fps < 0 || fps > 1000) rt_fail("fps は 1〜1000 にしてください (0 なら上限なし)", bid);
  rt_backend_fps(static_cast<int>(fps));
}
// ---- 押した瞬間・はなした瞬間・ホイール ----
RT_PART bool rt_key_edge(const rt_str& key, bool down, const char* bid) {
  const int r = rt_backend_key_edge(rt_key_name(key), down);
  if (r < 0) rt_fail(("知らないキーの名前です: " + rt_utf8(key)).c_str(), bid);
  return r == 1;
}
RT_PART bool rt_key_pressed(const rt_str& k, const char* bid) { return rt_key_edge(k, true, bid); }
RT_PART bool rt_key_released(const rt_str& k, const char* bid) { return rt_key_edge(k, false, bid); }
RT_PART bool rt_mouse_edge(const rt_str& b, bool down, const char* bid) {
  const int r = rt_backend_mouse_edge(rt_utf8(b), down);
  if (r < 0) rt_fail("マウスのボタンは \"left\" \"right\" \"middle\" のどれかです", bid);
  return r == 1;
}
RT_PART bool rt_mouse_pressed(const rt_str& b, const char* bid) { return rt_mouse_edge(b, true, bid); }
RT_PART bool rt_mouse_released(const rt_str& b, const char* bid) { return rt_mouse_edge(b, false, bid); }
RT_PART double rt_mouse_wheel(const char*) { return rt_backend_wheel(); }

// ---- 画像のヒットボックス ----
#ifdef RT_COSTUMES
// 画面の上に置いた形。四角は回ることがあるので、4つの角で持つ
struct rt_hit_world {
  bool circle;
  double x, y, r;
  double px[4], py[4];
};
// 四角の、角 0 から見た横と縦の向き (長さ1) と長さ
struct rt_hit_axes { double ux, uy, vx, vy, lu, lv; };
RT_PART rt_hit_axes rt_hit_axes_of(const rt_hit_world& s) {
  rt_hit_axes a{s.px[1] - s.px[0], s.py[1] - s.py[0], s.px[3] - s.px[0], s.py[3] - s.py[0], 0, 0};
  a.lu = std::hypot(a.ux, a.uy);
  a.lv = std::hypot(a.vx, a.vy);
  if (a.lu > 0) { a.ux /= a.lu; a.uy /= a.lu; }
  if (a.lv > 0) { a.vx /= a.lv; a.vy /= a.lv; }
  return a;
}
// 名前とグループで形を選び、画像をかくときと同じ計算で画面の上に置く。グループが "" なら全部
RT_PART std::vector<rt_hit_world> rt_hit_place(const rt_str& name, const rt_str& group, double x, double y, double scale, double angle, const char* bid) {
  const rt_costume_t& c = rt_costumes()[static_cast<std::size_t>(rt_costume_find(name, bid))];
  const std::string g = rt_utf8(group);
  const double cs = std::cos(angle), sn = std::sin(angle);
  std::vector<rt_hit_world> r;
  for (const rt_hit_shape& h : c.hits) {
    if (!g.empty() && h.group != g) continue;
    const auto put = [&](double ix, double iy, double& ox, double& oy) {
      const double lx = (ix - c.rx) * scale, ly = (iy - c.ry) * scale;
      ox = x + lx * cs - ly * sn;
      oy = y + lx * sn + ly * cs;
    };
    rt_hit_world s{};
    s.circle = h.circle;
    if (h.circle) {
      put(h.x, h.y, s.x, s.y);
      s.r = h.w * std::fabs(scale);
    } else {
      put(h.x, h.y, s.px[0], s.py[0]);
      put(h.x + h.w, h.y, s.px[1], s.py[1]);
      put(h.x + h.w, h.y + h.h, s.px[2], s.py[2]);
      put(h.x, h.y + h.h, s.px[3], s.py[3]);
    }
    r.push_back(s);
  }
  if (r.empty()) rt_fail(("画像「" + c.name + "」に、ヒットボックス" + (g.empty() ? "" : "のグループ「" + g + "」") + "がありません (costumes タブで作れます)").c_str(), bid);
  return r;
}
RT_PART bool rt_hit_circle_box(const rt_hit_world& c, const rt_hit_world& b) {
  const rt_hit_axes a = rt_hit_axes_of(b);
  if (!(a.lu > 0 && a.lv > 0)) return false;
  const double dx = c.x - b.px[0], dy = c.y - b.py[0];
  const double u = dx * a.ux + dy * a.uy, v = dx * a.vx + dy * a.vy;
  const double eu = u - std::clamp(u, 0.0, a.lu), ev = v - std::clamp(v, 0.0, a.lv);
  return eu * eu + ev * ev < c.r * c.r;
}
// 向きのちがう四角どうし: どの向きから見ても影が重なっていれば当たり
RT_PART bool rt_hit_box_box(const rt_hit_world& p, const rt_hit_world& q) {
  const rt_hit_axes a = rt_hit_axes_of(p), b = rt_hit_axes_of(q);
  if (!(a.lu > 0 && a.lv > 0 && b.lu > 0 && b.lv > 0)) return false;
  const double ax[4] = {a.ux, a.vx, b.ux, b.vx}, ay[4] = {a.uy, a.vy, b.uy, b.vy};
  for (int k = 0; k < 4; k++) {
    double lo[2], hi[2];
    const rt_hit_world* s[2] = {&p, &q};
    for (int i = 0; i < 2; i++) {
      lo[i] = hi[i] = s[i]->px[0] * ax[k] + s[i]->py[0] * ay[k];
      for (int j = 1; j < 4; j++) {
        const double d = s[i]->px[j] * ax[k] + s[i]->py[j] * ay[k];
        lo[i] = std::min(lo[i], d);
        hi[i] = std::max(hi[i], d);
      }
    }
    if (std::min(hi[0], hi[1]) - std::max(lo[0], lo[1]) <= 1e-9) return false; // 端が触れただけは当たりにしない
  }
  return true;
}
RT_PART bool rt_hit_shapes(const rt_hit_world& p, const rt_hit_world& q) {
  if (p.circle && q.circle) {
    const double dx = p.x - q.x, dy = p.y - q.y, r = p.r + q.r;
    return dx * dx + dy * dy < r * r;
  }
  if (p.circle) return rt_hit_circle_box(p, q);
  if (q.circle) return rt_hit_circle_box(q, p);
  return rt_hit_box_box(p, q);
}
RT_PART bool rt_costume_hit_rad(const rt_str& a, const rt_str& ga, double x1, double y1, double s1, double r1, const rt_str& b, const rt_str& gb, double x2, double y2, double s2, double r2, const char* bid) {
  const auto p = rt_hit_place(a, ga, x1, y1, s1, r1, bid), q = rt_hit_place(b, gb, x2, y2, s2, r2, bid);
  for (const auto& i : p)
    for (const auto& j : q)
      if (rt_hit_shapes(i, j)) return true;
  return false;
}
RT_PART bool rt_costume_hit_group(const rt_str& a, const rt_str& ga, double x1, double y1, const rt_str& b, const rt_str& gb, double x2, double y2, const char* bid) {
  return rt_costume_hit_rad(a, ga, x1, y1, 1, 0, b, gb, x2, y2, 1, 0, bid);
}
RT_PART bool rt_costume_hit(const rt_str& a, double x1, double y1, const rt_str& b, double x2, double y2, const char* bid) {
  return rt_costume_hit_rad(a, rt_str(), x1, y1, 1, 0, b, rt_str(), x2, y2, 1, 0, bid);
}
RT_PART bool rt_costume_hit_point_rad(const rt_str& a, const rt_str& ga, double x, double y, double scale, double angle, double px, double py, const char* bid) {
  for (const auto& s : rt_hit_place(a, ga, x, y, scale, angle, bid)) {
    if (s.circle) {
      if ((px - s.x) * (px - s.x) + (py - s.y) * (py - s.y) < s.r * s.r) return true;
      continue;
    }
    const rt_hit_axes b = rt_hit_axes_of(s);
    const double dx = px - s.px[0], dy = py - s.py[0], u = dx * b.ux + dy * b.uy, v = dx * b.vx + dy * b.vy;
    if (u >= 0 && u < b.lu && v >= 0 && v < b.lv) return true;
  }
  return false;
}
RT_PART bool rt_costume_hit_point(const rt_str& a, const rt_str& ga, double x, double y, double px, double py, const char* bid) {
  return rt_costume_hit_point_rad(a, ga, x, y, 1, 0, px, py, bid);
}
#endif

// ---- 文字 ----
#ifdef RT_TEXT
// UTF-8 を1文字ずつに分ける。こわれている所は ? にする
RT_PART std::u32string rt_u32(const std::string& s) {
  std::u32string r;
  for (std::size_t i = 0; i < s.size();) {
    const unsigned char c = static_cast<unsigned char>(s[i]);
    const int n = c < 0x80 ? 1 : (c >> 5) == 6 ? 2 : (c >> 4) == 14 ? 3 : (c >> 3) == 30 ? 4 : 0;
    char32_t v = n == 1 ? c : n ? static_cast<char32_t>(c & (0xFF >> (n + 1))) : U'?';
    bool ok = n > 0 && i + static_cast<std::size_t>(n) <= s.size();
    for (int k = 1; ok && k < n; k++) {
      const unsigned char d = static_cast<unsigned char>(s[i + static_cast<std::size_t>(k)]);
      if ((d >> 6) != 2) ok = false;
      v = (v << 6) | (d & 0x3F);
    }
    r += ok ? v : U'?';
    i += ok ? static_cast<std::size_t>(n) : 1;
  }
  return r;
}
// 改行で分ける。タブは空白4つにする
RT_PART std::vector<std::u32string> rt_text_lines(const std::string& s) {
  std::vector<std::u32string> r(1);
  for (char32_t c : rt_u32(s)) {
    if (c == U'\n') r.emplace_back();
    else if (c == U'\t') r.back() += U"    ";
    else if (c >= 0x20) r.back() += c;
  }
  return r;
}
// 文字列だけでなく、数・真偽値・リストなど、表示できる値は何でもかける
template <class T> std::string rt_text_of(const T& v) {
  std::ostringstream o;
  o << rt_show(v);
  return o.str();
}
inline constexpr double RT_LINE_H = 1.25; // 行の間 (文字の大きさの何倍か)
template <class T> double rt_text_width(const T& v, double size, const char* bid) {
  rt_size(size, bid);
  double w = 0;
  for (const auto& l : rt_text_lines(rt_text_of(v))) w = std::max(w, rt_text_line_width(l, size, bid));
  return w;
}
template <class T> void rt_draw_text(const T& v, double x, double y, double size, std::uint32_t color, const char* bid) {
  rt_size(size, bid);
  for (const auto& l : rt_text_lines(rt_text_of(v))) { rt_text_line(l, x, y, size, color, bid); y += size * RT_LINE_H; }
}
template <class T> void rt_draw_text_center(const T& v, double x, double y, double size, std::uint32_t color, const char* bid) {
  rt_size(size, bid);
  const auto ls = rt_text_lines(rt_text_of(v));
  y -= (static_cast<double>(ls.size() - 1) * RT_LINE_H + 1.0) * size / 2;
  for (const auto& l : ls) { rt_text_line(l, x - rt_text_line_width(l, size, bid) / 2, y, size, color, bid); y += size * RT_LINE_H; }
}
#endif

#ifdef RT_SOUNDS
#include "rt_sound.hpp"
#endif

#ifdef RT_WATCH
// 止めて値を見ている間の、画面の世話
RT_PART void rt_stage_hold(bool on) {
#ifdef RT_SOUNDS
  rt_sound_hold(on);
#endif
#ifdef RT_SDL3
  if (!rt_st().enabled) return;
  if (on) { rt_backend_flush(); rt_backend_show(); } // フレームの途中でも、ここまでにかいたものを見せる
  else {
    SDL_FlushEvents(SDL_EVENT_KEY_DOWN, SDL_EVENT_MOUSE_WHEEL); // 止まっている間に押したものは、なかったことにする
    rt_g().next = SDL_GetTicksNS();
  }
#else
  (void)on;
#endif
}
// 窓が固まって見えないように、世話をする。窓が閉じられたら false
RT_PART bool rt_stage_wait() {
#ifdef RT_SDL3
  if (!rt_st().enabled) return true;
  SDL_PumpEvents();
  static int n = 0;
  if (++n % 25 == 0) rt_backend_show(); // ほかの窓に隠れたあとも、絵が消えないように
  SDL_Event e;
  if (SDL_PeepEvents(&e, 1, SDL_GETEVENT, SDL_EVENT_QUIT, SDL_EVENT_QUIT) > 0) { rt_st().quit = true; return false; }
  while (SDL_PeepEvents(&e, 1, SDL_GETEVENT, SDL_EVENT_KEY_DOWN, SDL_EVENT_KEY_DOWN) > 0) { // ゲームの窓で押したキー
    if (e.key.key == SDLK_F8 && !e.key.repeat) rt_w_mode = 0;
    else if (e.key.key == SDLK_F10) rt_w_mode = 2;
    else if (e.key.key == SDLK_F11) rt_w_mode = 3;
    if (rt_w_mode != 1) break;
  }
#endif
  return true;
}
#endif
