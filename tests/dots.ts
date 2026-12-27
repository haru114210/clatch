// 1 画素の四角をまとめてかく速い道 (runtime/rt_stage.hpp の rt_add_dot) が、ふつうの四角と同じ絵になるかを、画素で比べる。
// 実行: node tests/dots.ts (g++ と SDL3 が必要。窓が一瞬開く)
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const cpp = String.raw`
#include "rt.hpp"
// 同じ絵を、1x1 の速い道と、ふつうの四角の道 (高さをごくわずかに変える) でかいて、画素を比べる
static double H = 1; 
static std::vector<std::uint32_t> shot() { auto& g = rt_g(); rt_backend_flush(); SDL_SetRenderTarget(g.ren, g.pen); SDL_Surface* s = SDL_RenderReadPixels(g.ren, nullptr); SDL_Surface* t = SDL_ConvertSurface(s, SDL_PIXELFORMAT_RGBA8888); std::vector<std::uint32_t> v; for (int y = 0; y < t->h; y++) { auto* p = (std::uint32_t*)((char*)t->pixels + y * t->pitch); v.insert(v.end(), p, p + t->w); } SDL_SetRenderTarget(g.ren, nullptr); SDL_DestroySurface(s); SDL_DestroySurface(t); return v; }
static unsigned R; static int rnd(int n) { R = R * 1103515245u + 12345u; return (R >> 8) % n; }
static void dots(int n) { for (int i = 0; i < n; i++) rt_fill_rect(rnd(660) - 10, rnd(500) - 10, 1, H, (unsigned)(rnd(1 << 24)) << 8 | (rnd(9) ? 255 : 90), "b"); }
static void scene(int k) { R = 7 + k; rt_clear_all("b");
  if (k == 0) { dots(300); } if (k == 1) { dots(60000); }
  if (k == 2) for (int i = 0; i < 12; i++) { rt_fill_circle(rnd(640), rnd(480), 60, 0x3366FF80, "b"); dots(i % 2 ? 50 : 9000); rt_fill_rect(rnd(600), rnd(400), 50, 40, 0xFF3366C0, "b"); rt_draw_line(0, rnd(480), 640, rnd(480), 3, 0x00AA00FF, "b"); }
  if (k == 3) { rt_fill_circle(300, 200, 90, 0xFF0000FF, "b"); dots(40000); rt_clear_rect(100, 100, 200, 200, "b"); dots(30); rt_clear_rect(300, 100, 200, 200, "b"); dots(5000); }
  if (k == 4) { dots(30000); rt_clear_all("b"); dots(3000); }
  if (k == 5) for (int y = 0; y < 480; y++) for (int x = 0; x < 640; x++) rt_fill_rect(x, y, 1, H, (unsigned)(y * 640 + x) << 8 | 255, "b"); }
int main() {
  rt_stage_enable(640, 480);
  for (int k = 0; k < 6; k++) {
    H = 1; scene(k); auto a = shot();
    H = 1.0001; scene(k); auto b = shot();
    int d = 0, ink = 0;
    for (size_t i = 0; i < a.size(); i++) { d += a[i] != b[i]; ink += a[i] != 0; }
    std::cout << k << " " << d << " " << ink << std::endl;
  }
  std::_Exit(0);
}
`;
const runtime = join(fileURLToPath(new URL("..", import.meta.url)), "runtime"), dir = mkdtempSync(join(tmpdir(), "clatch-dots-"));
const NAMES = ["少しだけ", "6 万個", "ほかの図形と重ねる", "一部を消す", "とちゅうで全部消す", "全部うめる"];
let failed = 0;
try {
  const src = join(dir, "a.cpp"), exe = join(dir, "a.exe");
  writeFileSync(src, cpp);
  execFileSync("g++", ["-std=c++20", "-O2", "-DRT_SDL3", "-I", runtime, "-o", exe, src, "-lSDL3", ...(process.platform === "win32" ? [] : ["-pthread"])], { stdio: ["ignore", "ignore", "inherit"] });
  const lines = execFileSync(exe, { encoding: "utf8", env: { ...process.env, SDL_WINDOW_ACTIVATE_WHEN_SHOWN: "0" } }).trim().split(/\r?\n/);
  NAMES.forEach((name, k) => { const [, diff, ink] = (lines[k] ?? "").split(" ").map(Number); if (!(diff === 0 && ink > 0)) { failed++; console.log(`NG  1 画素の四角: ${name}: ちがう画素 ${diff} / かいた画素 ${ink}`); } });
} finally { rmSync(dir, { recursive: true, force: true, maxRetries: 5 }); }
console.log(`${NAMES.length - failed}/${NAMES.length} 件が期待どおり`);
process.exit(failed ? 1 : 0);
