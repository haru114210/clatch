// 3D の図形 (カメラ・箱・玉・円柱・円すい・線・三角形・ファイルのモデル)。rt.hpp から include される (単体では使わない)。
// 置いた図形はためておき、次に 2D の図形をかくとき (またはフレームの終わり) に、まとめて 1 枚の絵にして画面へ重ねる。
// 前後の重なりと影は GPU (OpenGL 3.3) が計算する。向き: x は右、y は上、z は手前がプラス。角度はラジアン。
#pragma once
#include <array>
#include <cmath>
#include <vector>

struct rt_v3 {
  double x = 0, y = 0, z = 0;
};
inline rt_v3 operator+(rt_v3 a, rt_v3 b) { return {a.x + b.x, a.y + b.y, a.z + b.z}; }
inline rt_v3 operator-(rt_v3 a, rt_v3 b) { return {a.x - b.x, a.y - b.y, a.z - b.z}; }
inline rt_v3 operator*(rt_v3 a, double k) { return {a.x * k, a.y * k, a.z * k}; }
inline double rt_dot(rt_v3 a, rt_v3 b) { return a.x * b.x + a.y * b.y + a.z * b.z; }
inline rt_v3 rt_cross(rt_v3 a, rt_v3 b) { return {a.y * b.z - a.z * b.y, a.z * b.x - a.x * b.z, a.x * b.y - a.y * b.x}; }
inline double rt_long(rt_v3 a) { return std::sqrt(rt_dot(a, a)); }
inline rt_v3 rt_unit(rt_v3 a) { const double l = rt_long(a); return l > 0 ? a * (1 / l) : a; }

struct rt_cam_t {
  rt_v3 eye{0, 8, 12}, look{0, 0, 0}, sun{0.45, 1, 0.55};
  double angle = 50; // 上下に見える広さ (度)
};
RT_PART rt_cam_t& rt_cam() {
  static rt_cam_t c;
  return c;
}
struct rt_view_t { // カメラから見た 右・上・前 と、画面の端までの広がり
  rt_v3 right, up, front;
  double tx = 1, ty = 1;
};
RT_PART rt_view_t rt_view_of(const rt_cam_t& c) {
  rt_view_t v;
  v.front = rt_unit(c.look - c.eye);
  v.right = rt_unit(rt_cross(v.front, std::abs(v.front.y) > 0.99999 ? rt_v3{0, 0, v.front.y > 0 ? 1.0 : -1.0} : rt_v3{0, 1, 0})); // 真上・真下から見るとき
  v.up = rt_cross(v.right, v.front);
  v.ty = std::tan(c.angle * 3.14159265358979323846 / 360);
  v.tx = v.ty * rt_st().w / std::max(1, rt_st().h);
  return v;
}

// 図形 1 個: 真ん中と、右・上・奥の向き (長さが大きさ)
struct rt_shape_t {
  float c[3], x[3], y[3], z[3];
  std::uint32_t color;
};
enum rt_mesh_kind { RT_BOX, RT_BALL, RT_CYLINDER, RT_CONE, RT_TRI3, RT_MESHES }; // RT_MESHES 以上は、ファイルから読んだモデル

constexpr int RT_MESH_STEP = 11; // 1 点は 場所 3 つ・面の向き 3 つ・色 3 つ・絵の中の場所 2 つ
struct rt_part_t { // 続いている点のうち、同じ絵をはる所。skin は絵の番号で、0 なら絵なし
  int first, count, skin;
};
struct rt_skin_t { // モデルにはる絵
  std::string name;
  int w, h;
  std::vector<std::uint8_t> rgba; // GPU へ送ったら空にする
  unsigned id;
};
RT_PART std::vector<rt_skin_t>& rt_skins() {
  static std::vector<rt_skin_t> v(1); // 0 番は使わない
  return v;
}
struct rt_model_t {
  std::string name;
  std::vector<float> points; // 三角形ごとに 3 点
  std::vector<rt_part_t> parts;
};
RT_PART std::vector<rt_model_t>& rt_models() {
  static std::vector<rt_model_t> v;
  return v;
}
#ifdef RT_MODELS
// ---- ファイルの 3D モデル (.obj)。使うプログラムだけが読み込む ----
// 使うもの: 面 (f)・点 (v。うしろに色も書ける)・面の向き (vn)・絵の中の場所 (vt)・材料 (mtllib と usemtl) の色 Kd と絵 map_Kd (PNG だけ)
#include <charconv>
#include <fstream>
#include <iterator>
#include <map>
#include <string>
#include <string_view>
#include "rt_png.hpp"
// 1 行を、空白で区切る
RT_PART void rt_obj_words(std::string_view line, std::vector<std::string_view>& out) {
  out.clear();
  for (std::size_t i = 0; i < line.size();) {
    while (i < line.size() && (line[i] == ' ' || line[i] == '\t' || line[i] == '\r')) i++;
    const std::size_t from = i;
    while (i < line.size() && line[i] != ' ' && line[i] != '\t' && line[i] != '\r') i++;
    if (i > from) out.push_back(line.substr(from, i - from));
  }
}
RT_PART double rt_obj_num(std::string_view s) {
  double v = 0;
  if (!s.empty() && s[0] == '+') s.remove_prefix(1);
  std::from_chars(s.data(), s.data() + s.size(), v);
  return std::isfinite(v) ? v : 0;
}
template <class F>
inline void rt_obj_lines(const std::string& text, F f) {
  std::vector<std::string_view> w;
  for (std::size_t i = 0; i < text.size();) {
    std::size_t e = text.find('\n', i);
    if (e == std::string::npos) e = text.size();
    rt_obj_words(std::string_view(text).substr(i, e - i), w);
    if (!w.empty() && w[0][0] != '#') f(w);
    i = e + 1;
  }
}
RT_PART bool rt_obj_read(const std::string& name, std::string& text) {
  std::ifstream in(rt_path(name), std::ios::binary);
  if (!in) return false;
  text.assign(std::istreambuf_iterator<char>(in), {});
  return true;
}
// 1 行の 2 つ目からあと (ファイルの名前には、空白が入ることがある)。-s 1 1 のような指定があれば、最後の言葉だけ
RT_PART std::string rt_obj_rest(const std::vector<std::string_view>& w) {
  if (w.size() < 2) return "";
  std::string s(w[1][0] == '-' ? w.back() : std::string_view(w[1].data(), static_cast<std::size_t>(w.back().data() + w.back().size() - w[1].data())));
  std::replace(s.begin(), s.end(), '\\', '/');
  return s;
}
// 絵の番号。使えなければ 0 (色だけでかく)
RT_PART int rt_skin_load(const std::string& dir, const std::string& file) {
#ifdef RT_SDL3
  auto& all = rt_skins();
  const std::string name = dir + "|" + file;
  for (std::size_t i = 1; i < all.size(); i++) if (all[i].name == name) return all[i].w ? static_cast<int>(i) : 0;
  std::string bytes, err = "ファイルを開けません";
  rt_image img;
  // 書いてある場所になければ、モデルと同じフォルダから、名前だけで探す
  const bool ok = (rt_obj_read(dir + file, bytes) || rt_obj_read(file, bytes) || rt_obj_read(dir + file.substr(file.find_last_of('/') + 1), bytes)) && rt_png_decode(std::vector<std::uint8_t>(bytes.begin(), bytes.end()), img, err);
  if (!ok) std::fprintf(stderr, "3D モデルの絵「%s」を使えないので、色だけでかきます: %s\n", file.c_str(), err.c_str());
  all.push_back({name, ok ? img.w : 0, ok ? img.h : 0, ok ? std::move(img.rgba) : std::vector<std::uint8_t>(), 0});
  return ok ? static_cast<int>(all.size()) - 1 : 0;
#else
  (void)dir; (void)file;
  return 0;
#endif
}
// 読んだモデルの番号 (同じ名前なら、前に読んだものを使う)
RT_PART int rt_model_load(const std::string& name, const char* bid) {
  auto& all = rt_models();
  for (std::size_t i = 0; i < all.size(); i++) if (all[i].name == name) return static_cast<int>(i);
  std::string text;
  if (!rt_obj_read(name, text)) rt_fail(("ファイル「" + name + "」を開けません").c_str(), bid);
  rt_model_t m;
  m.name = name;
  std::vector<rt_v3> at, dye, face, spot; // 点の場所・点の色 (なければ x が負)・面の向き・絵の中の場所
  struct paint_t { rt_v3 color{1, 1, 1}; int skin = 0; };
  std::map<std::string, paint_t, std::less<>> paint;
  std::map<int, std::vector<float>> by; // 絵ごとの点
  paint_t now;
  const auto dir = [&] { const auto cut = name.find_last_of("/\\"); return cut == std::string::npos ? std::string() : name.substr(0, cut + 1); };
  // 番号は 1 から。負の数は、うしろから数える。なければ -1
  const auto index = [](std::string_view s, std::size_t n) { int k = 0; std::from_chars(s.data(), s.data() + s.size(), k); const long long i = k > 0 ? k - 1LL : k < 0 ? static_cast<long long>(n) + k : -1; return i >= 0 && i < static_cast<long long>(n) ? static_cast<int>(i) : -1; };
  rt_obj_lines(text, [&](const std::vector<std::string_view>& w) {
    const auto num = [&](std::size_t i) { return i < w.size() ? rt_obj_num(w[i]) : 0.0; };
    if (w[0] == "v") {
      at.push_back({num(1), num(2), num(3)});
      dye.push_back(w.size() >= 7 ? rt_v3{num(4), num(5), num(6)} : rt_v3{-1, 0, 0});
    } else if (w[0] == "vn") {
      face.push_back({num(1), num(2), num(3)});
    } else if (w[0] == "vt") {
      spot.push_back({num(1), 1 - num(2), 0}); // .obj は下が 0、絵は上が 0
    } else if (w[0] == "mtllib" && w.size() > 1) { // 材料のファイルがなくても、形はかける
      std::string mtl, cur;
      if (rt_obj_read(dir() + rt_obj_rest(w), mtl))
        rt_obj_lines(mtl, [&](const std::vector<std::string_view>& q) {
          if (q[0] == "newmtl") cur = q.size() > 1 ? std::string(q[1]) : "";
          else if (q[0] == "Kd" && q.size() > 3) paint[cur].color = {rt_obj_num(q[1]), rt_obj_num(q[2]), rt_obj_num(q[3])};
          else if (q[0] == "map_Kd" && q.size() > 1) paint[cur].skin = rt_skin_load(dir(), rt_obj_rest(q));
        });
    } else if (w[0] == "usemtl") {
      const auto it = w.size() > 1 ? paint.find(w[1]) : paint.end();
      now = it == paint.end() ? paint_t() : it->second;
      if (now.skin) now.color = {1, 1, 1}; // 絵があれば、絵の色のまま
    } else if (w[0] == "f") {
      struct corner_t { int v, n, t; };
      std::vector<corner_t> c;
      for (std::size_t i = 1; i < w.size(); i++) { // 点・点/絵・点/絵/向き・点//向き
        const std::size_t a = w[i].find('/'), b = a == std::string_view::npos ? a : w[i].find('/', a + 1);
        c.push_back({index(w[i].substr(0, a), at.size()), b == std::string_view::npos ? -1 : index(w[i].substr(b + 1), face.size()), a == std::string_view::npos ? -1 : index(w[i].substr(a + 1, b == std::string_view::npos ? b : b - a - 1), spot.size())});
        if (c.back().v < 0) rt_fail(("3D モデル「" + name + "」がこわれています (ない点の番号を使っています)").c_str(), bid);
      }
      auto& points = by[now.skin];
      for (std::size_t i = 2; i < c.size(); i++) { // 四角形などは、三角形に分ける
        const corner_t t[3] = {c[0], c[i - 1], c[i]};
        const auto p = [&](int k) { return at[static_cast<std::size_t>(t[k].v)]; };
        const rt_v3 flat = rt_unit(rt_cross(p(1) - p(0), p(2) - p(0)));
        for (int k = 0; k < 3; k++) {
          const rt_v3 q = p(k), n = t[k].n < 0 ? flat : rt_unit(face[static_cast<std::size_t>(t[k].n)]), own = dye[static_cast<std::size_t>(t[k].v)], col = own.x < 0 ? now.color : own, uv = t[k].t < 0 ? rt_v3{} : spot[static_cast<std::size_t>(t[k].t)];
          for (double x : {q.x, q.y, q.z, n.x, n.y, n.z, std::clamp(col.x, 0.0, 1.0), std::clamp(col.y, 0.0, 1.0), std::clamp(col.z, 0.0, 1.0), uv.x, uv.y}) points.push_back(static_cast<float>(x));
        }
      }
    }
  });
  for (const auto& [skin, points] : by) {
    m.parts.push_back({static_cast<int>(m.points.size() / RT_MESH_STEP), static_cast<int>(points.size() / RT_MESH_STEP), skin});
    m.points.insert(m.points.end(), points.begin(), points.end());
  }
  if (m.points.empty()) rt_fail(("ファイル「" + name + "」に、3D の形 (面) がありません。.obj のファイルを使ってください").c_str(), bid);
  all.push_back(std::move(m));
  return static_cast<int>(all.size()) - 1;
}
#endif

#ifdef RT_SDL3
#define RT_GL3_LIST(X) \
  X(unsigned, CreateShader, (unsigned)) X(void, ShaderSource, (unsigned, int, const char* const*, const int*)) X(void, CompileShader, (unsigned)) X(void, GetShaderiv, (unsigned, unsigned, int*)) \
  X(unsigned, CreateProgram, ()) X(void, AttachShader, (unsigned, unsigned)) X(void, LinkProgram, (unsigned)) X(void, GetProgramiv, (unsigned, unsigned, int*)) X(void, UseProgram, (unsigned)) \
  X(int, GetUniformLocation, (unsigned, const char*)) X(void, UniformMatrix4fv, (int, int, unsigned char, const float*)) X(void, Uniform3f, (int, float, float, float)) X(void, Uniform1f, (int, float)) X(void, Uniform1i, (int, int)) \
  X(void, GenBuffers, (int, unsigned*)) X(void, BindBuffer, (unsigned, unsigned)) X(void, BufferData, (unsigned, std::ptrdiff_t, const void*, unsigned)) \
  X(void, GenVertexArrays, (int, unsigned*)) X(void, BindVertexArray, (unsigned)) X(void, EnableVertexAttribArray, (unsigned)) X(void, VertexAttribPointer, (unsigned, int, unsigned, unsigned char, int, const void*)) X(void, VertexAttribDivisor, (unsigned, unsigned)) \
  X(void, GenFramebuffers, (int, unsigned*)) X(void, BindFramebuffer, (unsigned, unsigned)) X(void, FramebufferTexture2D, (unsigned, unsigned, unsigned, unsigned, int)) X(void, FramebufferRenderbuffer, (unsigned, unsigned, unsigned, unsigned)) X(unsigned, CheckFramebufferStatus, (unsigned)) \
  X(void, GenRenderbuffers, (int, unsigned*)) X(void, BindRenderbuffer, (unsigned, unsigned)) X(void, RenderbufferStorageMultisample, (unsigned, int, unsigned, int, int)) X(void, BlitFramebuffer, (int, int, int, int, int, int, int, int, unsigned, unsigned)) \
  X(void, GenTextures, (int, unsigned*)) X(void, BindTexture, (unsigned, unsigned)) X(void, ActiveTexture, (unsigned)) X(void, GenerateMipmap, (unsigned)) X(void, TexImage2D, (unsigned, int, int, int, int, int, unsigned, unsigned, const void*)) X(void, TexParameteri, (unsigned, unsigned, int)) \
  X(void, Enable, (unsigned)) X(void, Disable, (unsigned)) X(void, DepthMask, (unsigned char)) X(void, BlendFunc, (unsigned, unsigned)) X(void, PolygonOffset, (float, float)) X(void, Viewport, (int, int, int, int)) X(void, ClearColor, (float, float, float, float)) X(void, Clear, (unsigned)) \
  X(void, DrawArraysInstanced, (unsigned, int, int, int)) X(void, PixelStorei, (unsigned, int)) X(void, ReadPixels, (int, int, int, int, unsigned, unsigned, void*)) X(void, GetIntegerv, (unsigned, int*)) X(void, DrawBuffer, (unsigned)) X(void, ReadBuffer, (unsigned))

struct rt_scene_t {
  std::vector<std::vector<rt_shape_t>> solid = std::vector<std::vector<rt_shape_t>>(RT_MESHES); // すけない図形 (形の種類ごと)
  std::vector<std::pair<int, rt_shape_t>> clear;               // すける図形 (奥から順にかく)
  std::vector<rt_shape_t> send;
  bool tried = false, ready = false;
  SDL_Window* win = nullptr;
  SDL_GLContext ctx = nullptr;
  SDL_Texture* tex = nullptr;
  int w = 0, h = 0;
  std::size_t skins = 1; // GPU へ送った絵の数 (0 番は使わない)
  unsigned prog[2] = {}, shade[2] = {}, now = 0; // かき方と、影のかき方。[1] は絵のあるモデル用 (使うときに作る)。now は今使っているもの
  unsigned vao = 0, mesh = 0, inst = 0, fbo = 0, out = 0, rbo[3] = {}, sfbo = 0, stex = 0;
  std::vector<std::vector<rt_part_t>> parts; // 形の種類ごとの、点の始まりと数
  std::size_t models = 0;        // GPU へ送ったモデルの数
#define X(ret, name, args) ret (*name) args = nullptr;
  RT_GL3_LIST(X)
#undef X
};
RT_PART rt_scene_t& rt_scene() {
  static rt_scene_t s;
  return s;
}
// 形の点を作る。ここで作る形は、いつも白で、絵はない
RT_PART std::vector<float> rt_mesh_make(rt_scene_t& s) {
  std::vector<float> v;
  s.parts.assign(RT_MESHES, {rt_part_t{0, 0, 0}});
  const auto put = [&](rt_v3 p, rt_v3 n) { n = rt_unit(n); for (double k : {p.x, p.y, p.z, n.x, n.y, n.z, 1.0, 1.0, 1.0, 0.0, 0.0}) v.push_back(static_cast<float>(k)); };
  const auto begin = [&](int k) { s.parts[static_cast<std::size_t>(k)][0].first = static_cast<int>(v.size() / RT_MESH_STEP); };
  const auto end = [&](int k) { auto& p = s.parts[static_cast<std::size_t>(k)][0]; p.count = static_cast<int>(v.size() / RT_MESH_STEP) - p.first; };
  const double TAU = 6.283185307179586;
  begin(RT_BOX);
  for (int a = 0; a < 3; a++) for (int side = -1; side <= 1; side += 2) {
    const auto at = [&](double p, double q) { std::array<double, 3> r{}; r[static_cast<std::size_t>(a)] = side; r[static_cast<std::size_t>((a + 1) % 3)] = p; r[static_cast<std::size_t>((a + 2) % 3)] = q; return rt_v3{r[0], r[1], r[2]}; };
    for (const auto& [p, q] : {std::pair{-1, -1}, {1, -1}, {1, 1}, {-1, -1}, {1, 1}, {-1, 1}}) put(at(p, q) * 0.5, at(0, 0));
  }
  end(RT_BOX);
  begin(RT_BALL);
  const int M = 28, N = 16;
  const auto ball = [&](int i, int j) { const double a = TAU * i / M, b = TAU / 2 * j / N; return rt_v3{std::cos(a) * std::sin(b), std::cos(b), std::sin(a) * std::sin(b)}; };
  for (int j = 0; j < N; j++) for (int i = 0; i < M; i++) {
    const rt_v3 a = ball(i, j), b = ball(i + 1, j), c = ball(i + 1, j + 1), d = ball(i, j + 1);
    if (j > 0) for (rt_v3 p : {a, b, c}) put(p, p);
    if (j < N - 1) for (rt_v3 p : {a, c, d}) put(p, p);
  }
  end(RT_BALL);
  for (int k : {RT_CYLINDER, RT_CONE}) {
    begin(k);
    for (int i = 0; i < M; i++) {
      const rt_v3 a{std::cos(TAU * i / M), 0, std::sin(TAU * i / M)}, b{std::cos(TAU * (i + 1) / M), 0, std::sin(TAU * (i + 1) / M)}, up{0, 0.5, 0};
      if (k == RT_CYLINDER) {
        put(a - up, a); put(b - up, b); put(b + up, b); put(a - up, a); put(b + up, b); put(a + up, a);
        put(up, up); put(a + up, up); put(b + up, up);
      } else {
        const rt_v3 na = a + rt_v3{0, 1, 0}, nb = b + rt_v3{0, 1, 0};
        put(a - up, na); put(b - up, nb); put(up, na + nb);
      }
      put(up * -1, up * -1); put(a - up, up * -1); put(b - up, up * -1);
    }
    end(k);
  }
  begin(RT_TRI3);
  for (rt_v3 p : {rt_v3{0, 0, 0}, rt_v3{1, 0, 0}, rt_v3{0, 1, 0}}) put(p, {0, 0, 1});
  end(RT_TRI3);
  for (const auto& m : rt_models()) {
    s.parts.push_back(m.parts);
    for (auto& p : s.parts.back()) p.first += static_cast<int>(v.size() / RT_MESH_STEP);
    v.insert(v.end(), m.points.begin(), m.points.end());
  }
  s.models = rt_models().size();
  return v;
}
RT_PART unsigned rt_gl3_program(rt_scene_t& s, const char* vs, const char* fs) {
  const unsigned p = s.CreateProgram();
  int ok = 0;
  for (const auto& [kind, text] : {std::pair<unsigned, const char*>{0x8B31, vs}, {0x8B30, fs}}) {
    const unsigned sh = s.CreateShader(kind);
    s.ShaderSource(sh, 1, &text, nullptr);
    s.CompileShader(sh);
    s.GetShaderiv(sh, 0x8B81, &ok);
    if (!ok) return 0;
    s.AttachShader(p, sh);
  }
  s.LinkProgram(p);
  s.GetProgramiv(p, 0x8B82, &ok);
  return ok ? p : 0;
}
constexpr int RT_SHADE = 2048; // 影の絵の大きさ
#define RT_GL3_IN "layout(location=0) in vec3 p;layout(location=1) in vec3 n;layout(location=2) in vec3 c;layout(location=3) in vec3 X;layout(location=4) in vec3 Y;layout(location=5) in vec3 Z;layout(location=6) in vec4 col;layout(location=7) in vec3 dye;layout(location=8) in vec2 at;\n"
// skin: 絵をはるもの。絵のすけている所 (木の葉のすき間など) は、かかない
RT_PART void rt_scene_programs(rt_scene_t& s, int skin) {
  const std::string head = std::string("#version 330 core\n") + (skin ? "#define SKIN\n" : "");
  s.prog[skin] = rt_gl3_program(s, (head + RT_GL3_IN "uniform mat4 vp;uniform mat4 sp;uniform float texel;out vec3 w;out vec3 nn;out vec4 k;out vec4 q;out vec2 uv;"
    "void main(){uv=at;w=c+X*p.x+Y*p.y+Z*p.z;nn=X*(n.x/max(dot(X,X),1e-12))+Y*(n.y/max(dot(Y,Y),1e-12))+Z*(n.z/max(dot(Z,Z),1e-12));nn/=max(length(nn),1e-12);k=col.abgr*vec4(dye,1.);q=sp*vec4(w+nn*texel,1.);gl_Position=vp*vec4(w,1.);}").c_str(),
    (head + "in vec3 w;in vec3 nn;in vec4 k;in vec4 q;in vec2 uv;out vec4 o;uniform vec3 eye;uniform vec3 sun;uniform sampler2DShadow shade;uniform sampler2D skin;\n"
    "void main(){vec4 k2=k;\n#ifdef SKIN\nvec4 e=texture(skin,uv);if(e.a<.5)discard;k2.rgb*=e.rgb;\n#endif\n"
    "vec3 N=normalize(nn);if(dot(N,eye-w)<0.)N=-N;float d=max(dot(N,sun),0.),s=1.;vec3 t=q.xyz*.5+.5;"
    "if(d>0.&&all(greaterThan(t.xy,vec2(0.)))&&all(lessThan(t.xy,vec2(1.)))){s=0.;for(int i=0;i<4;i++)s+=texture(shade,vec3(t.xy+(vec2(i&1,i>>1)*1.5-.75)/2048.,min(t.z,1.)));s/=4.;}"
    "vec3 l=mix(vec3(.40,.41,.46),vec3(.56,.60,.68),N.y*.5+.5)+vec3(.62,.57,.48)*d*s;o=vec4(min(k2.rgb*l,1.)*k2.a,k2.a);}").c_str());
  s.shade[skin] = rt_gl3_program(s, (head + RT_GL3_IN "uniform mat4 sp;out vec2 uv;void main(){uv=at;gl_Position=sp*vec4(c+X*p.x+Y*p.y+Z*p.z,1.);}").c_str(),
    (head + "in vec2 uv;uniform sampler2D skin;\nvoid main(){\n#ifdef SKIN\nif(texture(skin,uv).a<.5)discard;\n#endif\n}").c_str());
}
RT_PART bool rt_scene_init(rt_scene_t& s) {
  if (s.tried) return s.ready;
  s.tried = true;
  SDL_GL_SetAttribute(SDL_GL_CONTEXT_MAJOR_VERSION, 3);
  SDL_GL_SetAttribute(SDL_GL_CONTEXT_MINOR_VERSION, 3);
  SDL_GL_SetAttribute(SDL_GL_CONTEXT_PROFILE_MASK, SDL_GL_CONTEXT_PROFILE_CORE);
  s.win = SDL_CreateWindow("CLatch3D", 1, 1, SDL_WINDOW_OPENGL | SDL_WINDOW_HIDDEN);
  if (s.win) s.ctx = SDL_GL_CreateContext(s.win);
  bool ok = s.ctx && SDL_GL_MakeCurrent(s.win, s.ctx);
#define X(ret, name, args) if (ok) ok = (s.name = reinterpret_cast<ret (*) args>(SDL_GL_GetProcAddress("gl" #name))) != nullptr;
  RT_GL3_LIST(X)
#undef X
  if (ok) {
    rt_scene_programs(s, 0);
    ok = s.prog[0] && s.shade[0];
  }
  if (ok) {
    const std::vector<float> v = rt_mesh_make(s);
    s.GenVertexArrays(1, &s.vao);
    s.BindVertexArray(s.vao);
    s.GenBuffers(1, &s.mesh);
    s.GenBuffers(1, &s.inst);
    s.BindBuffer(0x8892, s.mesh);
    s.BufferData(0x8892, static_cast<std::ptrdiff_t>(v.size() * sizeof(float)), v.data(), 0x88E4);
    for (unsigned i = 0; i < 9; i++) s.EnableVertexAttribArray(i);
    s.VertexAttribPointer(8, 2, 0x1406, 0, RT_MESH_STEP * 4, reinterpret_cast<const void*>(static_cast<std::uintptr_t>(36)));
    for (unsigned i : {0u, 1u, 7u}) s.VertexAttribPointer(i, 3, 0x1406, 0, RT_MESH_STEP * 4, reinterpret_cast<const void*>(static_cast<std::uintptr_t>((i == 7 ? 2 : i) * 12)));
    for (unsigned i = 2; i < 7; i++) s.VertexAttribDivisor(i, 1);
    s.GenFramebuffers(1, &s.fbo);
    s.GenFramebuffers(1, &s.out);
    s.GenRenderbuffers(3, s.rbo);
    s.GenTextures(1, &s.stex);
    s.BindTexture(0x0DE1, s.stex);
    s.TexImage2D(0x0DE1, 0, 0x81A6, RT_SHADE, RT_SHADE, 0, 0x1902, 0x1405, nullptr);
    for (const auto& [name, value] : {std::pair<unsigned, int>{0x2800, 0x2601}, {0x2801, 0x2601}, {0x2802, 0x812F}, {0x2803, 0x812F}, {0x884C, 0x884E}, {0x884D, 0x0203}}) s.TexParameteri(0x0DE1, name, value);
    s.GenFramebuffers(1, &s.sfbo);
    s.BindFramebuffer(0x8D40, s.sfbo);
    s.FramebufferTexture2D(0x8D40, 0x8D00, 0x0DE1, s.stex, 0);
    s.DrawBuffer(0);
    s.ReadBuffer(0);
    ok = s.CheckFramebufferStatus(0x8D40) == 0x8CD5;
  }
  if (!ok) std::fprintf(stderr, "3D の図形をかけません。この PC では OpenGL 3.3 が使えません\n");
  return s.ready = ok;
}
// 画面と同じ大きさの、かく場所を用意する
RT_PART bool rt_scene_size(rt_scene_t& s, SDL_Renderer* ren, int w, int h) {
  if (s.tex && s.w == w && s.h == h) return true;
  if (s.tex) SDL_DestroyTexture(s.tex);
  s.w = w;
  s.h = h;
  s.tex = SDL_CreateTexture(ren, SDL_PIXELFORMAT_ARGB8888, SDL_TEXTUREACCESS_STREAMING, w, h);
  if (!s.tex) return false;
  SDL_SetTextureScaleMode(s.tex, SDL_SCALEMODE_NEAREST);
  SDL_SetTextureBlendMode(s.tex, SDL_BLENDMODE_BLEND_PREMULTIPLIED);
  int most = 0;
  s.GetIntegerv(0x8D57, &most);
  const int smooth = std::min(4, most); // ふちのぎざぎざを、なめらかにする
  for (const auto& [i, form, n] : {std::tuple<int, unsigned, int>{0, 0x8058, smooth}, {1, 0x81A6, smooth}, {2, 0x8058, 0}}) {
    s.BindRenderbuffer(0x8D41, s.rbo[i]);
    s.RenderbufferStorageMultisample(0x8D41, n, form, w, h);
  }
  s.BindFramebuffer(0x8D40, s.out);
  s.FramebufferRenderbuffer(0x8D40, 0x8CE0, 0x8D41, s.rbo[2]);
  s.BindFramebuffer(0x8D40, s.fbo);
  s.FramebufferRenderbuffer(0x8D40, 0x8CE0, 0x8D41, s.rbo[0]);
  s.FramebufferRenderbuffer(0x8D40, 0x8D00, 0x8D41, s.rbo[1]);
  return s.CheckFramebufferStatus(0x8D40) == 0x8CD5;
}
// how: かき方 2 つ (s.prog か s.shade)
RT_PART void rt_scene_draw(rt_scene_t& s, const unsigned* how, std::size_t k, std::size_t from, std::size_t n) {
  if (!n) return;
  for (unsigned i = 0; i < 4; i++) s.VertexAttribPointer(2 + i, 3, 0x1406, 0, sizeof(rt_shape_t), reinterpret_cast<const void*>(from * sizeof(rt_shape_t) + i * 12));
  s.VertexAttribPointer(6, 4, 0x1401, 1, sizeof(rt_shape_t), reinterpret_cast<const void*>(from * sizeof(rt_shape_t) + 48));
  for (const rt_part_t& p : s.parts[k]) {
    const unsigned use = how[p.skin ? 1 : 0];
    if (s.now != use) s.UseProgram(s.now = use);
    if (p.skin) s.BindTexture(0x0DE1, rt_skins()[static_cast<std::size_t>(p.skin)].id);
    s.DrawArraysInstanced(0x0004, p.first, p.count, static_cast<int>(n));
  }
}
RT_PART void rt_scene_clear(rt_scene_t& s) {
  for (auto& v : s.solid) v.clear();
  s.clear.clear();
}
// ためた図形を捨てる (画面を全部消したとき)
RT_PART void rt_3d_drop(rt_sdl_t& g) {
  g.scene = false;
  g.dots = 0;
  rt_scene_clear(rt_scene());
}
// ためた図形を 1 枚の絵にして、画面へ重ねる
RT_PART void rt_3d_show(rt_sdl_t& g) {
  g.scene = false;
  g.dots = 0;
  auto& s = rt_scene();
  SDL_Window* const win0 = SDL_GL_GetCurrentWindow();
  const SDL_GLContext ctx0 = SDL_GL_GetCurrentContext();
  const int w = static_cast<int>(g.sw), h = static_cast<int>(g.sh);
  bool ok = rt_scene_init(s) && SDL_GL_MakeCurrent(s.win, s.ctx) && rt_scene_size(s, g.ren, w, h);
  void* px = nullptr;
  int pitch = 0;
  if (ok) {
    const rt_cam_t& c = rt_cam();
    const rt_view_t v = rt_view_of(c);
    const auto fl = [](double x) { return static_cast<float>(x); };
    // カメラの行列。上下は、画像の 1 行目が上になるように裏返しておく
    const double gap = rt_long(c.look - c.eye), near = std::clamp(gap * 0.01, 0.02, 1.0), far = std::max(1000.0, gap * 20), a = (far + near) / (near - far), b = 2 * far * near / (near - far);
    const rt_v3 rx = v.right * (1 / v.tx), uy = v.up * (-1 / v.ty), f = v.front;
    const float vp[16] = {fl(rx.x), fl(uy.x), fl(-a * f.x), fl(f.x), fl(rx.y), fl(uy.y), fl(-a * f.y), fl(f.y), fl(rx.z), fl(uy.z), fl(-a * f.z), fl(f.z),
                          fl(-rt_dot(rx, c.eye)), fl(-rt_dot(uy, c.eye)), fl(a * rt_dot(f, c.eye) + b), fl(-rt_dot(f, c.eye))};
    // 光の側から見た行列。見ている所のまわりを、影の絵 1 枚に入れる。1 マスずつ動かすと、カメラが動いても影がちらつかない
    const double wide = std::max(1.0, rt_long(c.look - c.eye) * 1.5), step = 2 * wide / RT_SHADE;
    const rt_v3 sun = rt_unit(c.sun), sr = rt_unit(rt_cross(std::abs(sun.y) > 0.999 ? rt_v3{0, 0, 1} : rt_v3{0, 1, 0}, sun)), su = rt_cross(sun, sr);
    const double ox = std::floor(rt_dot(sr, c.look) / step) * step, oy = std::floor(rt_dot(su, c.look) / step) * step, oz = rt_dot(sun, c.look), k = 1 / wide, kz = -1 / (4 * wide);
    const float sp[16] = {fl(sr.x * k), fl(su.x * k), fl(sun.x * kz), 0, fl(sr.y * k), fl(su.y * k), fl(sun.y * kz), 0, fl(sr.z * k), fl(su.z * k), fl(sun.z * kz), 0, fl(-ox * k), fl(-oy * k), fl(-oz * kz), 1};
    // すける図形は、奥から順に
    const auto deep = [&](const rt_shape_t& p) { return rt_dot({p.c[0], p.c[1], p.c[2]}, f); };
    std::stable_sort(s.clear.begin(), s.clear.end(), [&](const auto& p, const auto& q) { return deep(p.second) > deep(q.second); });
    s.send.clear();
    std::vector<std::size_t> from(s.solid.size());
    for (std::size_t i = 0; i < s.solid.size(); i++) { from[i] = s.send.size(); s.send.insert(s.send.end(), s.solid[i].begin(), s.solid[i].end()); }
    const std::size_t rest = s.send.size();
    for (const auto& p : s.clear) s.send.push_back(p.second);
    s.BindVertexArray(s.vao);
    if (s.models != rt_models().size()) { // モデルがふえたときだけ、形を送りなおす
      const std::vector<float> all = rt_mesh_make(s);
      s.BindBuffer(0x8892, s.mesh);
      s.BufferData(0x8892, static_cast<std::ptrdiff_t>(all.size() * sizeof(float)), all.data(), 0x88E4);
    }
    for (; s.skins < rt_skins().size(); s.skins++) { // まだ GPU へ送っていない絵
      if (!s.prog[1]) {
        rt_scene_programs(s, 1);
        if (!s.prog[1]) s.prog[1] = s.prog[0];
        if (!s.shade[1]) s.shade[1] = s.shade[0];
      }
      rt_skin_t& k = rt_skins()[s.skins];
      if (!k.w) continue; // 読めなかった絵
      s.GenTextures(1, &k.id);
      s.BindTexture(0x0DE1, k.id);
      s.TexImage2D(0x0DE1, 0, 0x8058, k.w, k.h, 0, 0x1908, 0x1401, k.rgba.data());
      s.GenerateMipmap(0x0DE1);
      s.TexParameteri(0x0DE1, 0x2801, 0x2703);
      s.TexParameteri(0x0DE1, 0x2800, k.w <= 64 && k.h <= 64 ? 0x2600 : 0x2601); // 小さな絵は、ドットをくっきり見せる
      std::vector<std::uint8_t>().swap(k.rgba);
    }
    s.BindBuffer(0x8892, s.inst);
    s.BufferData(0x8892, static_cast<std::ptrdiff_t>(s.send.size() * sizeof(rt_shape_t)), s.send.data(), 0x88E0);
    const int hows = rt_skins().size() > 1 ? 2 : 1;
    const auto solids = [&](const unsigned* how) { for (std::size_t i = 0; i < s.solid.size(); i++) rt_scene_draw(s, how, i, from[i], s.solid[i].size()); };
    s.Enable(0x0B71);
    s.DepthMask(1);
    s.Disable(0x0BE2);
    // 1. 光の側から見て、いちばん近い所を記録する
    s.BindFramebuffer(0x8D40, s.sfbo);
    s.Viewport(0, 0, RT_SHADE, RT_SHADE);
    s.Clear(0x0100);
    for (int i = 0; i < hows; i++) {
      s.UseProgram(s.now = s.shade[i]);
      s.UniformMatrix4fv(s.GetUniformLocation(s.now, "sp"), 1, 0, sp);
      if (i) s.Uniform1i(s.GetUniformLocation(s.now, "skin"), 1);
    }
    s.ActiveTexture(0x84C1); // モデルの絵は 1 番、影の絵は 0 番
    s.Enable(0x864F);
    s.Enable(0x8037);
    s.PolygonOffset(1.5f, 2.0f);
    solids(s.shade);
    s.Disable(0x8037);
    s.Disable(0x864F);
    // 2. カメラから見てかく。光から見て、いちばん近い所より奥なら影
    s.BindFramebuffer(0x8D40, s.fbo);
    s.Viewport(0, 0, w, h);
    s.ClearColor(0, 0, 0, 0);
    s.Clear(0x4100);
    s.ActiveTexture(0x84C0);
    s.BindTexture(0x0DE1, s.stex);
    s.ActiveTexture(0x84C1);
    for (int i = 0; i < hows; i++) {
      s.UseProgram(s.now = s.prog[i]);
      if (i) s.Uniform1i(s.GetUniformLocation(s.now, "skin"), 1);
      s.UniformMatrix4fv(s.GetUniformLocation(s.now, "vp"), 1, 0, vp);
      s.UniformMatrix4fv(s.GetUniformLocation(s.now, "sp"), 1, 0, sp);
      s.Uniform3f(s.GetUniformLocation(s.now, "eye"), fl(c.eye.x), fl(c.eye.y), fl(c.eye.z));
      s.Uniform3f(s.GetUniformLocation(s.now, "sun"), fl(sun.x), fl(sun.y), fl(sun.z));
      s.Uniform1f(s.GetUniformLocation(s.now, "texel"), fl(step * 1.5));
      s.Uniform1i(s.GetUniformLocation(s.now, "shade"), 0);
    }
    solids(s.prog);
    if (!s.clear.empty()) {
      s.Enable(0x0BE2);
      s.BlendFunc(1, 0x0303);
      s.DepthMask(0);
      for (std::size_t i = 0, j; i < s.clear.size(); i = j) {
        for (j = i + 1; j < s.clear.size() && s.clear[j].first == s.clear[i].first;) j++;
        rt_scene_draw(s, s.prog, static_cast<std::size_t>(s.clear[i].first), rest + i, j - i);
      }
      s.DepthMask(1);
    }
    s.ActiveTexture(0x84C0);
    s.BindFramebuffer(0x8CA8, s.fbo);
    s.BindFramebuffer(0x8CA9, s.out);
    s.BlitFramebuffer(0, 0, w, h, 0, 0, w, h, 0x4000, 0x2600);
    s.BindFramebuffer(0x8CA8, s.out);
    ok = SDL_LockTexture(s.tex, nullptr, &px, &pitch);
    if (ok) {
      s.PixelStorei(0x0D02, pitch / 4);
      s.ReadPixels(0, 0, w, h, 0x80E1, 0x8367, px);
    }
  }
  if (win0 || ctx0) SDL_GL_MakeCurrent(win0, ctx0);
  if (ok) {
    SDL_UnlockTexture(s.tex);
    rt_do_clear_if_needed(g);
    rt_ensure_pen_target(g);
    SDL_RenderTexture(g.ren, s.tex, nullptr, nullptr);
  }
  rt_scene_clear(s);
}
RT_PART void rt_3d_add(int k, rt_v3 c, rt_v3 x, rt_v3 y, rt_v3 z, std::uint32_t color) {
  if (rt_closed || !(color & 0xFF) || !std::isfinite(rt_dot(c, c) + rt_dot(x, x) + rt_dot(y, y) + rt_dot(z, z))) return;
  auto& g = rt_g();
  if (!g.scene) {
    rt_flush_batch(g); // 先にかいた 2D の図形は、下になる
    g.scene = true;
    g.dots = rt_sdl_t::MAX_DOTS + 1; // 次に 2D の図形をかくときに、rt_end_dots か rt_dots_to_px が rt_3d_show を呼ぶ
  }
  const auto fl = [](double v) { return static_cast<float>(v); };
  const rt_shape_t s{{fl(c.x), fl(c.y), fl(c.z)}, {fl(x.x), fl(x.y), fl(x.z)}, {fl(y.x), fl(y.y), fl(y.z)}, {fl(z.x), fl(z.y), fl(z.z)}, color};
  auto& solid = rt_scene().solid;
  if (static_cast<std::size_t>(k) >= solid.size()) solid.resize(static_cast<std::size_t>(k) + 1);
  if ((color & 0xFF) == 0xFF) solid[static_cast<std::size_t>(k)].push_back(s);
  else rt_scene().clear.emplace_back(k, s);
}
// カメラや光を変えるときは、そこまでに置いた分を先にかく
RT_PART void rt_3d_cut(const std::string&) {
  if (!rt_closed && rt_g().scene) rt_3d_show(rt_g());
}
#define RT_3D_SAY(name, ...) ((void)0)
#else
RT_PART void rt_3d_add(int, rt_v3, rt_v3, rt_v3, rt_v3, std::uint32_t) {}
// 確認用: 置いた図形を、2D の図形と同じ列に文字で出す
RT_PART void rt_3d_cut(const std::string& s) { rt_emit(RT_SHAPE3).text = s; }
RT_PART std::string rt_3d_text(const char* name, std::initializer_list<double> v, std::uint32_t color) {
  std::string s = name;
  for (double x : v) s += " " + rt_fmt(x);
  char buf[16];
  std::snprintf(buf, sizeof buf, " %08X", static_cast<unsigned>(color));
  return s + buf;
}
#define RT_3D_SAY(name, ...) rt_3d_cut(rt_3d_text(name, __VA_ARGS__))
#endif
RT_PART std::string rt_3d_line(const char* name, double a, double b, double c) {
  std::string s = name;
#ifndef RT_SDL3
  for (double x : {a, b, c}) s += " " + rt_fmt(x);
#else
  (void)a; (void)b; (void)c;
#endif
  return s;
}

RT_PART void rt_camera3d(double x, double y, double z, double lx, double ly, double lz, const char* bid) {
  if (!(rt_long(rt_v3{lx, ly, lz} - rt_v3{x, y, z}) > 0)) rt_fail("カメラの場所と、見る所が同じです。別の場所にしてください", bid);
  rt_3d_cut(rt_3d_line("camera3d", x, y, z) + rt_3d_line("", lx, ly, lz));
  rt_cam().eye = {x, y, z};
  rt_cam().look = {lx, ly, lz};
}
RT_PART void rt_camera3d_angle(double deg, const char* bid) {
  if (!(deg >= 1 && deg <= 170)) rt_fail("カメラの広さは 1〜170 度にしてください", bid);
  rt_3d_cut(rt_3d_line("camera3d_angle", deg, 0, 0));
  rt_cam().angle = deg;
}
RT_PART void rt_light3d(double x, double y, double z, const char* bid) {
  if (!(rt_long({x, y, z}) > 0)) rt_fail("光の向きが 0, 0, 0 です。どれかを 0 でない数にしてください", bid);
  rt_3d_cut(rt_3d_line("light3d", x, y, z));
  rt_cam().sun = {x, y, z};
}
RT_PART void rt_box3d(double x, double y, double z, double w, double h, double d, std::uint32_t color, const char* bid) {
  rt_size(w, bid); rt_size(h, bid); rt_size(d, bid);
  RT_3D_SAY("box3d", {x, y, z, w, h, d}, color);
  rt_3d_add(RT_BOX, {x, y, z}, {w, 0, 0}, {0, h, 0}, {0, 0, d}, color);
}
struct rt_turn_t { // 回したあとの、右・上・手前の向き
  rt_v3 x, y, z;
};
RT_PART rt_turn_t rt_turn(double yaw, double pitch, double roll) {
  const double cy = std::cos(yaw), sy = std::sin(yaw), cp = std::cos(pitch), sp = std::sin(pitch), cr = std::cos(roll), sr = std::sin(roll);
  const rt_v3 a{cy, 0, -sy}, b{sy * sp, cp, cy * sp}, c{sy * cp, -sp, cy * cp};
  return {a * cr + b * sr, b * cr - a * sr, c};
}
// 横の向き (上から見て反時計回り) → 上下のかたむき (手前が下がる) → 左右のかたむき (左が下がる)
RT_PART void rt_box3d_rad(double x, double y, double z, double w, double h, double d, double yaw, double pitch, double roll, std::uint32_t color, const char* bid) {
  rt_size(w, bid); rt_size(h, bid); rt_size(d, bid);
  RT_3D_SAY("box3d_rad", {x, y, z, w, h, d, yaw, pitch, roll}, color);
  const rt_turn_t t = rt_turn(yaw, pitch, roll);
  rt_3d_add(RT_BOX, {x, y, z}, t.x * w, t.y * h, t.z * d, color);
}
#ifdef RT_MODELS
// ファイルのモデル。size は、ファイルに書いてある大きさの何倍か
RT_PART void rt_model3d_rad(const rt_str& file, double x, double y, double z, double size, double yaw, double pitch, double roll, std::uint32_t color, const char* bid) {
  rt_size(size, bid);
  const std::string name(file);
  const int model = rt_model_load(name, bid);
  RT_3D_SAY(("model3d_rad " + name).c_str(), {x, y, z, size, yaw, pitch, roll}, color);
  const rt_turn_t t = rt_turn(yaw, pitch, roll);
  rt_3d_add(RT_MESHES + model, {x, y, z}, t.x * size, t.y * size, t.z * size, color);
}
RT_PART void rt_model3d(const rt_str& file, double x, double y, double z, double size, double yaw, const char* bid) {
  rt_model3d_rad(file, x, y, z, size, yaw, 0, 0, 0xFFFFFFFFu, bid);
}
#endif
RT_PART void rt_ball3d(double x, double y, double z, double r, std::uint32_t color, const char* bid) {
  rt_size(r, bid);
  RT_3D_SAY("ball3d", {x, y, z, r}, color);
  rt_3d_add(RT_BALL, {x, y, z}, {r, 0, 0}, {0, r, 0}, {0, 0, r}, color);
}
RT_PART void rt_cylinder3d(double x, double y, double z, double r, double h, std::uint32_t color, const char* bid) {
  rt_size(r, bid); rt_size(h, bid);
  RT_3D_SAY("cylinder3d", {x, y, z, r, h}, color);
  rt_3d_add(RT_CYLINDER, {x, y, z}, {r, 0, 0}, {0, h, 0}, {0, 0, r}, color);
}
RT_PART void rt_cone3d(double x, double y, double z, double r, double h, std::uint32_t color, const char* bid) {
  rt_size(r, bid); rt_size(h, bid);
  RT_3D_SAY("cone3d", {x, y, z, r, h}, color);
  rt_3d_add(RT_CONE, {x, y, z}, {r, 0, 0}, {0, h, 0}, {0, 0, r}, color);
}
RT_PART void rt_line3d(double x1, double y1, double z1, double x2, double y2, double z2, double w, std::uint32_t color, const char* bid) {
  rt_size(w, bid);
  RT_3D_SAY("line3d", {x1, y1, z1, x2, y2, z2, w}, color);
  const rt_v3 a{x1, y1, z1}, b{x2, y2, z2}, v = b - a;
  if (!(rt_long(v) > 0)) return;
  const rt_v3 x = rt_unit(rt_cross(v, std::abs(v.y) > rt_long(v) * 0.9 ? rt_v3{1, 0, 0} : rt_v3{0, 1, 0})), z = rt_unit(rt_cross(x, v));
  rt_3d_add(RT_CYLINDER, (a + b) * 0.5, x * (w / 2), v, z * (w / 2), color);
}
RT_PART void rt_triangle3d(double x1, double y1, double z1, double x2, double y2, double z2, double x3, double y3, double z3, std::uint32_t color, const char*) {
  RT_3D_SAY("triangle3d", {x1, y1, z1, x2, y2, z2, x3, y3, z3}, color);
  const rt_v3 a{x1, y1, z1}, u = rt_v3{x2, y2, z2} - a, v = rt_v3{x3, y3, z3} - a;
  rt_3d_add(RT_TRI3, a, u, v, rt_unit(rt_cross(u, v)), color);
}

// 3D の場所が、画面のどこに見えるか。カメラより後ろなら、画面の外 (-100000) にする
RT_PART rt_v3 rt_to_screen(double x, double y, double z) {
  const rt_view_t v = rt_view_of(rt_cam());
  const rt_v3 p = rt_v3{x, y, z} - rt_cam().eye;
  const double far = rt_dot(p, v.front);
  if (!(far > 0.01)) return {-100000, -100000, far};
  return {(rt_dot(p, v.right) / (far * v.tx) + 1) / 2 * rt_st().w, (1 - rt_dot(p, v.up) / (far * v.ty)) / 2 * rt_st().h, far};
}
RT_PART double rt_screen3d_x(double x, double y, double z, const char*) { return rt_to_screen(x, y, z).x; }
RT_PART double rt_screen3d_y(double x, double y, double z, const char*) { return rt_to_screen(x, y, z).y; }
// 画面の点が指している、高さ y の平らな所。空を指しているときは、遠くの所にする
RT_PART rt_v3 rt_to_ground(double sx, double sy, double y) {
  const rt_cam_t& c = rt_cam();
  const rt_view_t v = rt_view_of(c);
  rt_v3 d = v.front + v.right * ((2 * sx / std::max(1, rt_st().w) - 1) * v.tx) + v.up * ((1 - 2 * sy / std::max(1, rt_st().h)) * v.ty);
  const double most = std::max(1000.0, rt_long(c.look - c.eye) * 20) / rt_long(d), t = (y - c.eye.y) / d.y;
  d = c.eye + d * (t >= 0 && t < most ? t : most);
  return d;
}
RT_PART double rt_ground3d_x(double sx, double sy, double y, const char*) { return rt_to_ground(sx, sy, y).x; }
RT_PART double rt_ground3d_z(double sx, double sy, double y, const char*) { return rt_to_ground(sx, sy, y).z; }
