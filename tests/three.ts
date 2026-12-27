// 3D の図形 (runtime/rt_3d.hpp) を本当に画面へかいて、画素で確かめる。
// 実行: node tests/three.ts (g++ と SDL3 と OpenGL 3.3 が必要。窓は出ない)
import { makePng } from "./png_util.ts";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const cpp = String.raw`
#include "rt.hpp"
typedef std::vector<std::uint32_t> Pic;
static Pic shot() { auto& g = rt_g(); rt_backend_flush(); SDL_SetRenderTarget(g.ren, g.pen); SDL_Surface* s = SDL_RenderReadPixels(g.ren, nullptr); SDL_Surface* t = SDL_ConvertSurface(s, SDL_PIXELFORMAT_RGBA8888); Pic v; for (int y = 0; y < t->h; y++) { auto* p = reinterpret_cast<std::uint32_t*>(static_cast<char*>(t->pixels) + y * t->pitch); v.insert(v.end(), p, p + t->w); } SDL_DestroySurface(s); SDL_DestroySurface(t); SDL_SetRenderTarget(g.ren, nullptr); g.targetIsPen = false; return v; }
static std::uint32_t at(const Pic& p, double x, double y) { return p[static_cast<std::size_t>(y) * rt_st().w + static_cast<std::size_t>(x)]; }
static int r(std::uint32_t c) { return c >> 24; }
static int g(std::uint32_t c) { return c >> 16 & 255; }
static int b(std::uint32_t c) { return c >> 8 & 255; }
static int differ(const Pic& a, const Pic& b) { int n = 0; for (std::size_t i = 0; i < a.size(); i++) n += a[i] != b[i]; return n; }
static void ok(const char* name, bool good, std::string more = "") { std::printf("%s %s %s\n", good ? "OK" : "NG", name, good ? "" : more.c_str()); }
static std::string hex(std::uint32_t c) { char s[16]; std::snprintf(s, sizeof s, "%08X", static_cast<unsigned>(c)); return s; }
static double sx(double x, double y, double z) { return rt_screen3d_x(x, y, z, "b"); }
static double sy(double x, double y, double z) { return rt_screen3d_y(x, y, z, "b"); }
int main(int argc, char**) {
  rt_stage_enable(640, 480);
  if (argc > 1) { // いちばん最初の 1 枚が、絵つきのモデル
    rt_camera3d(0, 0, 6, 0, 0, 0, "b"); rt_clear_all("b"); rt_model3d("skin.obj", 0, 0, 0, 2, 0, "b"); const Pic a = shot(); const auto lt = at(a, sx(-0.5, 0.5, 0), sy(-0.5, 0.5, 0)), rb = at(a, sx(0.5, -0.5, 0), sy(0.5, -0.5, 0));
    ok("最初の 1 枚から、モデルの絵が出る", r(lt) > 90 && g(lt) < 30 && rb == 0, hex(lt) + " " + hex(rb));
    return 0;
  }
  rt_camera3d(0, 6, 10, 0, 0, 0, "b");
  rt_clear_all("b"); rt_box3d(0, 0.5, 2, 2, 1, 0.5, 0xFF0000FF, "b"); rt_box3d(0, 1, 0, 3, 2, 0.5, 0x0000FFFF, "b"); Pic a = shot();
  rt_clear_all("b"); rt_box3d(0, 1, 0, 3, 2, 0.5, 0x0000FFFF, "b"); rt_box3d(0, 0.5, 2, 2, 1, 0.5, 0xFF0000FF, "b"); Pic c = shot();
  ok("前後の重なりは、置く順番に関係ない", !differ(a, c), std::to_string(differ(a, c)));
  { const auto p = at(a, sx(0, 0.5, 2.25), sy(0, 0.5, 2.25)), q = at(a, sx(0, 1.8, 0.25), sy(0, 1.8, 0.25)); ok("手前が赤、奥が青", r(p) > 90 && b(p) < 30 && b(q) > 90 && r(q) < 30, hex(p) + " " + hex(q)); }
  ok("何もない所は、すけたまま", at(a, 5, 5) == 0, hex(at(a, 5, 5)));
  rt_clear_all("b"); rt_light3d(1, 1, 0, "b"); rt_box3d(0, -0.5, 0, 20, 1, 20, 0xFFFFFFFF, "b"); a = shot(); rt_clear_all("b"); rt_box3d(0, -0.5, 0, 20, 1, 20, 0xFFFFFFFF, "b"); rt_box3d(0, 0.5, 0, 1, 1, 1, 0x00FF00FF, "b"); c = shot();
  { const auto lit = at(a, sx(-1, 0, 0), sy(-1, 0, 0)), dark = at(c, sx(-1, 0, 0), sy(-1, 0, 0)), other = at(c, sx(1.2, 0, 0), sy(1.2, 0, 0)); ok("影は、光の反対側にできる", r(dark) < r(lit) - 40 && other == at(a, sx(1.2, 0, 0), sy(1.2, 0, 0)), hex(lit) + " " + hex(dark) + " " + hex(other)); }
  rt_clear_all("b"); rt_box3d(0, -0.5, 0, 20, 1, 20, 0xFFFFFFFF, "b"); rt_box3d(0, 0.5, 0, 1, 1, 1, 0x00FF0080, "b"); c = shot();
  ok("すける図形は、影を作らない", at(c, sx(-1, 0, 0), sy(-1, 0, 0)) == at(a, sx(-1, 0, 0), sy(-1, 0, 0)));
  { const auto p = at(c, sx(0, 0.5, 0.5), sy(0, 0.5, 0.5)); ok("すける図形の後ろが見える", r(p) > 60 && g(p) > r(p) + 20, hex(p)); }
  rt_clear_all("b"); rt_fill_rect(0, 0, 640, 480, 0x102030FF, "b"); rt_box3d(0, 0, 0, 2, 2, 2, 0xFF0000FF, "b"); rt_fill_rect(315, 235, 10, 10, 0x00FF00FF, "b"); rt_fill_rect(320, 250, 1, 1, 0x123456FF, "b"); a = shot();
  ok("2D は、かいた順に上下になる", at(a, 5, 5) == 0x102030FFu && at(a, 320, 240) == 0x00FF00FFu && at(a, 320, 250) == 0x123456FFu && r(at(a, 320, 260)) > 90, hex(at(a, 5, 5)) + " " + hex(at(a, 320, 240)) + " " + hex(at(a, 320, 250)) + " " + hex(at(a, 320, 260)));
  rt_clear_all("b"); rt_box3d(0, 0, 0, 2, 2, 2, 0xFF0000FF, "b"); for (int i = 0; i < 5000; i++) rt_fill_rect(i % 640, i / 640, 1, 1, 0x00FF00FF, "b"); a = shot();
  ok("3D のあとに、たくさんの点", at(a, 0, 0) == 0x00FF00FFu && at(a, 639, 6) == 0x00FF00FFu && at(a, 639, 8) == 0 && r(at(a, 320, 240)) > 90);
  rt_box3d(0, 0, 0, 9, 9, 9, 0x00FF00FF, "b"); rt_clear_all("b"); a = shot(); { int ink = 0; for (auto x : a) ink += x != 0; ok("全部消すと、まだかいていない 3D も消える", !ink, std::to_string(ink)); }
  rt_clear_all("b"); rt_box3d(0, 0, 0, 1, 1, 1, 0xFF0000FF, "b"); rt_camera3d(100, 6, 10, 100, 0, 0, "b"); rt_ball3d(103, 0, 0, 1, 0x0000FFFF, "b"); a = shot();
  { const auto p = at(a, 320, 240), q = at(a, sx(103, 0, 0), sy(103, 0, 0)); ok("カメラを変えると、前のカメラの分に重なる", r(p) > 90 && b(q) > 90, hex(p) + " " + hex(q)); }
  { double worst = 0; rt_camera3d(3, 7, 9, 1, 0, -2, "b"); for (int i = 0; i < 40; i++) { const double x = i % 7 - 3, z = i % 5 - 3, y = i % 3 * 0.5; const double px = sx(x, y, z), py = sy(x, y, z); worst = std::max({worst, std::abs(rt_ground3d_x(px, py, y, "b") - x), std::abs(rt_ground3d_z(px, py, y, "b") - z)}); } ok("画面の場所と地面の場所は、行って戻ると同じ", worst < 1e-9, std::to_string(worst)); }
  { const double x = rt_ground3d_x(320, -4000, 0, "b"); ok("空を指しても、数になる", std::isfinite(x)); }
  for (int k = 0; k < 6; k++) { rt_camera3d(0, 6, 10, 0, 0, 0, "b"); rt_clear_all("b"); if (k == 0) rt_ball3d(0, 0, 0, 1, 0xFF0000FF, "b"); if (k == 1) rt_cylinder3d(0, 0, 0, 1, 1, 0xFF0000FF, "b"); if (k == 2) rt_cone3d(0, 0, 0, 1, 2, 0xFF0000FF, "b"); if (k == 3) rt_line3d(-1, 0, 0, 1, 0, 0, 0.4, 0xFF0000FF, "b"); if (k == 4) rt_triangle3d(-1, -1, 0, 1, -1, 0, 0, 1, 0, 0xFF0000FF, "b"); if (k == 5) rt_box3d_rad(0, 0, 0, 1, 1, 1, 0.6, 0.3, 0.2, 0xFF0000FF, "b"); a = shot(); ok(("形 " + std::to_string(k)).c_str(), r(at(a, 320, 240)) > 60, hex(at(a, 320, 240))); }
  rt_clear_all("b"); rt_box3d_rad(0, 0, 0, 4, 0.4, 0.4, 0.7853981633974483, 0, 0, 0xFF0000FF, "b"); a = shot();
  ok("横の向きは、上から見て反時計回り", r(at(a, sx(1, 0, -1), sy(1, 0, -1))) > 60 && at(a, sx(1, 0, 1), sy(1, 0, 1)) == 0);
  // ファイルのモデル。cube.obj は「3D の箱」と同じ形で、四角の分け方と面の順番も同じ (材料の色つき。順番が違うと、輪郭の画素が 1 つ変わることがある)、tri.obj は点の色と、うしろから数える番号
  rt_camera3d(3, 4, 6, 0, 0, 0, "b"); rt_clear_all("b"); rt_box3d(0, 0, 0, 2, 2, 2, 0xFF8040FF, "b"); a = shot();
  rt_clear_all("b"); rt_model3d("cube.obj", 0, 0, 0, 2, 0, "b"); c = shot(); ok("モデルの箱は、3D の箱と同じ絵", !differ(a, c), std::to_string(differ(a, c)));
  rt_clear_all("b"); rt_box3d_rad(0.5, 0, 0, 1, 1, 1, 0.6, 0.3, 0.2, 0xFF8040FF, "b"); a = shot();
  rt_clear_all("b"); rt_model3d_rad("cube.obj", 0.5, 0, 0, 1, 0.6, 0.3, 0.2, 0xFFFFFFFF, "b"); c = shot(); ok("モデルの回り方は、回した箱と同じ", !differ(a, c), std::to_string(differ(a, c)));
  rt_clear_all("b"); rt_model3d("sub/tri.obj", 0, 0, 0, 1, 0, "b"); rt_ball3d(3, 0, 0, 0.5, 0x0000FFFF, "b"); a = shot();
  { const auto p = at(a, sx(-0.8, -0.8, 0), sy(-0.8, -0.8, 0)), q = at(a, sx(0.8, -0.8, 0), sy(0.8, -0.8, 0)), t = at(a, sx(3, 0, 0), sy(3, 0, 0)); ok("モデルをあとから足しても、点の色とほかの形が正しい", r(p) > 90 && g(p) < 60 && g(q) > 90 && r(q) < 60 && b(t) > 60 && r(t) < 60, hex(p) + " " + hex(q) + " " + hex(t)); }
  rt_clear_all("b"); rt_model3d_rad("cube.obj", 0, 0, 0, 2, 0, 0, 0, 0xFFFFFF80, "b"); a = shot(); { const int k = static_cast<int>(at(a, 320, 240) & 255); ok("半透明のモデル", k > 100 && k < 200, std::to_string(k)); }
  ok("同じファイルは 1 回だけ読む", rt_models().size() == 2, std::to_string(rt_models().size()));
  // 絵: 左上 赤・右上 緑・左下 青・右下 すけている。こちらを向いた 2×2 の板にはる
  rt_camera3d(0, 0, 6, 0, 0, 0, "b"); rt_light3d(0, 0, 1, "b"); rt_clear_all("b"); rt_box3d(0, 0, -3, 9, 9, 0.1, 0xFFFFFFFF, "b"); rt_model3d("skin.obj", 0, 0, 0, 2, 0, "b"); a = shot();
  { const auto lt = at(a, sx(-0.5, 0.5, 0), sy(-0.5, 0.5, 0)), rt = at(a, sx(0.5, 0.5, 0), sy(0.5, 0.5, 0)), lb = at(a, sx(-0.5, -0.5, 0), sy(-0.5, -0.5, 0)), rb = at(a, sx(0.5, -0.5, 0), sy(0.5, -0.5, 0));
    ok("モデルの絵の向きと、すけた所", r(lt) > 200 && g(lt) < 30 && g(rt) > 200 && r(rt) < 30 && b(lb) > 200 && r(lb) < 30 && r(rb) > 100 && g(rb) > 100 && b(rb) > 100, hex(lt) + " " + hex(rt) + " " + hex(lb) + " " + hex(rb)); }
  rt_light3d(1, 0, 1, "b"); rt_clear_all("b"); rt_box3d(0, 0, -3, 12, 12, 0.1, 0xFFFFFFFF, "b"); rt_model3d_rad("skin.obj", 3, 0, -1.5, 2, 0, 0, 0, 0xFFFFFFFF, "b"); a = shot();
  { const double z = -2.95, m = 1.45; const auto dark = at(a, sx(2.5 - m, -0.5, z), sy(2.5 - m, -0.5, z)), lit = at(a, sx(3.5 - m, -0.5, z), sy(3.5 - m, -0.5, z)); ok("すけた所は、影も落とさない", r(lit) > r(dark) + 60, hex(dark) + " " + hex(lit)); }
  rt_clear_all("b"); rt_model3d_rad("skin.obj", 0, 0, 0, 2, 0, 0, 0, 0xFFFFFF80, "b"); rt_ball3d(2, 0, 0, 0.5, 0x0000FF80, "b"); a = shot(); { const auto p = at(a, sx(-0.5, 0.5, 0), sy(-0.5, 0.5, 0)), q = at(a, sx(2, 0, 0), sy(2, 0, 0)); ok("半透明でも絵が出て、ほかの形は絵なし", (p & 255) > 100 && (p & 255) < 160 && r(p) > 90 && g(p) < 30 && b(q) > 60 && r(q) < 40, hex(p) + " " + hex(q)); }
  rt_clear_all("b"); rt_model3d("lost.obj", 0, 0, 0, 2, 0, "b"); a = shot(); { const auto p = at(a, 320, 240); ok("絵のファイルがなければ、色だけでかく", g(p) > 100 && r(p) < 30, hex(p)); }
  rt_camera3d(0, 6, 10, 0, 0, 0, "b"); rt_window_size(300, 200, "b"); rt_clear_all("b"); rt_box3d(0, 0, 0, 2, 2, 2, 0xFF0000FF, "b"); a = shot(); ok("画面の大きさを変えたあと", a.size() == 60000 && r(at(a, 150, 100)) > 90 && at(a, 3, 3) == 0);
  rt_stage_shutdown(); rt_box3d(0, 0, 0, 1, 1, 1, 0xFF0000FF, "b"); ok("窓を閉じたあとに置いても落ちない", true);
}`;
const dir = mkdtempSync(join(tmpdir(), "clatch-3d-")), src = join(dir, "t.cpp"), exe = join(dir, "t.exe"), runtime = fileURLToPath(new URL("../runtime", import.meta.url));
writeFileSync(src, cpp);
writeFileSync(join(dir, "cube.obj"), "# 箱\r\nmtllib cube.mtl\r\nv -.5 -.5 -.5\r\nv .5 -.5 -.5\r\nv .5 .5 -.5\r\nv -.5 .5 -.5\r\nv -.5 -.5 .5\r\nv .5 -.5 .5\r\nv .5 .5 .5\r\nv -.5 .5 .5\r\nvn 0 0 -1\r\nvn -1 0 0\r\nvn 0 -1 0\r\nusemtl a\r\nf 1//2 4//2 8//2 5//2\r\nf 2 3 7 6\r\nf 1/1/3 5/1/3 6/1/3 2/1/3\r\nf 4 8 7 3\r\nf 1//1 2//1 3//1 4//1\r\nf 5/1 6/1 7/1 8/1\r\n");
writeFileSync(join(dir, "cube.mtl"), `newmtl a\nKd 1 ${128 / 255} ${64 / 255}\n`);
mkdirSync(join(dir, "sub"));
const quad = "v -.5 -.5 0\nv .5 -.5 0\nv .5 .5 0\nv -.5 .5 0\nvt 0 0\nvt 1 0\nvt 1 1\nvt 0 1\nusemtl m 1\nf 1/1 2/2 3/3 4/4\n";
writeFileSync(join(dir, "skin.obj"), `mtllib skin.mtl\n${quad}`); writeFileSync(join(dir, "skin.mtl"), "newmtl m 1\nKd 0.1 0.1 0.1\nmap_Kd C:\\nai\\絵 1.png\nnewmtl m 2\nKd 0 0 0\nmap_Kd nai.png\n"); // 前の PC の場所が書いてあっても、同じフォルダから探す
writeFileSync(join(dir, "絵 1.png"), makePng({ w: 2, h: 2, colorType: 6, depth: 8, samples: [[255, 0, 0, 255, 0, 255, 0, 255], [0, 0, 255, 255, 9, 9, 9, 0]] }));
writeFileSync(join(dir, "lost.obj"), `mtllib lost.mtl\n${quad}`); writeFileSync(join(dir, "lost.mtl"), "newmtl m 1\nKd 0 1 0\nmap_Kd -s 1 1 nai.jpg\n");
writeFileSync(join(dir, "sub", "tri.obj"), "v -1 -1 0 1 0 0\nv 1 -1 0 0 1 0\nv 0 1 0 1 1 1\nvn 0 0 1\nf -3//1 -2//1 -1//1");
let bad = 1;
try {
  execFileSync("g++", ["-std=c++20", "-O1", "-DRT_SDL3", "-DRT_MODELS", "-I", runtime, "-o", exe, src, "-lSDL3", ...(process.platform === "win32" ? [] : ["-pthread"])], { stdio: ["ignore", "ignore", "inherit"] });
  const lines = [[], ["first"]].flatMap((a) => execFileSync(exe, a, { cwd: dir, encoding: "utf8" }).trim().split(/\r?\n/)), ng = lines.filter((l) => !l.startsWith("OK"));
  ng.forEach((l) => console.log(l));
  bad = ng.length || lines.length !== 31 ? 1 : 0;
  console.log(bad ? `${ng.length} / ${lines.length} 件が不合格` : `${lines.length} / ${lines.length} 件合格`);
} finally { rmSync(dir, { recursive: true, force: true }); }
process.exit(bad);
