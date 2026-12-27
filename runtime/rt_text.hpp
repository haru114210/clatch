// 画面に文字をかく (SDL3 のウィンドウ用)。文字をかくプログラムだけが読み込む (RT_TEXT)。
// パソコンに入っているフォントを stb_truetype.h で読み、1文字ずつ大きな1枚の画像 (アトラス) に入れて使い回す。
#pragma once
#include <filesystem>
#include <fstream>
#include <memory>
#if defined(__GNUC__)
#pragma GCC diagnostic push
#pragma GCC diagnostic ignored "-Wunused-function"
#endif
#ifndef RT_PARTS_READY // 先にコンパイルした部品 (parts.o) を使うときは、関数の形だけでよい
#define STBTT_STATIC
#define STB_TRUETYPE_IMPLEMENTATION
#endif
#include "stb_truetype.h"
#if defined(__GNUC__)
#pragma GCC diagnostic pop
#endif

struct rt_font_t {
  std::vector<unsigned char> data;
  stbtt_fontinfo info;
};
struct rt_glyph_t {
  float u0 = 0, v0 = 0, u1 = 0, v1 = 0; // アトラスの中の場所 (0〜1)
  float ox = 0, oy = 0, w = 0, h = 0;   // 基準の点からのずれと大きさ (px)
};
struct rt_text_t {
  static constexpr int SIZE = 2048;  // アトラスの1辺
  static constexpr int MAX_PX = 256; // これより大きい文字は、この大きさの絵を引きのばす
  std::vector<std::filesystem::path> files; // まだ開いていないフォントの候補 (前から順に探す)
  std::size_t nextFile = 0;
  std::vector<std::unique_ptr<rt_font_t>> fonts;
  std::map<char32_t, std::pair<int, int>> found; // 文字 -> フォント番号, グリフ番号 (なければ -1)
  std::map<std::pair<char32_t, int>, rt_glyph_t> glyphs; // 文字と大きさ -> 絵
  SDL_Texture* tex = nullptr;
  int x = 1, y = 1, row = 0; // 次に入れる場所
};
RT_PART rt_text_t& rt_tx() {
  static rt_text_t t;
  if (t.files.empty()) {
    namespace fs = std::filesystem;
    if (rt_str f; rt_env("CLATCH_FONT", f) || rt_env("BLOCKLAB_FONT", f)) t.files.push_back(rt_path(f)); // 好きなフォントを使いたいとき (2つ目は前の名前)
#ifdef _WIN32
    const char* win = std::getenv("WINDIR");
    const fs::path dir = fs::path(win ? win : "C:\\Windows") / "Fonts";
    for (const char* f : {"YuGothM.ttc", "meiryo.ttc", "msgothic.ttc", "segoeui.ttf", "arial.ttf", "seguisym.ttf", "malgun.ttf", "msyh.ttc"}) t.files.push_back(dir / f);
#elif defined(__APPLE__)
    for (const char* f : {"/System/Library/Fonts/ヒラギノ角ゴシック W3.ttc", "/System/Library/Fonts/Hiragino Sans GB.ttc", "/System/Library/Fonts/Helvetica.ttc"}) t.files.push_back(rt_path(f));
#else
    for (const char* f : {"/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc", "/usr/share/fonts/noto-cjk/NotoSansCJK-Regular.ttc", "/usr/share/fonts/truetype/fonts-japanese-gothic.ttf", "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf"}) t.files.push_back(rt_path(f));
#endif
  }
  return t;
}
// 次のフォントを開く。もう候補がなければ false
RT_PART bool rt_font_next(rt_text_t& t) {
  while (t.nextFile < t.files.size()) {
    std::ifstream in(t.files[t.nextFile++], std::ios::binary);
    if (!in) continue;
    auto f = std::make_unique<rt_font_t>();
    f->data.assign(std::istreambuf_iterator<char>(in), std::istreambuf_iterator<char>());
    const int off = f->data.size() > 12 ? stbtt_GetFontOffsetForIndex(f->data.data(), 0) : -1;
    if (off < 0 || !stbtt_InitFont(&f->info, f->data.data(), off)) continue;
    t.fonts.push_back(std::move(f));
    return true;
  }
  return false;
}
// その文字を持っているフォントを、前から順に探す
RT_PART std::pair<int, int> rt_font_for(rt_text_t& t, char32_t c, const char* bid) {
  if (auto it = t.found.find(c); it != t.found.end()) return it->second;
  std::pair<int, int> r{-1, 0};
  for (std::size_t i = 0; i < t.fonts.size() || rt_font_next(t); i++) {
    const int g = stbtt_FindGlyphIndex(&t.fonts[i]->info, static_cast<int>(c));
    if (g) { r = {static_cast<int>(i), g}; break; }
  }
  if (t.fonts.empty()) rt_fail("文字をかくためのフォントが見つかりません (環境変数 CLATCH_FONT に .ttf か .ttc の場所を入れると使えます)", bid);
  if (r.first < 0) r = {0, 0}; // どこにもない文字は □ になる
  return t.found[c] = r;
}
RT_PART double rt_advance(rt_text_t& t, char32_t c, double size, const char* bid) {
  const auto [f, g] = rt_font_for(t, c, bid);
  int adv = 0, lsb = 0;
  stbtt_GetGlyphHMetrics(&t.fonts[static_cast<std::size_t>(f)]->info, g, &adv, &lsb);
  return adv * static_cast<double>(stbtt_ScaleForMappingEmToPixels(&t.fonts[static_cast<std::size_t>(f)]->info, 1.0f)) * size;
}
RT_PART const rt_glyph_t& rt_glyph(rt_text_t& t, char32_t c, int px, const char* bid) {
  if (auto it = t.glyphs.find({c, px}); it != t.glyphs.end()) return it->second;
  auto& g = rt_g();
  const auto [f, id] = rt_font_for(t, c, bid);
  const stbtt_fontinfo* info = &t.fonts[static_cast<std::size_t>(f)]->info;
  const float sc = stbtt_ScaleForMappingEmToPixels(info, static_cast<float>(px));
  int x0, y0, x1, y1;
  stbtt_GetGlyphBitmapBox(info, id, sc, sc, &x0, &y0, &x1, &y1);
  const int w = x1 - x0, h = y1 - y0;
  rt_glyph_t r;
  if (w > 0 && h > 0 && w < rt_text_t::SIZE - 2 && h < rt_text_t::SIZE - 2) {
    if (!t.tex) {
      t.tex = SDL_CreateTexture(g.ren, SDL_PIXELFORMAT_RGBA32, SDL_TEXTUREACCESS_STATIC, rt_text_t::SIZE, rt_text_t::SIZE);
      if (!t.tex) rt_sdl_die("文字のテクスチャを作れません");
      SDL_SetTextureScaleMode(t.tex, SDL_SCALEMODE_LINEAR);
      SDL_SetTextureBlendMode(t.tex, g.penBlend);
    }
    if (t.x + w + 1 > rt_text_t::SIZE) { t.x = 1; t.y += t.row + 1; t.row = 0; }
    if (t.y + h + 1 > rt_text_t::SIZE) { // いっぱいになったら、ここまでの分をかいてから、最初から入れ直す
      rt_flush_batch(g);
      t.glyphs.clear();
      t.x = t.y = 1;
      t.row = 0;
    }
    std::vector<unsigned char> a(static_cast<std::size_t>(w) * static_cast<std::size_t>(h));
    stbtt_MakeGlyphBitmap(info, a.data(), w, h, w, sc, sc, id);
    // まわりに1px の透明を付けて入れる (前に入っていた絵が、はしににじまないように)
    const int pw = w + 2, ph = h + 2;
    std::vector<unsigned char> px4(static_cast<std::size_t>(pw) * static_cast<std::size_t>(ph) * 4, 255);
    for (int yy = 0; yy < ph; yy++)
      for (int xx = 0; xx < pw; xx++)
        px4[(static_cast<std::size_t>(yy) * pw + xx) * 4 + 3] = xx && yy && xx <= w && yy <= h ? a[static_cast<std::size_t>(yy - 1) * w + (xx - 1)] : 0;
    const SDL_Rect at{t.x - 1, t.y - 1, pw, ph};
    SDL_UpdateTexture(t.tex, &at, px4.data(), pw * 4);
    constexpr float N = static_cast<float>(rt_text_t::SIZE);
    r.u0 = t.x / N; r.v0 = t.y / N; r.u1 = (t.x + w) / N; r.v1 = (t.y + h) / N;
    r.ox = static_cast<float>(x0); r.oy = static_cast<float>(y0); r.w = static_cast<float>(w); r.h = static_cast<float>(h);
    t.x += w + 1;
    t.row = std::max(t.row, h);
  }
  return t.glyphs[{c, px}] = r;
}
RT_PART double rt_text_line_width(const std::u32string& s, double size, const char* bid) {
  double w = 0;
  for (char32_t c : s) w += rt_advance(rt_tx(), c, size, bid);
  return w;
}
// 1行をかく。(x, y) は左上
RT_PART void rt_text_line(const std::u32string& s, double x, double y, double size, std::uint32_t color, const char* bid) {
  if ((color & 0xFF) == 0 || size < 1.0 || rt_closed) return;
  auto& g = rt_g();
  auto& t = rt_tx();
  const int px = std::clamp(static_cast<int>(std::lround(size)), 1, rt_text_t::MAX_PX);
  const bool big = size > rt_text_t::MAX_PX;
  const float k = big ? static_cast<float>(size / rt_text_t::MAX_PX) : 1.0f; // 引きのばす分
  const double base = y + size * 0.88;
  const SDL_FColor col = rt_fcolor(g, color);
  for (char32_t c : s) {
    const rt_glyph_t q = rt_glyph(t, c, px, bid); // 途中でアトラスを入れ直すことがあるので、写しを使う
    if (q.w > 0) {
      const float gx = static_cast<float>(big ? x : std::round(x)) + q.ox * k, gy = static_cast<float>(big ? base : std::round(base)) + q.oy * k;
      const float gw = q.w * k, gh = q.h * k;
      if (gx + gw >= 0.0f && gx <= g.sw && gy + gh >= 0.0f && gy <= g.sh) {
        rt_use_tex(g, t.tex);
        rt_reserve(g, 4, 6);
        const int b = g.vs_len;
        SDL_Vertex* vp = g.vs + b;
        vp[0] = {{gx, gy}, col, {q.u0, q.v0}};
        vp[1] = {{gx + gw, gy}, col, {q.u1, q.v0}};
        vp[2] = {{gx + gw, gy + gh}, col, {q.u1, q.v1}};
        vp[3] = {{gx, gy + gh}, col, {q.u0, q.v1}};
        g.vs_len = b + 4;
        rt_emit_quad_indices(g, b);
      }
    }
    x += rt_advance(t, c, size, bid);
  }
}
