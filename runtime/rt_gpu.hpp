// GPU コンピュートシェーダー (OpenGL 4.3 GLSL) のランタイム。rt.hpp から include される。
// -DRT_GPU_GL を付けてビルドすると (SDL3 の OpenGL コンテキスト経由で GL 4.3 を動的ロードし)
// 外部シェーダーコンパイラ不要で gpu for を本物の GPU 上で実行する。
// 未定義・非対応環境では false を返し、呼び出し側の rt_parallel_for フォールバックで動く。
#pragma once
#include <cstddef>
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <iterator>
#include <set>
#include <string>
#include <utility>

struct rt_gpu_buf {
  void* data = nullptr;
  std::size_t bytes = 0;
  bool write = true; // GPU から書き戻す必要があるか
  int count = 0; // いちばん外側の個数
};
template <class C>
inline rt_gpu_buf rt_gpu_list(C& c, bool write) { // vector・array・C の配列
  return {const_cast<void*>(static_cast<const void*>(std::data(c))), std::size(c) * sizeof(*std::data(c)), write, static_cast<int>(std::size(c))};
}
// ループの外の変数の値 (シェーダーの uniform に入れる)
struct rt_gpu_val {
  enum kind_t { i, u, f, d } kind;
  union { int vi; unsigned int vu; float vf; double vd; };
  rt_gpu_val(bool v) : kind(i), vi(v) {}
  rt_gpu_val(int v) : kind(i), vi(v) {}
  rt_gpu_val(unsigned int v) : kind(u), vu(v) {}
  rt_gpu_val(float v) : kind(f), vf(v) {}
  rt_gpu_val(double v) : kind(d), vd(v) {}
};

// GPU for が GPU と CPU のどちらで動いたかを、1つのループと理由につき1回だけ知らせる (コンソールに出る)
RT_PART void rt_gpu_say([[maybe_unused]] const char* where, [[maybe_unused]] const std::string& text) {
#ifndef RT_EXPORT
  static std::set<std::pair<const void*, std::string>> said;
  if (!said.emplace(where, text).second) return;
  std::fprintf(stderr, "GPU for: %s (%s)\n", text.c_str(), where);
  std::fflush(stderr);
#endif
}
#if !defined(RT_GPU_GL)
#define RT_GPU_OFF "設定の「GPU for を本当に GPU で計算する」がオフです (この作品だけなら「画面」で入れられます)"
#elif !defined(RT_SDL3)
#define RT_GPU_OFF "画面を使わないプログラムでは、GPU を使えません"
#endif
// GPU では計算できない形のとき。why は理由
RT_PART void rt_gpu_cpu(const char* where, [[maybe_unused]] const char* why) {
#ifdef RT_GPU_OFF
  rt_gpu_say(where, "CPU で計算しました。" RT_GPU_OFF);
#else
  rt_gpu_say(where, std::string("CPU で計算しました。") + why);
#endif
}

#if defined(RT_GPU_GL) && defined(RT_SDL3)
#include <SDL3/SDL.h>
#include <array>
#include <map>
#include <vector>
#if defined(__x86_64__)
#include <smmintrin.h>
#endif

using rt_gl_enum = unsigned int;
using rt_gl_uint = unsigned int;
using rt_gl_int = int;
using rt_gl_sizei = int;
using rt_gl_sizeiptr = std::ptrdiff_t;
using rt_gl_intptr = std::ptrdiff_t;
using rt_gl_char = char;
using rt_gl_bitfield = unsigned int;

constexpr rt_gl_enum RT_GL_COMPUTE_SHADER = 0x91B9;
constexpr rt_gl_enum RT_GL_COMPILE_STATUS = 0x8B81;
constexpr rt_gl_enum RT_GL_LINK_STATUS = 0x8B82;
constexpr rt_gl_enum RT_GL_SHADER_STORAGE_BUFFER = 0x90D2;
constexpr rt_gl_enum RT_GL_DYNAMIC_DRAW = 0x88E8;
constexpr rt_gl_bitfield RT_GL_BUFFER_UPDATE_BARRIER_BIT = 0x00000200; // 終わってから、CPU で読み出すため
constexpr rt_gl_enum RT_GL_RENDERER = 0x1F01;
constexpr rt_gl_bitfield RT_GL_MAP_READ_BIT = 0x0001;
constexpr rt_gl_bitfield RT_GL_MAP_WRITE_BIT = 0x0002;
constexpr rt_gl_bitfield RT_GL_MAP_INVALIDATE_BUFFER_BIT = 0x0008; // 前の中身は、もう要らない

// GPU の側のメモリから写す。ふつうの読み方だと 1 回ごとに GPU まで取りに行って、とても遅い (640x480 の点で 4 ミリ秒)。
// SSE4.1 (2008 年ごろからの CPU にある) の、まとめて読む命令なら 0.1 ミリ秒ほど
#if defined(__x86_64__)
RT_PART __attribute__((target("sse4.1"))) void rt_gpu_read_fast(char* to, const char* from, std::size_t n) {
  std::size_t i = 0;
  if (reinterpret_cast<std::uintptr_t>(from) % 16 == 0) {
    _mm_mfence();
    for (; i + 64 <= n; i += 64) {
      __m128i v[4];
      for (int k = 0; k < 4; k++) v[k] = _mm_stream_load_si128(const_cast<__m128i*>(reinterpret_cast<const __m128i*>(from + i) + k));
      for (int k = 0; k < 4; k++) _mm_storeu_si128(reinterpret_cast<__m128i*>(to + i) + k, v[k]);
    }
  }
  std::memcpy(to + i, from + i, n - i);
}
#endif
RT_PART void rt_gpu_read(void* to, const void* from, std::size_t n) {
#if defined(__x86_64__)
  if (__builtin_cpu_supports("sse4.1")) return rt_gpu_read_fast(static_cast<char*>(to), static_cast<const char*>(from), n);
#endif
  std::memcpy(to, from, n);
}

struct rt_gl_compute_t {
  bool tried = false;
  bool ready = false;
  SDL_Window* win = nullptr;
  SDL_GLContext ctx = nullptr;

  rt_gl_uint (*glCreateShader)(rt_gl_enum) = nullptr;
  void (*glShaderSource)(rt_gl_uint, rt_gl_sizei, const rt_gl_char* const*, const rt_gl_int*) = nullptr;
  void (*glCompileShader)(rt_gl_uint) = nullptr;
  void (*glGetShaderiv)(rt_gl_uint, rt_gl_enum, rt_gl_int*) = nullptr;
  void (*glDeleteShader)(rt_gl_uint) = nullptr;
  rt_gl_uint (*glCreateProgram)() = nullptr;
  void (*glAttachShader)(rt_gl_uint, rt_gl_uint) = nullptr;
  void (*glLinkProgram)(rt_gl_uint) = nullptr;
  void (*glGetProgramiv)(rt_gl_uint, rt_gl_enum, rt_gl_int*) = nullptr;
  void (*glDeleteProgram)(rt_gl_uint) = nullptr;
  void (*glUseProgram)(rt_gl_uint) = nullptr;
  void (*glGenBuffers)(rt_gl_sizei, rt_gl_uint*) = nullptr;
  void (*glBindBuffer)(rt_gl_enum, rt_gl_uint) = nullptr;
  void (*glBufferData)(rt_gl_enum, rt_gl_sizeiptr, const void*, rt_gl_enum) = nullptr;
  void (*glBindBufferBase)(rt_gl_enum, rt_gl_uint, rt_gl_uint) = nullptr;
  void (*glGetBufferSubData)(rt_gl_enum, rt_gl_intptr, rt_gl_sizeiptr, void*) = nullptr;
  void (*glBufferSubData)(rt_gl_enum, rt_gl_intptr, rt_gl_sizeiptr, const void*) = nullptr;
  void* (*glMapBufferRange)(rt_gl_enum, rt_gl_intptr, rt_gl_sizeiptr, rt_gl_bitfield) = nullptr;
  unsigned char (*glUnmapBuffer)(rt_gl_enum) = nullptr;
  void (*glDispatchCompute)(rt_gl_uint, rt_gl_uint, rt_gl_uint) = nullptr;
  void (*glMemoryBarrier)(rt_gl_bitfield) = nullptr;
  rt_gl_int (*glGetUniformLocation)(rt_gl_uint, const rt_gl_char*) = nullptr;
  void (*glUniform1ui)(rt_gl_int, rt_gl_uint) = nullptr;
  void (*glUniform1i)(rt_gl_int, rt_gl_int) = nullptr;
  void (*glUniform1f)(rt_gl_int, float) = nullptr;
  void (*glUniform1d)(rt_gl_int, double) = nullptr;
  rt_gl_enum (*glGetError)() = nullptr;
  const unsigned char* (*glGetString)(rt_gl_enum) = nullptr;
  // 下の3つは、なくても動く (準備したものを取っておけないだけ)
  void (*glProgramParameteri)(rt_gl_uint, rt_gl_enum, rt_gl_int) = nullptr;
  void (*glGetProgramBinary)(rt_gl_uint, rt_gl_sizei, rt_gl_sizei*, rt_gl_enum*, void*) = nullptr;
  void (*glProgramBinary)(rt_gl_uint, rt_gl_enum, const void*, rt_gl_sizei) = nullptr;

  std::map<const char*, rt_gl_uint> progs;
  // GPU の側の入れ物。毎回作り直すと遅いので、次の計算でも使い回す (番号は、シェーダーの binding と同じ)
  struct box_t { rt_gl_uint id = 0; std::size_t room = 0; };
  std::vector<box_t> boxes;

  void send(int i, std::size_t bytes, const void* data) {
    if (boxes.size() <= static_cast<std::size_t>(i)) boxes.resize(static_cast<std::size_t>(i) + 1);
    box_t& b = boxes[static_cast<std::size_t>(i)];
    if (!b.id) glGenBuffers(1, &b.id);
    glBindBuffer(RT_GL_SHADER_STORAGE_BUFFER, b.id);
    if (b.room < bytes || (b.room > 1000000 && b.room / 4 > bytes)) { // 足りないか、大きすぎるときだけ作り直す
      b.room = 0;
      glBufferData(RT_GL_SHADER_STORAGE_BUFFER, static_cast<rt_gl_sizeiptr>(bytes), nullptr, RT_GL_DYNAMIC_DRAW);
      if (glGetError() != 0) { glBufferData(RT_GL_SHADER_STORAGE_BUFFER, 4, nullptr, RT_GL_DYNAMIC_DRAW); full = true; return; }
      b.room = bytes;
    }
    void* at = glMapBufferRange(RT_GL_SHADER_STORAGE_BUFFER, 0, static_cast<rt_gl_sizeiptr>(bytes), RT_GL_MAP_WRITE_BIT | RT_GL_MAP_INVALIDATE_BUFFER_BIT);
    if (at) std::memcpy(at, data, bytes);
    if (!at || !glUnmapBuffer(RT_GL_SHADER_STORAGE_BUFFER)) glBufferSubData(RT_GL_SHADER_STORAGE_BUFFER, 0, static_cast<rt_gl_sizeiptr>(bytes), data);
    glBindBufferBase(RT_GL_SHADER_STORAGE_BUFFER, static_cast<rt_gl_uint>(i), b.id);
  }
  void read(int i, std::size_t bytes, void* data) {
    glBindBuffer(RT_GL_SHADER_STORAGE_BUFFER, boxes[static_cast<std::size_t>(i)].id);
    const void* at = glMapBufferRange(RT_GL_SHADER_STORAGE_BUFFER, 0, static_cast<rt_gl_sizeiptr>(bytes), RT_GL_MAP_READ_BIT);
    if (at) rt_gpu_read(data, at, bytes);
    if (!at || !glUnmapBuffer(RT_GL_SHADER_STORAGE_BUFFER)) glGetBufferSubData(RT_GL_SHADER_STORAGE_BUFFER, 0, static_cast<rt_gl_sizeiptr>(bytes), data);
  }
  bool full = false; // GPU の側のメモリが足りない

  template <class Fn>
  static bool load_fn(Fn& dst, const char* name) {
    dst = reinterpret_cast<Fn>(SDL_GL_GetProcAddress(name));
    return dst != nullptr;
  }

  bool init() {
    if (tried) return ready;
    tried = true;
    if (!SDL_InitSubSystem(SDL_INIT_VIDEO)) return false;
    SDL_GL_SetAttribute(SDL_GL_CONTEXT_MAJOR_VERSION, 4);
    SDL_GL_SetAttribute(SDL_GL_CONTEXT_MINOR_VERSION, 3);
    SDL_GL_SetAttribute(SDL_GL_CONTEXT_PROFILE_MASK, SDL_GL_CONTEXT_PROFILE_CORE);
    win = SDL_CreateWindow("CLatchGPU", 1, 1, SDL_WINDOW_OPENGL | SDL_WINDOW_HIDDEN);
    if (!win) return false;
    ctx = SDL_GL_CreateContext(win);
    if (!ctx) {
      SDL_DestroyWindow(win);
      win = nullptr;
      return false;
    }
    SDL_GL_MakeCurrent(win, ctx);
    bool ok = true;
    ok &= load_fn(glCreateShader, "glCreateShader");
    ok &= load_fn(glShaderSource, "glShaderSource");
    ok &= load_fn(glCompileShader, "glCompileShader");
    ok &= load_fn(glGetShaderiv, "glGetShaderiv");
    ok &= load_fn(glDeleteShader, "glDeleteShader");
    ok &= load_fn(glCreateProgram, "glCreateProgram");
    ok &= load_fn(glAttachShader, "glAttachShader");
    ok &= load_fn(glLinkProgram, "glLinkProgram");
    ok &= load_fn(glGetProgramiv, "glGetProgramiv");
    ok &= load_fn(glDeleteProgram, "glDeleteProgram");
    ok &= load_fn(glUseProgram, "glUseProgram");
    ok &= load_fn(glGenBuffers, "glGenBuffers");
    ok &= load_fn(glBindBuffer, "glBindBuffer");
    ok &= load_fn(glBufferData, "glBufferData");
    ok &= load_fn(glBindBufferBase, "glBindBufferBase");
    ok &= load_fn(glGetBufferSubData, "glGetBufferSubData");
    ok &= load_fn(glBufferSubData, "glBufferSubData");
    ok &= load_fn(glMapBufferRange, "glMapBufferRange");
    ok &= load_fn(glUnmapBuffer, "glUnmapBuffer");
    ok &= load_fn(glDispatchCompute, "glDispatchCompute");
    ok &= load_fn(glMemoryBarrier, "glMemoryBarrier");
    ok &= load_fn(glGetUniformLocation, "glGetUniformLocation");
    ok &= load_fn(glUniform1ui, "glUniform1ui");
    ok &= load_fn(glUniform1i, "glUniform1i");
    ok &= load_fn(glUniform1f, "glUniform1f");
    ok &= load_fn(glUniform1d, "glUniform1d");
    ok &= load_fn(glGetError, "glGetError");
    ok &= load_fn(glGetString, "glGetString");
    keep = load_fn(glProgramParameteri, "glProgramParameteri") && load_fn(glGetProgramBinary, "glGetProgramBinary") && load_fn(glProgramBinary, "glProgramBinary");
    ready = ok;
    return ready;
  }

  // 大きなプログラムは、GPU の準備に 10 秒かかることがある。準備できたものを一時フォルダに取っておき、次からはそれを読む。
  // GPU やドライバーが変わると名前 (key) が変わる。読めなかったり、GPU に断られたりしたら、ふつうに準備する
  bool keep = false;
  struct saved_t { char mark[8]; std::uint64_t key, sum; std::uint32_t format, size; };
  static std::uint64_t mix(const void* p, std::size_t n, std::uint64_t h = 14695981039346656037ull) {
    for (std::size_t i = 0; i < n; i++) h = (h ^ static_cast<const unsigned char*>(p)[i]) * 1099511628211ull;
    return h;
  }
  std::uint64_t key_of(const char* src) {
    std::uint64_t h = mix(src, std::strlen(src));
    for (const rt_gl_enum what : {0x1F00u, 0x1F01u, 0x1F02u}) { // 会社・GPU の名前・ドライバーの版
      const auto* t = reinterpret_cast<const char*>(glGetString(what));
      if (t) h = mix(t, std::strlen(t) + 1, h);
    }
    return h;
  }
  static std::string keep_dir() {
    for (const char* name : {"CLATCH_GPU_CACHE", "TEMP", "TMPDIR"}) {
      const char* t = SDL_GetEnvironmentVariable(SDL_GetEnvironment(), name);
      if (t && *t) return std::string(t) + "/clatch-gpu";
    }
#ifdef _WIN32
    return "";
#else
    return "/tmp/clatch-gpu";
#endif
  }
  static std::string keep_file(std::uint64_t key) {
    const std::string dir = keep_dir();
    char name[32];
    std::snprintf(name, sizeof name, "/%016llx.bin", static_cast<unsigned long long>(key));
    return dir.empty() ? "" : dir + name;
  }
  rt_gl_uint load_kept(std::uint64_t key) {
    const std::string file = keep_file(key);
    std::size_t n = 0;
    char* all = file.empty() ? nullptr : static_cast<char*>(SDL_LoadFile(file.c_str(), &n));
    if (!all) return 0;
    saved_t head{};
    if (n > sizeof head) std::memcpy(&head, all, sizeof head);
    rt_gl_uint prog = 0;
    if (std::memcmp(head.mark, "CLGPU01", 8) == 0 && head.key == key && head.size == n - sizeof head && head.sum == mix(all + sizeof head, head.size)) {
      prog = glCreateProgram();
      glProgramBinary(prog, head.format, all + sizeof head, static_cast<rt_gl_sizei>(head.size));
      rt_gl_int status = 0;
      glGetProgramiv(prog, RT_GL_LINK_STATUS, &status);
      if (!status) { glDeleteProgram(prog); prog = 0; }
    }
    SDL_free(all);
    while (glGetError() != 0) {}
    return prog;
  }
  void save_kept(rt_gl_uint prog, std::uint64_t key) {
    const std::string dir = keep_dir(), file = keep_file(key);
    rt_gl_int size = 0;
    glGetProgramiv(prog, 0x8741 /* GL_PROGRAM_BINARY_LENGTH */, &size);
    if (file.empty() || size <= 0 || !SDL_CreateDirectory(dir.c_str())) { while (glGetError() != 0) {} return; }
    std::vector<char> all(sizeof(saved_t) + static_cast<std::size_t>(size));
    rt_gl_sizei got = 0;
    rt_gl_enum format = 0;
    glGetProgramBinary(prog, size, &got, &format, all.data() + sizeof(saved_t));
    if (glGetError() != 0 || got <= 0) return;
    all.resize(sizeof(saved_t) + static_cast<std::size_t>(got));
    const saved_t head{{'C', 'L', 'G', 'P', 'U', '0', '1', 0}, key, mix(all.data() + sizeof(saved_t), static_cast<std::size_t>(got)), format, static_cast<std::uint32_t>(got)};
    std::memcpy(all.data(), &head, sizeof head);
    // 30 日たった古いものは消す
    SDL_Time now = 0;
    int count = 0;
    SDL_GetCurrentTime(&now);
    if (char** old = SDL_GlobDirectory(dir.c_str(), "*.bin", 0, &count)) {
      for (int i = 0; i < count; i++) {
        SDL_PathInfo info;
        const std::string path = dir + "/" + old[i];
        if (SDL_GetPathInfo(path.c_str(), &info) && now - info.modify_time > SDL_SECONDS_TO_NS(30LL * 24 * 3600)) SDL_RemovePath(path.c_str());
      }
      SDL_free(old);
    }
    // 書いている途中のものを読まれないように、別の名前で書いてから、名前を変える
    const std::string part = file + "." + std::to_string(SDL_GetPerformanceCounter()) + ".part";
    if (SDL_SaveFile(part.c_str(), all.data(), all.size()) && SDL_RenamePath(part.c_str(), file.c_str())) return;
    SDL_RemovePath(part.c_str());
  }

  rt_gl_uint get_program(const char* src) {
    auto it = progs.find(src);
    if (it != progs.end()) return it->second;
    const std::uint64_t key = keep ? key_of(src) : 0;
    if (keep)
      if (const rt_gl_uint kept = load_kept(key)) return progs[src] = kept;
    const std::uint64_t began = SDL_GetTicksNS();
    rt_gl_uint sh = glCreateShader(RT_GL_COMPUTE_SHADER);
    glShaderSource(sh, 1, &src, nullptr);
    glCompileShader(sh);
    rt_gl_int status = 0;
    glGetShaderiv(sh, RT_GL_COMPILE_STATUS, &status);
    if (!status) {
      glDeleteShader(sh);
      progs[src] = 0;
      return 0;
    }
    rt_gl_uint prog = glCreateProgram();
    if (keep) glProgramParameteri(prog, 0x8257 /* GL_PROGRAM_BINARY_RETRIEVABLE_HINT */, 1);
    glAttachShader(prog, sh);
    glLinkProgram(prog);
    glDeleteShader(sh);
    glGetProgramiv(prog, RT_GL_LINK_STATUS, &status);
    if (!status) {
      glDeleteProgram(prog);
      progs[src] = 0;
      return 0;
    }
    progs[src] = prog;
    if (keep && (SDL_GetTicksNS() - began > 300000000ull || SDL_GetEnvironmentVariable(SDL_GetEnvironment(), "CLATCH_GPU_CACHE"))) save_kept(prog, key); // すぐ準備できるものは、取っておかない (場所を決めてあるとき = テストでは、いつも)
    return prog;
  }
};

RT_PART rt_gl_compute_t& rt_gpu_ctx() {
  static rt_gl_compute_t g;
  return g;
}

// GPU で計算して、リストに書き戻す。できなければ、リストに触らずに false を返す (呼び出し側が CPU で計算する)
RT_PART bool rt_gpu_dispatch(const char* where, const char* glsl_src, std::int64_t n, rt_gpu_buf* bufs, int nbufs, const rt_gpu_val* vals, int nvals, std::int64_t start, std::int64_t step) {
  if (n <= 0) return true;
  const auto cpu = [&](const char* why) { rt_gpu_cpu(where, why); return false; };
  for (int i = 0; i < nbufs; i++) if (bufs[i].bytes == 0) return cpu("空のリストがあります");
  auto& g = rt_gpu_ctx();
  if (!g.init()) return cpu("この PC では、OpenGL 4.3 が使えません");
  SDL_GL_MakeCurrent(g.win, g.ctx);
  rt_gl_uint prog = g.get_program(glsl_src);
  if (!prog) return cpu("GPU 用のプログラムを作れませんでした");
  while (g.glGetError() != 0) {} // 前のエラーを消しておく

  g.glUseProgram(prog);
  const auto loc = [&](const char* name) { return g.glGetUniformLocation(prog, name); }; // 使っていなければ -1 (入れても何も起きない)
  g.glUniform1ui(loc("rt_n"), static_cast<rt_gl_uint>(n));
  g.glUniform1i(loc("rt_start"), static_cast<rt_gl_int>(start));
  g.glUniform1i(loc("rt_step"), static_cast<rt_gl_int>(step));
  for (int i = 0; i < nvals; i++) {
    const rt_gl_int at = loc(("rt_u" + std::to_string(i)).c_str());
    switch (vals[i].kind) {
      case rt_gpu_val::i: g.glUniform1i(at, vals[i].vi); break;
      case rt_gpu_val::u: g.glUniform1ui(at, vals[i].vu); break;
      case rt_gpu_val::f: g.glUniform1f(at, vals[i].vf); break;
      case rt_gpu_val::d: g.glUniform1d(at, vals[i].vd); break;
    }
  }

  for (int i = 0; i < nbufs; i++) g.glUniform1i(loc(("rt_len" + std::to_string(i)).c_str()), bufs[i].count);

  // 最後の1個は、おかしな計算 (範囲外や 0 での割り算) の印
  rt_gl_uint bad = 0;
  g.full = false;
  bool twice = false; // 同じリスト (か、その一部) を、別の名前で2回渡している (書き戻すと、片方が消える)
  const auto over = [&](int i, int j) { const auto a = reinterpret_cast<std::uintptr_t>(bufs[i].data), b = reinterpret_cast<std::uintptr_t>(bufs[j].data); return a < b + bufs[j].bytes && b < a + bufs[i].bytes; };
  for (int i = 0; i < nbufs; i++) {
    for (int j = 0; j < i; j++) twice |= over(i, j) && (bufs[i].write || bufs[j].write);
    g.send(i, bufs[i].bytes, bufs[i].data);
  }
  g.send(nbufs, sizeof bad, &bad);
  // 1回に頼める数には上限があるので、分けて頼む
  constexpr std::int64_t max_groups = 65535;
  const std::int64_t groups = (n + 255) / 256;
  for (std::int64_t done = 0; done < groups && !twice && !g.full; done += max_groups) {
    g.glUniform1ui(loc("rt_base"), static_cast<rt_gl_uint>(done * 256));
    g.glDispatchCompute(static_cast<rt_gl_uint>(groups - done < max_groups ? groups - done : max_groups), 1, 1);
  }
  g.glMemoryBarrier(RT_GL_BUFFER_UPDATE_BARRIER_BIT);
  if (!g.full) g.read(nbufs, sizeof bad, &bad);
  const bool err = g.full || g.glGetError() != 0;
  if (!err && !bad && !twice)
    for (int i = 0; i < nbufs; i++) if (bufs[i].write) g.read(i, bufs[i].bytes, bufs[i].data);
  if (twice) return cpu("同じリストを、2つの名前で使っています");
  if (err) return cpu("GPU がエラーを返しました (リストが大きすぎるのかもしれません)");
  // 印の番号は src/gpu.ts と同じ
  if (bad) return cpu(bad == 1 ? "範囲外の番号があったので、CPU でやり直しました" : bad == 2 ? "0 での割り算があったので、CPU でやり直しました" : bad == 3 ? "10 万回をこえるくり返しがあったので、CPU でやり直しました" : "計算できない値 (0 での小数の割り算・負の数のルートや log・大きすぎる数など) があったので、CPU でやり直しました");
  const auto* name = g.glGetString(RT_GL_RENDERER);
  rt_gpu_say(where, std::string("GPU で計算しました (") + (name ? reinterpret_cast<const char*>(name) : "?") + ")");
  return true;
}

#else
// GPU を使わないビルド。いつも false を返し、呼び出し側が rt_parallel_for (CPU) で計算する
RT_PART bool rt_gpu_dispatch(const char* where, const char*, std::int64_t n, rt_gpu_buf*, int, const rt_gpu_val*, int, std::int64_t, std::int64_t) {
  if (n > 0) rt_gpu_cpu(where, "");
  return false;
}
#endif
