// 「止めて、今の値を見る」ための部品。エディタが「⏸ を使えるようにする」で実行したとき (RT_WATCH) だけ入る。
//   生成した C++ には、ブロックごとに RT_AT、変数ごとに RT_VAR、関数ごとに RT_FN が足される (src/gen.ts)。
//   エディタとは、標準入出力とは別のパイプ (3 番 = 命令を受け取る、4 番 = 今の値を送る) で話す。
//   命令は 1 文字: p 止める / c 続ける / s 1 ブロック進める / f 1 フレーム進める。b12,15 と改行で、「ここで止まる」印の行を入れかえる
//   止めていない間も、0.1 秒ごとに今の値を送る ("live")。送るのは main のスレッドだけ。ただし、入力や時間を待っている間は、待たせている係が代わりに送る
#pragma once
#include <cstdint>
#include <cstring>
#include <cxxabi.h>
#include <deque>
#include <list>
#include <memory>
#include <mutex>
#include <optional>
#include <queue>
#include <stack>
#include <thread>
#include <tuple>
#ifdef _WIN32
#include <fcntl.h>
#include <io.h>
#else
#include <sys/uio.h>
#include <unistd.h>
#endif

// ---- 指す先を、落ちずに読む ----
// delete したあとのポインタなどは、もう読めない場所を指していることがある。OS に頼んで写すと、読めなくても落ちない
#ifdef _WIN32
extern "C" __declspec(dllimport) int __stdcall ReadProcessMemory(void*, const void*, void*, std::size_t, std::size_t*);
RT_PART bool rt_w_copy(void* to, const void* from, std::size_t n) { std::size_t got = 0; return ReadProcessMemory(reinterpret_cast<void*>(-1), from, to, n, &got) && got == n; } // -1 は自分のプロセス
#else
RT_PART bool rt_w_copy(void* to, const void* from, std::size_t n) {
  iovec a{to, n}, b{const_cast<void*>(from), n};
  return process_vm_readv(getpid(), &a, 1, &b, 1, 0) == static_cast<ssize_t>(n);
}
#endif
RT_PART bool rt_w_ok(const void* p, std::size_t n) { // p から n バイトが読めそうか
  char c;
  return rt_w_copy(&c, p, 1) && (n < 2 || rt_w_copy(&c, static_cast<const char*>(p) + n - 1, 1));
}
RT_PART bool rt_w_peek(const char* p, std::string& out) { // '\0' までの文字。長ければ途中まで
  char b[256];
  while (out.size() <= 200) {
    const std::size_t n = std::min(sizeof b, 4096 - (reinterpret_cast<std::uintptr_t>(p) & 4095)); // 読めるかどうかは 4096 バイトごとに変わる
    if (!rt_w_copy(b, p, n)) return false;
    const std::size_t len = ::strnlen(b, n);
    out.append(b, len);
    if (len < n) return true;
    p += n;
  }
  return true;
}

// ---- 値を JSON にする ----
#ifdef RT_QUICK // 変数の種類ごとに作られる。1 秒に 10 回しか使わないので、コンパイルの速さを取る
#pragma GCC push_options
#pragma GCC optimize("O0")
#endif
struct rt_w_out {
  std::string s;
  int left = 4000; // 送る値の数。多すぎるときは、途中でやめる
  void text(std::string_view v) {
    s += '"';
    for (const char ch : v) {
      const auto c = static_cast<unsigned char>(ch);
      if (c == '"' || c == '\\') { s += '\\'; s += ch; }
      else if (c < 0x20) { char b[8]; std::snprintf(b, sizeof b, "\\u%04x", c); s += b; }
      else s += ch;
    }
    s += '"';
  }
  void begin(std::string_view name, const char* type) { left--; s += s.empty() || s.back() == '[' ? "{\"n\":" : ",{\"n\":"; text(name); s += ",\"t\":"; text(type); }
  void value(std::string_view v) { s += ",\"v\":"; text(v); }
  template <class T> void var(std::string_view name, const T& v, int depth = 0);
  template <class T> void f(const char* name, const T& v) { if (left > 0) var(name, v, deep + 1); } // クラスの変数
  int deep = 0;
};
struct rt_watch;
RT_PART std::string rt_w_who(const void* p); // その場所にある変数の名前

RT_PART std::string rt_w_cut(std::string_view v) { // 長い文字列は途中まで。日本語の途中では切らない
  if (v.size() <= 200) return std::string(v);
  std::size_t n = 200;
  while (n > 0 && (static_cast<unsigned char>(v[n]) & 0xC0) == 0x80) n--;
  return std::string(v.substr(0, n)) + "…";
}
template <class T, template <class...> class C> inline constexpr bool rt_w_is = false;
template <class... A, template <class...> class C> inline constexpr bool rt_w_is<C<A...>, C> = true;
template <class T> concept rt_w_dumps = requires(const T& v, rt_w_out& o) { v.rt_dump(o); T::rt_tn(); };
template <class T> concept rt_w_range = requires(const T& v) { v.begin(); v.end(); v.size(); };
template <class T> concept rt_w_named = requires(const T& v) { { rt_w_enum(v) } -> std::convertible_to<const char*>; };
template <class T> concept rt_w_text = std::is_convertible_v<const T&, std::string_view> && !std::is_same_v<T, std::nullptr_t>;
template <class T> inline constexpr bool rt_w_adapter = rt_w_is<T, std::queue> || rt_w_is<T, std::stack> || rt_w_is<T, std::priority_queue>;
template <class T> struct rt_w_inner : T { static const auto& of(const T& q) { return q.*&rt_w_inner::c; } }; // queue や stack の中身

template <class T> const char* rt_w_type() {
  if constexpr (std::is_same_v<T, bool>) return "bool";
  else if constexpr (std::is_same_v<T, char>) return "char";
  else if constexpr (std::is_same_v<T, float>) return "float";
  else if constexpr (std::is_floating_point_v<T>) return "double";
  else if constexpr (std::is_integral_v<T>) return sizeof(T) == 8 ? (std::is_signed_v<T> ? "long long" : "size_t") : sizeof(T) == 1 ? (std::is_signed_v<T> ? "int8_t" : "uint8_t") : sizeof(T) == 2 ? "short" : std::is_signed_v<T> ? "int" : "unsigned";
  else if constexpr (rt_w_text<T>) return "string";
  else if constexpr (std::is_array_v<T>) return "array";
  else if constexpr (rt_w_is<T, std::vector>) return "vector";
  else if constexpr (rt_w_is<T, std::deque>) return "deque";
  else if constexpr (rt_w_is<T, std::pair>) return "pair";
  else if constexpr (rt_w_is<T, std::tuple>) return "tuple";
  else if constexpr (rt_w_is<T, std::optional>) return "optional";
  else if constexpr (rt_w_is<T, std::queue>) return "queue";
  else if constexpr (rt_w_is<T, std::stack>) return "stack";
  else if constexpr (rt_w_is<T, std::priority_queue>) return "priority_queue";
  else if constexpr (rt_w_dumps<T>) return T::rt_tn();
  else if constexpr (rt_w_named<T>) return rt_w_enum_type(T{});
  else if constexpr (std::is_enum_v<T>) return "enum";
  else if constexpr (std::is_pointer_v<T> || rt_w_is<T, std::unique_ptr> || rt_w_is<T, std::shared_ptr>) return "*";
  else if constexpr (rt_w_range<T>) { if constexpr (requires { typename T::mapped_type; }) return "map"; else if constexpr (requires { typename T::key_type; }) return "set"; else return "array"; }
  else return "";
}
// 1 行で書ける値。書けないものは空
template <class T> std::string rt_w_line(const T& v) {
  if constexpr (std::is_same_v<T, bool>) return v ? "true" : "false";
  else if constexpr (std::is_same_v<T, char>) return v == '\n' ? "'\\n'" : v == '\t' ? "'\\t'" : v == '\0' ? "'\\0'" : static_cast<unsigned char>(v) < 0x20 || static_cast<unsigned char>(v) >= 0x7f ? "char(" + std::to_string(static_cast<int>(v)) + ")" : std::string("'") + v + "'";
  else if constexpr (std::is_floating_point_v<T>) {
    char b[64];
    const auto r = std::to_chars(b, b + sizeof b, v);
    std::string s(b, r.ptr);
    return s.find_first_not_of("-0123456789") == std::string::npos ? s + ".0" : s;
  }
  else if constexpr (std::is_integral_v<T>) return std::to_string(v);
  else if constexpr (rt_w_text<T>) {
    if constexpr (std::is_pointer_v<T>) {
      if (!v) return "nullptr";
      std::string t;
      return rt_w_peek(v, t) ? "\"" + rt_w_cut(t) + "\"" : "(もう使えない場所)";
    }
    else if constexpr (std::is_array_v<T>) return "\"" + rt_w_cut(std::string_view(v, ::strnlen(v, std::extent_v<T>))) + "\""; // 終わりの '\0' がないこともある
    else return "\"" + rt_w_cut(std::string_view(v)) + "\"";
  }
  else if constexpr (rt_w_named<T>) return rt_w_enum(v);
  else if constexpr (std::is_enum_v<T>) return std::to_string(static_cast<long long>(v));
  else if constexpr (std::is_pointer_v<T>) {
    if (!v) return "nullptr";
    if constexpr (std::is_function_v<std::remove_pointer_t<T>>) return "(関数)";
    else { const std::string who = rt_w_who(static_cast<const void*>(v)); return who.empty() ? "(どこかを指している)" : "→ " + who; }
  }
  else return "";
}
template <class T> void rt_w_out::var(std::string_view name, const T& v, int depth) {
  using U = std::remove_cv_t<T>;
  if (left <= 0) return;
  begin(name, rt_w_type<U>());
  const std::string one = rt_w_line<U>(v);
  const auto kids = [&](auto&& fill) { if (depth < 5) { s += ",\"k\":["; fill(); s += ']'; } };
  const auto each = [&](const auto& r, std::size_t n) {
    value(std::to_string(n) + " 個");
    kids([&] {
      std::size_t i = 0;
      for (const auto& x : r) {
        if (i >= 100 || left <= 0) break; // 続きは、エディタが「ほか ○ 個」と出す
        if constexpr (requires { typename U::mapped_type; }) { const std::string k = rt_w_line(x.first); var(k.empty() ? "[" + std::to_string(i) + "]" : k, x.second, depth + 1); }
        else if constexpr (requires { typename U::key_type; }) var("", x, depth + 1);
        else if constexpr (std::is_same_v<U, std::vector<bool>>) var("[" + std::to_string(i) + "]", static_cast<bool>(x), depth + 1);
        else var("[" + std::to_string(i) + "]", x, depth + 1);
        i++;
      }
    });
  };
  if (!one.empty()) value(one);
  else if constexpr (std::is_array_v<U>) each(v, std::extent_v<U>);
  else if constexpr (rt_w_dumps<U>) kids([&] { const int old = deep; deep = depth; v.rt_dump(*this); deep = old; });
  else if constexpr (rt_w_range<U>) each(v, v.size());
  else if constexpr (rt_w_adapter<U>) each(rt_w_inner<U>::of(v), v.size());
  else if constexpr (rt_w_is<U, std::pair>) kids([&] { var("first", v.first, depth + 1); var("second", v.second, depth + 1); });
  else if constexpr (rt_w_is<U, std::tuple>) kids([&] { std::size_t i = 0; std::apply([&](const auto&... x) { (var(std::to_string(i++), x, depth + 1), ...); }, v); });
  else if constexpr (rt_w_is<U, std::optional>) { if (v) kids([&] { var("中身", *v, depth + 1); }); else value("なし"); }
  else if constexpr (rt_w_is<U, std::unique_ptr> || rt_w_is<U, std::shared_ptr>) {
    if (!v) value("nullptr");
    else if constexpr (requires { *v; }) kids([&] { var("指す先", *v, depth + 1); });
  }
  else if constexpr (requires { v(); } || requires { v.target_type(); }) value("(関数)");
  else value("(中は見られません)");
  s += '}';
}
#ifdef RT_QUICK
#pragma GCC pop_options
#endif

// ---- 今ある変数の一覧 ----
// 1 つのブロックや変数のたびに通る所。「確認用」(-O0) でも、ここだけは速くしておく
#define RT_W_QUICK __attribute__((optimize("O2")))
#define RT_W_HERE __attribute__((always_inline)) // 呼ばずに、その場に埋めこむ
struct rt_frame { // 動いている関数
  const char* name;
  const char* bid; // 関数のブロック
  rt_frame* prev = nullptr; // 呼んだ側の関数
  bool on;
  const struct rt_w_kind* kinds = nullptr; // 引数 (RT_FNS)
  const void* const* args = nullptr;
  int n = 0;
  RT_W_HERE rt_frame(const char* n, const char* b) : name(n), bid(b), on(false) {}
  rt_frame(const rt_frame&) = delete;
  RT_W_HERE void in();
  RT_W_HERE void out();
};
struct rt_w_kind { // 変数のうち、いつも同じこと。変数を作るたびに書かずにすむように、分けて 1 つだけ置く
  const char* name;
  std::size_t ref; // 参照なら、指す先の大きさ。先に消えていることがあるので、読めるか確かめる
  void (*show)(rt_w_out&, const char*, const void*);
  unsigned char bit = 0; // RT_SLOTS: 今見せるかどうかの印の、何番目か
};
struct rt_watch { // 変数。あとに作ったものから順に消えるので、上に積むだけにしてある
  rt_frame* fr = nullptr;
  const rt_w_kind* kind = nullptr;
  const void* p = nullptr;
  rt_watch* prev = nullptr;
  const unsigned long long* live = nullptr; // 今見せるかどうかの印。あれば rt_watch_slots
  rt_watch() = default;
  rt_watch(const rt_watch&) = delete;
  RT_W_HERE void in(rt_frame& f, const rt_w_kind& k, const void* v);
  RT_W_HERE void out();
};
template <class T> void rt_w_show(rt_w_out& o, const char* name, const void* p) { o.var(name, *static_cast<const T*>(p)); }
// 何度も見るもの。片付け (デストラクタ) がいらない形にして、関数を呼ばずに読み書きする
struct rt_w_now_t {
  int at = 0; // 最後に通ったブロック (IR の行)
  const void* main = nullptr; // main のスレッドの印
  const unsigned* flying = nullptr; // main のスレッドで、今飛んでいる例外の数 (std::uncaught_exceptions() と同じもの)
  rt_frame* f1 = nullptr; // いちばん新しいもの。prev で、前のものへたどる
  rt_watch* w1 = nullptr;
  bool thrown = false; // 例外で変数が片付けられている途中。snap はその直前の値
};
inline constinit rt_w_now_t rt_w_now{};
struct rt_watcher_t {
  void (*globals)(rt_w_out&) = nullptr;
  bool linked = false; // エディタとつながっている。つながっていなければ、3 番と 4 番は、プログラムが開いたファイルかもしれないので、さわらない
  std::string snap;
  std::atomic<bool> framed{false}; // 画面を使うプログラム。値は、フレームの切れ目で送る (途中だと、ちらつく)
  std::mutex busy; // main のスレッドが、変数をさわっている間は持っている。入力などを待つ間だけ放す
  std::string sent; // 前に "live" で送ったもの。同じなら送らない
};
inline unsigned char rt_w_marks[1 << 16] = {}; // 「ここで止まる」印の付いた行。1 つでもあれば、rt_w_look に 16 を足しておく
RT_PART rt_watcher_t& rt_w() { static rt_watcher_t& w = *new rt_watcher_t; return w; } // 終わるときも片付けない
RT_W_HERE inline const void* rt_w_self() { // スレッドごとにちがう値
#if defined(_WIN32) && defined(__x86_64__)
  const void* p;
  __asm__("movq %%gs:0x30, %0" : "=r"(p)); // std::this_thread::get_id() より速い
  return p;
#else
  static thread_local char me;
  return &me;
#endif
}
RT_W_HERE inline bool rt_w_mine() { return rt_w_self() == rt_w_now.main && !rt_in_parallel; } // 手分けしている間は、変数を数えない
template <class N> [[gnu::cold]] void rt_w_drop(N*& last, N* x) { // いちばん上でないものを抜く (ふつうは起きない)
  for (N** at = &last; *at; at = &(*at)->prev) if (*at == x) { *at = x->prev; return; }
}
void rt_w_unwind(); // 例外が起きたときは、変数が消える前に、値を写しておく
inline void rt_frame::in() { if ((on = rt_w_mine())) { prev = rt_w_now.f1; rt_w_now.f1 = this; } }
inline void rt_frame::out() {
  if (!on) return;
  if (__builtin_expect(*rt_w_now.flying, 0)) rt_w_unwind();
  if (__builtin_expect(rt_w_now.f1 == this, 1)) rt_w_now.f1 = prev; else rt_w_drop(rt_w_now.f1, this);
}
inline void rt_watch::in(rt_frame& f, const rt_w_kind& k, const void* v) {
  kind = &k;
  if (!f.on) return;
  fr = &f;
  p = v;
  prev = rt_w_now.w1;
  rt_w_now.w1 = this;
}
inline void rt_watch::out() {
  if (!fr) return;
  if (__builtin_expect(*rt_w_now.flying, 0)) rt_w_unwind();
  if (__builtin_expect(rt_w_now.w1 == this, 1)) rt_w_now.w1 = prev; else rt_w_drop(rt_w_now.w1, this);
}
// 生成した C++ で使うもの (RT_FN・RT_FNS と RT_W_WATCH)。変数の登録は数が多いので、その場に埋めこまずに関数を呼ぶ (埋めこむと、コンパイルが 3 割長くなる)。
// 関数の登録は、何度も呼ばれる小さな関数で効くので、その場に埋めこむ
struct rt_frame_here : rt_frame {
  RT_W_HERE rt_frame_here(const char* n, const char* b) : rt_frame(n, b) { in(); }
  RT_W_HERE rt_frame_here(const char* nm, const char* b, const rt_w_kind* k, const void* const* p, int c) : rt_frame(nm, b) { kinds = k; args = p; n = c; in(); }
  RT_W_HERE ~rt_frame_here() { out(); }
};
struct rt_watch_call : rt_watch {
  rt_watch_call() = default; // くり返しの変数: 1 回目の中で set する (RT_LOOP)
  RT_W_QUICK RT_PART rt_watch_call(rt_frame& f, const rt_w_kind& k, const void* v);
  RT_W_QUICK RT_PART void set(rt_frame& f, const rt_w_kind& k, const void* v);
  RT_W_QUICK RT_PART ~rt_watch_call();
};
struct rt_watch_slots : rt_watch { // くり返しの中の変数を、まとめて 1 つに (RT_SLOTS)
  const void* const* many;
  int n;
  RT_W_QUICK RT_PART rt_watch_slots(rt_frame& f, const rt_w_kind* k, const void* const* v, int c, const unsigned long long* lm);
  RT_W_QUICK RT_PART ~rt_watch_slots();
};
RT_PART rt_watch_slots::rt_watch_slots(rt_frame& f, const rt_w_kind* k, const void* const* v, int c, const unsigned long long* lm) : many(v), n(c) { live = lm; in(f, *k, v); }
RT_PART rt_watch_slots::~rt_watch_slots() { out(); }
RT_PART rt_watch_call::rt_watch_call(rt_frame& f, const rt_w_kind& k, const void* v) { in(f, k, v); }
RT_PART void rt_watch_call::set(rt_frame& f, const rt_w_kind& k, const void* v) { in(f, k, v); }
RT_PART rt_watch_call::~rt_watch_call() { out(); }
RT_PART std::string rt_w_who(const void* p) {
  for (const rt_watch* w = rt_w_now.w1; w; w = w->prev) if (w->p == p) return w->kind->name;
  return "";
}

// ---- リストと文字列の番号 ----
// 値を見る C++ では、xs.at(i) を rt_vat に、s[i] を rt_sat に変える (src/gen.ts)。はじめの設定では、標準ライブラリの at() や size() が埋めこまれず、毎回呼ばれて遅いので、
// 中の場所を直接読む (vector も string も、先頭のアドレスから始まる。libstdc++ の決まった並び方)。範囲外のときは、本物の at() に任せる
template <class P> struct __attribute__((may_alias)) rt_w_span { P* b; P* e; };
struct __attribute__((may_alias)) rt_w_chars { char* b; std::size_t n; };
template <class V, class I> [[gnu::cold, gnu::noinline]] decltype(auto) rt_w_far(V& v, I i, int line) { rt_cur_line = line; return v.at(static_cast<std::size_t>(i)); }
[[noreturn, gnu::cold]] RT_PART void rt_w_far(std::size_t i, std::size_t n, int line) { rt_cur_line = line; rt_index_bad(static_cast<rt_int>(i), n); }
template <class T, class I> requires(!std::is_same_v<T, bool>) RT_W_HERE inline T& rt_vat(std::vector<T>& v, I i, int line) {
  const auto& s = reinterpret_cast<const rt_w_span<T>&>(v);
  if (__builtin_expect(static_cast<std::size_t>(i) >= static_cast<std::size_t>(s.e - s.b), 0)) return rt_w_far(v, i, line);
  return s.b[static_cast<std::size_t>(i)];
}
// cold: 範囲の外だったときに、先に呼ぶもの。写しで計算している変数を、見せる場所へ書く (RT_COLD)
template <class T, class I, class F> requires(!std::is_same_v<T, bool>) RT_W_HERE inline T& rt_vat(std::vector<T>& v, I i, int line, const F& cold) {
  const auto& s = reinterpret_cast<const rt_w_span<T>&>(v);
  if (__builtin_expect(static_cast<std::size_t>(i) >= static_cast<std::size_t>(s.e - s.b), 0)) { cold(); return rt_w_far(v, i, line); }
  return s.b[static_cast<std::size_t>(i)];
}
template <class T, class I, class F> requires(!std::is_same_v<T, bool>) RT_W_HERE inline const T& rt_vat(const std::vector<T>& v, I i, int line, const F& cold) { return rt_vat(const_cast<std::vector<T>&>(v), i, line, cold); }
template <class I, class F> RT_W_HERE inline char& rt_sat(std::string& v, I i, int line, const F& cold) {
  const auto& s = reinterpret_cast<const rt_w_chars&>(v);
  if (__builtin_expect(static_cast<std::size_t>(i) > s.n, 0)) { cold(); rt_w_far(static_cast<std::size_t>(i), s.n, line); }
  return s.b[static_cast<std::size_t>(i)];
}
template <class I, class F> RT_W_HERE inline const char& rt_sat(const std::string& v, I i, int line, const F& cold) { return rt_sat(const_cast<std::string&>(v), i, line, cold); }
template <class T, class I> requires(!std::is_same_v<T, bool>) RT_W_HERE inline const T& rt_vat(const std::vector<T>& v, I i, int line) { return rt_vat(const_cast<std::vector<T>&>(v), i, line); }
template <class I> RT_W_HERE inline char& rt_sat(std::string& v, I i, int line) { // s[s.size()] は、終わりの '\0'
  const auto& s = reinterpret_cast<const rt_w_chars&>(v);
  if (__builtin_expect(static_cast<std::size_t>(i) > s.n, 0)) rt_w_far(static_cast<std::size_t>(i), s.n, line);
  return s.b[static_cast<std::size_t>(i)];
}
template <class I> RT_W_HERE inline const char& rt_sat(const std::string& v, I i, int line) { return rt_sat(const_cast<std::string&>(v), i, line); }
// ほかの入れ物。requires: concept の条件の中では、使えない型なら「使えない」と答える (エラーにしない)
template <class V, class I> requires requires(V& v, std::size_t n) { v.at(n); } decltype(auto) rt_vat(V& v, I i, int line) { rt_cur_line = line; return v.at(static_cast<std::size_t>(i)); }
template <class V, class I> requires requires(V& v, std::size_t n) { v[n]; v.size(); } decltype(auto) rt_sat(V& v, I i, int line) { rt_cur_line = line; return v[rt_upto(i, v.size())]; }
template <class V, class I, class F> requires requires(V& v, std::size_t n) { v.at(n); } RT_W_HERE inline decltype(auto) rt_vat(V& v, I i, int line, const F& cold) { cold(); return rt_vat(v, i, line); }
template <class V, class I, class F> requires requires(V& v, std::size_t n) { v[n]; v.size(); } RT_W_HERE inline decltype(auto) rt_sat(V& v, I i, int line, const F& cold) { cold(); return rt_sat(v, i, line); }
// くり返しの間だけ、長さの変わらないリストや文字列の、場所と長さを手元に持つ。毎回メモリから読まずにすむ (src/gen.ts の views)
template <class V> struct rt_view {
  V* v;
  decltype(std::declval<V&>().data()) b;
  std::size_t n;
  RT_W_HERE explicit rt_view(V& x) : v(&x), b(x.data()), n(x.size()) {}
};
template <class V, class I> RT_W_HERE inline auto& rt_vat(const rt_view<V>& v, I i, int line) {
  if (__builtin_expect(static_cast<std::size_t>(i) >= v.n, 0)) rt_w_far(*v.v, i, line);
  return v.b[static_cast<std::size_t>(i)];
}
template <class V, class I, class F> RT_W_HERE inline auto& rt_vat(const rt_view<V>& v, I i, int line, const F& cold) {
  if (__builtin_expect(static_cast<std::size_t>(i) >= v.n, 0)) { cold(); rt_w_far(*v.v, i, line); }
  return v.b[static_cast<std::size_t>(i)];
}
template <class V, class I> RT_W_HERE inline auto& rt_sat(const rt_view<V>& v, I i, int line) {
  if (__builtin_expect(static_cast<std::size_t>(i) > v.n, 0)) rt_w_far(static_cast<std::size_t>(i), v.n, line);
  return v.b[static_cast<std::size_t>(i)];
}
template <class V, class I, class F> RT_W_HERE inline auto& rt_sat(const rt_view<V>& v, I i, int line, const F& cold) {
  if (__builtin_expect(static_cast<std::size_t>(i) > v.n, 0)) { cold(); rt_w_far(static_cast<std::size_t>(i), v.n, line); }
  return v.b[static_cast<std::size_t>(i)];
}

// ---- 送る・待つ ----
RT_PART void rt_w_send(const std::string& s) {
  if (!rt_w().linked) return;
  std::size_t at = 0;
  while (at < s.size()) {
#ifdef _WIN32
    const int n = _write(4, s.data() + at, static_cast<unsigned>(s.size() - at));
#else
    const auto n = ::write(4, s.data() + at, s.size() - at);
#endif
    if (n <= 0) return;
    at += static_cast<std::size_t>(n);
  }
}
RT_PART std::string rt_w_body() {
  auto& w = rt_w();
  rt_w_out o;
  std::string s = "\"fns\":[";
  int shown = 0;
  const rt_watch* top = rt_w_now.w1;
  std::vector<const rt_watch*> mine;
  const auto see = [&](const rt_w_kind& k, const void* p) {
    if (!k.ref || rt_w_ok(p, k.ref)) k.show(o, k.name, p);
    else { o.begin(k.name, ""); o.value("(もう使えない場所)"); o.s += '}'; }
  };
  for (const rt_frame* f = rt_w_now.f1; f && shown < 30; f = f->prev, shown++) { // 今いる関数から順に
    o.s.clear();
    mine.clear();
    for (int i = 0; i < f->n; i++) see(f->kinds[i], f->args[i]);
    for (; top && top->fr == f; top = top->prev) mine.push_back(top); // 関数の変数は、続けて積まれている
    for (auto it = mine.rbegin(); it != mine.rend(); ++it) { // 作った順に見せる
      const rt_watch* v = *it;
      if (!v->live) { see(*v->kind, v->p); continue; }
      const auto* m = static_cast<const rt_watch_slots*>(v);
      for (int i = 0; i < m->n; i++) if (*m->live >> m->kind[i].bit & 1) see(m->kind[i], m->many[i]); // 印がないのは、まだ作っていないか、もう消えたもの
    }
    s += (shown ? ",{\"n\":\"" : "{\"n\":\"") + std::string(f->name) + "\",\"at\":\"" + f->bid + "\",\"k\":[" + o.s + "]}";
  }
  o.s.clear();
  if (w.globals) w.globals(o);
  return s + "],\"globals\":[" + o.s + "]}\n";
}
RT_PART void rt_w_unwind() {
  auto& w = rt_w();
  if (rt_w_now.thrown) return;
  rt_w_now.thrown = true;
  rt_w_look |= 8;
  w.snap = rt_w_body();
}
// 止めずに、今の値を送る
RT_PART void rt_w_live() {
  auto& w = rt_w();
  if (rt_w_now.thrown) return;
  std::string s = rt_w_body();
  if (s == w.sent) return;
  w.sent = std::move(s);
  rt_w_send("{\"why\":\"live\",\"frame\":" + std::to_string(rt_st().frame) + ",\"at\":\"\",\"msg\":\"\"," + w.sent);
}
// 時間や入力を待つ間だけ、main のスレッドの変数を、ほかから見てもよいことにする。生成した C++ では `rt_w_rest{}, 待つ関数();` の形で使う
struct rt_w_rest {
  bool on;
  rt_w_rest() : on(rt_w().linked && rt_w_mine()) { if (on) rt_w().busy.unlock(); }
  rt_w_rest(const rt_w_rest&) = delete;
  ~rt_w_rest() { if (on) rt_w().busy.lock(); }
};
// std::cin を、待っている間は rt_w_rest になるものに取りかえる。読んだ文字はためないので、scanf などと混ぜても順番は変わらない
struct rt_w_cin : std::streambuf {
  std::streambuf* src;
  explicit rt_w_cin(std::streambuf* s) : src(s) {}
  int_type underflow() override { rt_w_rest r; return src->sgetc(); }
  int_type uflow() override { rt_w_rest r; return src->sbumpc(); }
  int_type pbackfail(int_type c) override { return traits_type::eq_int_type(c, traits_type::eof()) ? src->sungetc() : src->sputbackc(traits_type::to_char_type(c)); }
  std::streamsize xsgetn(char* p, std::streamsize n) override { return src->sgetn(p, n); }
  std::streamsize showmanyc() override { return src->in_avail(); }
  int sync() override { return src->pubsync(); }
};
// 今の値を全部送る。why: "at" ブロックの前 / "mark" 印の付いたブロックの前 / "frame" フレームの切れ目 / "error" エラー
RT_PART void rt_w_report(const char* why, const char* msg = "") {
  auto& w = rt_w();
  const int at = __atomic_load_n(&rt_w_now.at, __ATOMIC_RELAXED);
  rt_w_out m;
  m.text(msg);
  rt_w_send("{\"why\":\"" + std::string(why) + "\",\"frame\":" + std::to_string(rt_st().frame) + ",\"at\":\"" + (at ? "L" + std::to_string(at) : "") + "\",\"msg\":" + m.s + "," + (rt_w_now.thrown ? w.snap : rt_w_body()));
}
RT_PART void rt_w_stop(const char* why) {
  auto& w = rt_w();
  std::cout.flush();
  std::fflush(stdout);
  if (!rt_w().linked) { rt_w_mode = 0; return; }
  rt_w_mode = 1;
  w.sent.clear();
  rt_w_report(why);
  rt_stage_hold(true);
  while (rt_w_mode.load() == 1) {
    if (!rt_stage_wait()) { rt_w_mode = 0; break; } // ゲームの窓が閉じられた
    std::this_thread::sleep_for(std::chrono::milliseconds(4));
  }
  rt_stage_hold(false);
  if (const int m = rt_w_mode.load(); m == 0 || m > 3) rt_w_send("{\"why\":\"go\",\"fns\":[],\"globals\":[]}\n"); // ゲームの窓で F8 を押して続けたときのため
}
RT_PART void rt_w_slow(bool mark) {
  int m = rt_w_mode.load();
  if (!rt_w_mine()) return;
  if (mark) rt_w_stop("mark");
  else if (m == 1 || m == 2) rt_w_stop("at");
  else if (m == 5) { rt_w_mode.swap(m, 0); rt_w_live(); }
}
RT_PART void rt_w_set_marks(const char* p) { // "12,15"
  std::vector<unsigned char> on(1 << 16);
  bool any = false;
  for (int n = 0;; p++) {
    if (*p >= '0' && *p <= '9') { if (n < 6553) n = n * 10 + (*p - '0'); continue; }
    if (n > 0 && n < (1 << 16)) any = on[static_cast<std::size_t>(n)] = 1;
    n = 0;
    if (!*p) break;
  }
  for (std::size_t i = 0; i < on.size(); i++) __atomic_store_n(&rt_w_marks[i], on[i], __ATOMIC_RELAXED);
  if (any) rt_w_look |= 16; else rt_w_look &= ~16;
}
// ブロックの前で、止まるかもしれないとき
[[gnu::cold]] RT_PART void rt_w_at() noexcept {
  const int line = rt_w_now.at;
  if (rt_w_now.thrown && rt_w_mine()) { rt_w_now.thrown = false; rt_w_look &= ~8; } // catch されて、また動き出した
  const bool mark = line < (1 << 16) && __atomic_load_n(&rt_w_marks[line], __ATOMIC_RELAXED);
  if (mark || (rt_w_look.load(std::memory_order_relaxed) & 7)) rt_w_slow(mark);
}
RT_PART void rt_w_frame() {
  int m = rt_w_mode.load();
  rt_w().framed = true;
  if (m == 1 || m == 3) rt_w_stop("frame");
  else if (m > 3) { rt_w_mode.swap(m, 0); rt_w_live(); }
}
RT_PART void rt_w_end() { // main の終わり。すぐ終わるプログラムでも、最後の値が見えるように
  if (rt_w().linked && rt_w_mine()) rt_w_live();
}
// threads: thread や async を使うプログラム。ほかの thread が書いている途中の変数を読むと落ちるので、動いている間の値は送らない (止めたときと、終わりだけ)
RT_PART void rt_w_start(void (*globals)(rt_w_out&), bool threads = false) {
  auto& w = rt_w();
  rt_w_now.flying = reinterpret_cast<const unsigned*>(reinterpret_cast<const char*>(abi::__cxa_get_globals()) + sizeof(void*)); // 並び方は、C++ の決まり (Itanium C++ ABI) のとおり
  rt_w_now.main = rt_w_self();
  w.globals = globals;
  const char* pipe = std::getenv("CLATCH_PIPE"); // runner.cjs が付ける
  if (!pipe || *pipe != '1') return;
  w.linked = true;
  rt_fail_hook = [](const char* msg) { rt_w_report("error", msg); };
  if (const char* s = std::getenv("CLATCH_STEP"); s && *s == '1') rt_w_mode = 2; // 最初のブロックから、1 つずつ
#ifdef _WIN32
  _setmode(4, _O_BINARY);
#endif
  if (const char* s = std::getenv("CLATCH_MARKS")) rt_w_set_marks(s);
  w.busy.lock();
  std::cin.rdbuf(new rt_w_cin(std::cin.rdbuf())); // 終わるときも片付けない
  if (!threads) std::thread([] { // 0.1 秒ごとに、値を送ってもらう。4 はフレームの切れ目で、5 は次のブロックで送る
    for (;;) {
      std::this_thread::sleep_for(std::chrono::milliseconds(100));
      auto& w = rt_w();
      int m = 0;
      if (!rt_w_mode.swap(m, w.framed ? 4 : 5) && m == 4) rt_w_mode.swap(m, 5); // フレームが終わらない
      if (m = rt_w_mode.load(); m > 3 && w.busy.try_lock()) { // main のスレッドは、何かを待っている
        rt_w_mode.swap(m, 0);
        rt_w_live();
        w.busy.unlock();
      }
    }
  }).detach();
  std::thread([] {
    auto& m = rt_w_mode;
    std::string marks;
    bool reading = false;
    char c = 0;
#ifdef _WIN32
    while (_read(3, &c, 1) == 1)
#else
    while (::read(3, &c, 1) == 1)
#endif
    {
      if (c == 'b') { reading = true; marks.clear(); }
      else if (!reading) m = c == 'p' ? 1 : c == 's' ? 2 : c == 'f' ? 3 : 0;
      else if (c != '\n') marks += c;
      else { reading = false; rt_w_set_marks(marks.c_str()); }
    }
    rt_w_set_marks("");
    m = 0; // エディタがいなくなったら、止まったままにしない
  }).detach();
}
#define RT_W_JOIN2(a, b) a##b
#define RT_W_JOIN(a, b) RT_W_JOIN2(a, b)
// ブロックの前。ふだんは、場所を覚えて、止まる用事がないかを見るだけ。line は IR の行。
// どのブロックにも付くので、長い作品のビルド時間の半分近くを使っていた。なるべく短く書いて、g++ が考えることを減らしてある
// volatile: 毎回かならず読む (読むのを省かれると、くり返しの途中で止められない)
#define RT_AT(line) if (rt_w_now.at = line; *reinterpret_cast<const volatile int*>(&rt_w_look)) [[unlikely]] rt_w_at()
static_assert(sizeof rt_w_look == sizeof(int));
// くり返しの中の数の変数は、写しで計算して、見せる場所 (rt_s番号) へは必要なときだけ書く (src/gen.ts の heat)。
// rt_lk は、止まる用事があるか。くり返しの 1 回ごとに見る (RT_TURN)。rt_lm は、今見せる変数の印 (RT_SLOTS で決めた番号のビット)。... は、見せる場所へ書く文
#ifdef __x86_64__
#define RT_W_LOOK ({ int rt_r; __asm__ volatile("movl %1, %0" : "=r"(rt_r) : "m"(rt_w_look)); rt_r; }) // 読むのと比べるのを分けると、CPU が 1 度に片付けられる
#else
#define RT_W_LOOK *reinterpret_cast<const volatile int*>(&rt_w_look)
#endif
[[gnu::cold]] RT_PART int rt_w_here(int line) noexcept { rt_w_now.at = line; rt_w_at(); return RT_W_LOOK; } // くり返しの中で止まる
#define RT_OPEN(...) { int rt_lk = RT_W_LOOK; [[maybe_unused]] unsigned long long rt_lm = 0; __VA_ARGS__
#define RT_CLOSE(...) __VA_ARGS__ } }
#define RT_TURN() rt_lk = RT_W_LOOK
#define RT_HOT(line, ...) if (rt_lk) [[unlikely]] { __VA_ARGS__ rt_lk = rt_w_here(line); } // 失敗しない文の前
#define RT_COLD(c, line, ...) const auto c = [&]() __attribute__((always_inline)) { __VA_ARGS__ rt_w_now.at = line; }; if (rt_lk) [[unlikely]] { c(); rt_lk = rt_w_here(line); } // リストの番号を使う文の前
#define RT_ROOM(c, s, k) if (s.tight(k)) [[unlikely]] { c(); s.room(k); } // 後ろに足す文の前。入りきらないときは、引っこしで失敗するかもしれない
#define RT_SYNC(line, ...) __VA_ARGS__ rt_w_now.at = line; if (rt_lk) [[unlikely]] rt_lk = rt_w_here(line); // 失敗するかもしれない文の前
#define RT_WHEN(line, ...) __VA_ARGS__ rt_w_now.at = line, // 失敗するかもしれない条件の前
#define RT_KIND(T, name, b) rt_w_kind{name, 0, &rt_w_show<T>, b}
#define RT_SLOTS(g, list, ...) static constexpr rt_w_kind rt_sk##g[] = {RT_W_ALL list}; const void* const rt_sp##g[] = {__VA_ARGS__}; rt_watch_slots rt_sw##g(rt_fr, rt_sk##g, rt_sp##g, sizeof rt_sk##g / sizeof *rt_sk##g, &rt_lm); // くり返しの中で作る変数の、見せる場所。まとめて 1 度に登録する
#define RT_W_WATCH rt_watch_call
#define RT_FN(name, bid) rt_frame_here rt_fr(name, bid)
// 引数のある関数: RT_FNS("名前", "L番号", (RT_ARG(引数, "名前"), ...), RT_PTR(引数), ...)
#define RT_ARG(v, name) rt_w_kind{name, std::is_reference_v<decltype(v)> ? sizeof(v) : 0, &rt_w_show<std::remove_const_t<std::remove_reference_t<decltype(v)>>>}
#define RT_PTR(v) (const void*)__builtin_addressof(v)
#define RT_W_ALL(...) __VA_ARGS__
#define RT_FNS(name, bid, list, ...) static constexpr rt_w_kind rt_fk[] = {RT_W_ALL list}; const void* const rt_fp[] = {__VA_ARGS__}; rt_frame_here rt_fr(name, bid, rt_fk, rt_fp, sizeof rt_fk / sizeof *rt_fk)
#define RT_W_KIND(k, v, name) static constexpr rt_w_kind k{name, std::is_reference_v<decltype(v)> ? sizeof(v) : 0, &rt_w_show<std::remove_const_t<std::remove_reference_t<decltype(v)>>>}
#define RT_W_VAR(n, v, name) RT_W_KIND(RT_W_JOIN(rt_wk, n), v, name); RT_W_WATCH RT_W_JOIN(rt_wv, n)(rt_fr, RT_W_JOIN(rt_wk, n), (const void*)__builtin_addressof(v))
#define RT_VAR(v, name) RT_W_VAR(__COUNTER__, v, name)
// for (int i = 0; ...) の i は、くり返しの間ずっと同じ場所にある。1 回目に登録したら、あとは確かめるだけにする
#define RT_W_LOOP(n, w, v, name) RT_W_KIND(RT_W_JOIN(rt_wk, n), v, name); if (__builtin_expect(!w.kind, 0)) w.set(rt_fr, RT_W_JOIN(rt_wk, n), (const void*)__builtin_addressof(v))
#define RT_LOOP(w, v, name) RT_W_LOOP(__COUNTER__, w, v, name)
