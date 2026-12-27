// new と delete を速くする。リスト・文字列・辞書・クラスを作る所が、全部速くなる。
// 512 バイトまでの小さいものを、大きさごとの「空き」の一覧から出し、消したらそこへ返す。スレッドごとに一覧を持つので、鍵もいらない。大きいものは malloc に任せる。
// 「とても速い」と、書き出したゲームのほか (RT_FAST_NEW=2) では、同じものを 2 回 delete したら、エラーにして止める。
// 使うプログラムは、標準ライブラリも exe の中に入れる (-static)。DLL の中の delete は、ここの delete に置きかわらないため (Windows)。
#pragma once
#include <atomic>
#include <cstdint>
#include <cstdlib>
#include <new>
#ifdef _WIN32
extern "C" __declspec(dllimport) void* __stdcall VirtualAlloc(void*, std::size_t, unsigned long, unsigned long);
#else
#include <sys/mman.h>
#endif
#if defined(__x86_64__) || defined(__i386__)
#define RT_AL_REST __builtin_ia32_pause()
#else
#define RT_AL_REST (void)0
#endif
struct rt_al_free { rt_al_free *next, *pile; }; // pile: 一覧どうしをつなぐ
#if RT_FAST_NEW == 2
[[noreturn]] void rt_al_twice(); // rt.hpp
inline rt_al_free* rt_al_mark(rt_al_free* p) { return reinterpret_cast<rt_al_free*>(reinterpret_cast<std::uintptr_t>(p) ^ 0x9E3779B97F4A7C15u); } // 消したものに書いておく印。使っている中身と、たまたま同じになることは、まずない
#endif
struct rt_al_heap { // スレッドごとの一覧。番号は、大きさ / 16
  static constexpr std::size_t MAX = 512, KINDS = MAX / 16 + 1;
  rt_al_free* list[KINDS];
  unsigned count[KINDS];
  char *at[KINDS], *end[KINDS]; // まだ 1 回も使っていない所
};
struct rt_al_all { // 全部のスレッドで使う
  static constexpr std::size_t SPACE = std::size_t{1} << 36, PAGE = 1 << 16; // 番地だけ 64 GB 分おさえる (使うまで、メモリは減らない)
  std::uintptr_t base = std::uintptr_t{1} << 63; // おさえるまでは、どのポインタも「ここのものではない」になる値
  std::size_t used = 0;
  bool off = false; // おさえられなかった
  std::atomic_flag lock;
  rt_al_free* spare[rt_al_heap::KINDS] = {}; // あまった一覧
  struct rest { rest* next; char* end; };
  rest* rests[rt_al_heap::KINDS] = {}; // 終わったスレッドが、まだ使っていなかった所
  unsigned char kind[SPACE / PAGE] = {}; // 64 KB ごとの、大きさの番号
};
inline constinit rt_al_all rt_al{};
inline constinit thread_local rt_al_heap rt_al_mine{};
struct rt_al_lock { // すぐ終わるので、待つ間は回っているだけ。main の前や、終わる途中でも使える
  rt_al_lock() { while (rt_al.lock.test_and_set(std::memory_order_acquire)) RT_AL_REST; }
  ~rt_al_lock() { rt_al.lock.clear(std::memory_order_release); }
};
inline void rt_al_give(rt_al_heap& h, std::size_t k) { // 一覧をまるごと、ほかのスレッドも使えるようにする
  const rt_al_lock g;
  if (rt_al_free* const f = h.list[k]) { f->pile = rt_al.spare[k]; rt_al.spare[k] = f; h.list[k] = nullptr; h.count[k] = 0; }
}
struct rt_al_leave { // スレッドが終わるとき
  bool on = false;
  ~rt_al_leave() {
    rt_al_heap& h = rt_al_mine;
    for (std::size_t k = 1; k < rt_al_heap::KINDS; k++) {
      if (h.list[k]) rt_al_give(h, k);
      if (h.at[k] == h.end[k]) continue;
      const rt_al_lock g;
      rt_al.rests[k] = new (h.at[k]) rt_al_all::rest{rt_al.rests[k], h.end[k]};
      h.at[k] = h.end[k] = nullptr;
    }
  }
};
inline thread_local rt_al_leave rt_al_bye;
[[gnu::cold, gnu::noinline]] inline void* rt_al_big(std::size_t n) {
  for (;;) {
    if (void* p = std::malloc(n ? n : 1)) return p;
    if (const std::new_handler f = std::get_new_handler()) f(); else throw std::bad_alloc();
  }
}
[[gnu::noinline]] inline void* rt_al_more(std::size_t k) { // 一覧が空のとき
  rt_al_heap& h = rt_al_mine;
  const std::size_t n = k * 16;
  if (h.at[k] == h.end[k]) {
    rt_al_bye.on = true;
    const rt_al_lock g;
    if (rt_al_free* const f = rt_al.spare[k]) {
      rt_al.spare[k] = f->pile;
      h.list[k] = f->next;
      h.count[k] = 0; // 目安なので、数え直さなくてよい
      return f;
    }
    if (rt_al_all::rest* const f = rt_al.rests[k]) {
      rt_al.rests[k] = f->next;
      h.end[k] = f->end;
      h.at[k] = reinterpret_cast<char*>(f) + n;
      return f;
    }
    if (!rt_al.used && !rt_al.off) {
#ifdef _WIN32
      void* p = VirtualAlloc(nullptr, rt_al.SPACE, 0x2000 /* MEM_RESERVE */, 0x04);
#else
      void* p = mmap(nullptr, rt_al.SPACE, PROT_READ | PROT_WRITE, MAP_PRIVATE | MAP_ANONYMOUS | MAP_NORESERVE, -1, 0);
      if (p == MAP_FAILED) p = nullptr;
#endif
      if (p) rt_al.base = reinterpret_cast<std::uintptr_t>(p); else rt_al.off = true;
    }
    if (rt_al.off || rt_al.used == rt_al.SPACE) return rt_al_big(n);
    char* const p = reinterpret_cast<char*>(rt_al.base + rt_al.used);
#ifdef _WIN32
    if (!VirtualAlloc(p, rt_al.PAGE, 0x1000 /* MEM_COMMIT */, 0x04)) return rt_al_big(n);
#endif
    rt_al.kind[rt_al.used / rt_al.PAGE] = static_cast<unsigned char>(k);
    rt_al.used += rt_al.PAGE;
    h.at[k] = p;
    h.end[k] = p + rt_al.PAGE / n * n;
  }
  char* const p = h.at[k];
  h.at[k] = p + n;
  return p;
}
// noipa: 中身が見えると、g++ が「new や delete は、ほかの変数を変えない」と考えられなくなり、文字列などが遅くなる
[[gnu::noipa]] void* operator new(std::size_t n) {
  if (n > rt_al_heap::MAX) return rt_al_big(n);
  const std::size_t k = n ? (n + 15) / 16 : 1;
  rt_al_heap& h = rt_al_mine;
  rt_al_free* const p = h.list[k];
  if (!p) [[unlikely]] return rt_al_more(k);
#if RT_FAST_NEW == 2
  p->pile = nullptr;
#endif
  h.list[k] = p->next;
  h.count[k] -= h.count[k] != 0;
  return p;
}
[[gnu::noipa]] void operator delete(void* p) noexcept {
  const std::uintptr_t at = reinterpret_cast<std::uintptr_t>(p) - rt_al.base;
  if (at >= rt_al.SPACE) return std::free(p);
  const std::size_t k = rt_al.kind[at / rt_al.PAGE];
  rt_al_heap& h = rt_al_mine;
  rt_al_free* const f = static_cast<rt_al_free*>(p);
#if RT_FAST_NEW == 2
  if (f->pile == rt_al_mark(f)) [[unlikely]] rt_al_twice();
  f->pile = rt_al_mark(f);
#endif
  f->next = h.list[k];
  h.list[k] = f;
  if (++h.count[k] > 4096) [[unlikely]] rt_al_give(h, k); // ほかのスレッドが作ったものを消し続けても、たまりすぎないように
}
[[gnu::noipa]] void operator delete(void* p, std::size_t) noexcept { operator delete(p); }
void* operator new[](std::size_t n) { return operator new(n); }
void operator delete[](void* p) noexcept { operator delete(p); }
void operator delete[](void* p, std::size_t) noexcept { operator delete(p); }
