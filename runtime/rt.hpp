// CLatch 試作ランタイム (C++20)。生成コードが #include する。
// ステージ・描画・入力は未実装。後で静的ライブラリへ切り出す。
// C++20 を使う。言語の演算子は生成コード上で標準C++の演算子を使う。
#pragma once
#if defined(RT_FAST_NEW) && !defined(RT_PARTS_READY)
#if !defined(RT_FILE_NO) || RT_FILE_NO == 1 // 分かれた C++ をつなぐときは、1 つ目 (main.cpp) にだけ入れる
#include "rt_alloc.hpp"
#endif
#endif
#include <algorithm>
#include <atomic>
#include <charconv>
#if defined(RT_QUICK) && __has_include(<bits/chrono.h>)
#include <bits/chrono.h> // <chrono> は、読むだけで 0.4 秒かかる (暦や、時刻を文字にする所が重い)。時計とスレッドには、これで足りる
#else
#include <chrono>
#endif
#include <cmath>
#include <coroutine>
#include <optional>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <functional>
#include <exception>
#include <iostream>
#include <limits>
#include <map>
#include <numbers>
#include <random>
#include <stdexcept>
#include <string>
#include <type_traits>
#include <utility>
#include <vector>

// 部品の関数の書き方。ふつうは inline。
// エディタの「実行」の「確認用」(-O0) では、pch.cjs が、部品を先に -O2 でコンパイルしておき (parts.o)、つなぐだけにする。
// そのとき、プログラムの側では「中身は、ほかの所にある」という印になる。ひな形 (template) には使えない
#ifndef RT_PART
#define RT_PART inline
#endif

#ifdef _WIN32
extern "C" __declspec(dllimport) int __stdcall SetConsoleOutputCP(unsigned int);
#endif
// Windows のコンソールを UTF-8 にする (日本語の出力用)
inline const int rt_init_console = []() {
#ifdef _WIN32
  SetConsoleOutputCP(65001);
#endif
  return 0;
}();

using rt_int = std::int64_t;
using rt_str = std::string; // ゲームAPI用の別名
using rt_bytes = std::vector<std::uint8_t>;
template <class T> using rt_list = std::vector<T>;
template <class K, class V> using rt_dict = std::map<K, V>; // 順序が毎回同じになるよう std::map

// list<bool> / dict の bool 要素用 (std::vector<bool> は参照を返せないため)
struct rt_bool {
  bool v = false;
  rt_bool() = default;
  rt_bool(bool b) : v(b) {}
  operator bool() const { return v; }
};

// ---- エラー停止 ----
inline thread_local int rt_cur_line = 0; // 最後に使った C++ の行 (rt_debug.hpp が記録する)
#ifdef RT_EXPORT
void rt_export_error(const char* msg); // 書き出したゲームでは、窓で知らせる (rt_export.cpp)
#endif
// 手分けして計算している間 (rt_parallel.hpp) は true。エラーは、手分けを頼んだ側に持ち帰ってから知らせる
inline thread_local bool rt_in_parallel = false;
struct rt_stop { std::string msg, bid; };
#ifdef RT_WATCH
inline std::atomic<int> rt_w_look{0}; // ブロックの前で見るもの。0 なら、止まる用事はない。下の 3 ビットが rt_w_mode、8 は「例外で片付けている途中」、16 は「『ここで止まる』印がある」
struct rt_w_mode_t { // 0 動かす / 1 止める / 2 次のブロックで止まる / 3 次のフレームで止まる / 4 と 5 今の値を送る (rt_watch.hpp)
  int load() const { return rt_w_look.load() & 7; }
  operator int() const { return load(); }
  void operator=(int m) { int v = rt_w_look.load(); while (!rt_w_look.compare_exchange_weak(v, (v & ~7) | m)) {} }
  bool swap(int& was, int m) { // was のときだけ m にする。ちがっていたら、今の値を was に入れる
    int v = rt_w_look.load();
    while ((v & 7) == was) if (rt_w_look.compare_exchange_weak(v, (v & ~7) | m)) return true;
    was = v & 7;
    return false;
  }
};
inline rt_w_mode_t rt_w_mode;
inline void (*rt_fail_hook)(const char*) = nullptr; // エラーで止まる直前に、今の値を送る (rt_watch.hpp)
#endif
[[noreturn]] RT_PART void rt_fail(const char* msg, const char* bid) {
  if (rt_in_parallel) throw rt_stop{msg, bid ? bid : ""};
  std::cout.flush();
  std::fflush(stdout);
  std::fprintf(stderr, bid && *bid ? "実行時エラー: %s (%s)\n" : "実行時エラー: %s\n", msg, bid);
  std::fflush(stderr);
#ifdef RT_WATCH
  if (auto h = rt_fail_hook) { rt_fail_hook = nullptr; h(msg); }
#endif
#ifdef RT_EXPORT
  rt_export_error(msg);
#endif
  std::exit(1);
}
#if RT_FAST_NEW == 2 && !defined(RT_PARTS_READY)
#if !defined(RT_FILE_NO) || RT_FILE_NO == 1
void rt_al_twice() { rt_in_parallel = false; rt_fail("同じものを 2 回 delete しています", ""); }
#endif
#endif
[[noreturn]] RT_PART void rt_fail_index(rt_int i, std::size_t n, const char* bid) {
  char buf[128];
  std::snprintf(buf, sizeof buf, "範囲外アクセス: 添字 %lld / 長さ %llu", static_cast<long long>(i),
                static_cast<unsigned long long>(n));
  rt_fail(buf, bid);
}
[[noreturn]] RT_PART void rt_unreachable() { __builtin_unreachable(); }

// ---- スコープ終了時実行 (defer 構文用 RAII ガード) ----
template <class Fn> struct rt_defer_t {
  Fn fn;
  explicit rt_defer_t(Fn&& f) : fn(std::forward<Fn>(f)) {}
  rt_defer_t(const rt_defer_t&) = delete;
  ~rt_defer_t() { fn(); }
};


// ---- 添字アクセス (常に境界チェックあり。負の添字は範囲外) ----
template <class T> T& rt_at(std::vector<T>& v, rt_int i, const char* bid) {
  if (i < 0 || static_cast<std::uint64_t>(i) >= v.size()) rt_fail_index(i, v.size(), bid);
  return v[static_cast<std::size_t>(i)];
}
template <class T> const T& rt_at(const std::vector<T>& v, rt_int i, const char* bid) {
  if (i < 0 || static_cast<std::uint64_t>(i) >= v.size()) rt_fail_index(i, v.size(), bid);
  return v[static_cast<std::size_t>(i)];
}
RT_PART rt_str rt_str_at(const rt_str& s, rt_int i, const char* bid) {
  if (i < 0 || static_cast<std::uint64_t>(i) >= s.size()) rt_fail_index(i, s.size(), bid);
  return rt_str(1, s[static_cast<std::size_t>(i)]);
}
// 辞書の取得: キーがなければエラー停止
template <class M, class K> auto& rt_dget(M& m, const K& k, const char* bid) {
  auto it = m.find(typename M::key_type(k));
  if (it == m.end()) rt_fail("辞書に存在しないキーです", bid);
  return it->second;
}
template <class M, class K> const auto& rt_dget(const M& m, const K& k, const char* bid) {
  auto it = m.find(typename M::key_type(k));
  if (it == m.end()) rt_fail("辞書に存在しないキーです", bid);
  return it->second;
}

// ---- 算術 ----
// nan / inf を生む演算はエラー停止
inline double rt_fin(double r, const char* bid) {
  if (!std::isfinite(r)) rt_fail("計算結果が nan または inf になりました", bid);
  return r;
}
inline double rt_div(double a, double b, const char* bid) {
  if (b == 0.0) rt_fail("ゼロで割りました", bid);
  return rt_fin(a / b, bid);
}
// 整数除算・剰余は C++ 準拠 (0方向切り捨て)
inline rt_int rt_idiv(rt_int a, rt_int b, const char* bid) {
  if (b == 0) rt_fail("ゼロで割りました", bid);
  if (b == -1) return static_cast<rt_int>(0ULL - static_cast<std::uint64_t>(a)); // INT64_MIN / -1 もラップ
  return a / b;
}
inline rt_int rt_mod(rt_int a, rt_int b, const char* bid) {
  if (b == 0) rt_fail("ゼロで割りました", bid);
  if (b == -1) return 0;
  return a % b;
}
RT_PART void rt_add_assign(double& a, double b, const char* bid) { a = rt_fin(a + b, bid); }
RT_PART void rt_sub_assign(double& a, double b, const char* bid) { a = rt_fin(a - b, bid); }
RT_PART void rt_mul_assign(double& a, double b, const char* bid) { a = rt_fin(a * b, bid); }
RT_PART void rt_div_assign(double& a, double b, const char* bid) { a = rt_div(a, b, bid); }

// ---- 数学 (三角関数はラジアン。nan / inf になるものはエラー停止) ----
RT_PART double rt_sin(double x, const char* bid) { return rt_fin(std::sin(x), bid); }
RT_PART double rt_cos(double x, const char* bid) { return rt_fin(std::cos(x), bid); }
RT_PART double rt_atan2(double y, double x, const char* bid) { return rt_fin(std::atan2(y, x), bid); }
inline double rt_sqrt(double x, const char* bid) {
  if (x < 0.0) rt_fail("負の数の平方根は計算できません", bid);
  return std::sqrt(x);
}
RT_PART double rt_pi(const char*) { return 3.14159265358979323846; }
RT_PART double rt_to_rad(double d, const char* bid) { return rt_fin(d * (3.14159265358979323846 / 180.0), bid); }
RT_PART double rt_to_deg(double r, const char* bid) { return rt_fin(r * (180.0 / 3.14159265358979323846), bid); }
inline rt_int rt_to_int(double x, const char* bid) { // 0方向へ切り捨て
  const double min = static_cast<double>(std::numeric_limits<int>::lowest());
  const double max_exclusive = static_cast<double>(std::numeric_limits<int>::max()) + 1.0;
  if (!(x >= min && x < max_exclusive)) rt_fail("int の範囲を超えています", bid);
  return static_cast<rt_int>(x);
}

// ---- 乱数 (xoshiro256**。標準ライブラリの分布は実装で結果が違うので使わない) ----
// 標準のシードは固定: 実行のたびに同じ数列になる。random_randomize() だけが毎回変わる。
struct rt_rng_t { std::uint64_t s[4]; };
inline std::uint64_t rt_splitmix(std::uint64_t& x) {
  x += 0x9E3779B97F4A7C15ULL;
  std::uint64_t z = x;
  z = (z ^ (z >> 30)) * 0xBF58476D1CE4E5B9ULL;
  z = (z ^ (z >> 27)) * 0x94D049BB133111EBULL;
  return z ^ (z >> 31);
}
RT_PART void rt_seed_with(std::uint64_t seed) {
  extern rt_rng_t* rt_rng_ptr();
  std::uint64_t x = seed;
  for (int i = 0; i < 4; i++) rt_rng_ptr()->s[i] = rt_splitmix(x);
}
inline rt_rng_t* rt_rng_ptr() {
  static rt_rng_t r = [] { rt_rng_t t; std::uint64_t x = 0; for (int i = 0; i < 4; i++) t.s[i] = rt_splitmix(x); return t; }();
  if (rt_in_parallel) { // 手分けしている間は、スレッドごとに別の数列を使う (同じものを同時に進めると壊れる)
    static std::atomic<std::uint64_t> count{0};
    thread_local rt_rng_t mine = [] { rt_rng_t t; std::uint64_t x = r.s[0] ^ (++count * 0xD1B54A32D192ED03ULL); for (int i = 0; i < 4; i++) t.s[i] = rt_splitmix(x); return t; }();
    return &mine;
  }
  return &r;
}
RT_PART std::uint64_t rt_rotl(std::uint64_t x, int k) { return (x << k) | (x >> (64 - k)); }
inline rt_int rt_u64_to_i64(std::uint64_t x) {
  if (x <= static_cast<std::uint64_t>(std::numeric_limits<rt_int>::max())) return static_cast<rt_int>(x);
  return std::numeric_limits<rt_int>::min() + static_cast<rt_int>(x - (std::uint64_t{1} << 63));
}
inline std::uint64_t rt_next() {
  std::uint64_t* s = rt_rng_ptr()->s;
  const std::uint64_t result = rt_rotl(s[1] * 5, 7) * 9;
  const std::uint64_t t = s[1] << 17;
  s[2] ^= s[0]; s[3] ^= s[1]; s[1] ^= s[2]; s[0] ^= s[3];
  s[2] ^= t;
  s[3] = rt_rotl(s[3], 45);
  return result;
}
inline rt_int rt_random_int(rt_int a, rt_int b, const char* bid) { // 両端を含む。偏りが出ないよう棄却法で選ぶ
  if (a > b) rt_fail("random_int の最小値が最大値より大きいです", bid);
  constexpr std::uint64_t sign = std::uint64_t{1} << 63;
  const std::uint64_t lo = static_cast<std::uint64_t>(a) ^ sign;
  const std::uint64_t hi = static_cast<std::uint64_t>(b) ^ sign;
  const std::uint64_t range = hi - lo + 1;
  if (range == 0) return rt_u64_to_i64(rt_next() ^ sign); // 全範囲
  const std::uint64_t threshold = (0 - range) % range;
  std::uint64_t r;
  do r = rt_next(); while (r < threshold);
  return rt_u64_to_i64((lo + r % range) ^ sign);
}
RT_PART double rt_random_double(const char*) { return static_cast<double>(rt_next() >> 11) * (1.0 / 9007199254740992.0); }
RT_PART void rt_random_seed(rt_int seed, const char*) { rt_seed_with(static_cast<std::uint64_t>(seed)); }
RT_PART void rt_random_randomize(const char*) {
  std::random_device rd;
  const std::uint64_t t = static_cast<std::uint64_t>(std::chrono::high_resolution_clock::now().time_since_epoch().count());
  rt_seed_with((static_cast<std::uint64_t>(rd()) << 32) ^ rd() ^ t);
}

// ---- 試作専用: 文字出力 (描画が入ったら削除) ----
RT_PART std::string rt_utf8(const rt_str& s) {
  return s;
}
RT_PART void rt_out(const std::string& s) { std::fwrite(s.data(), 1, s.size(), stdout); std::fputc('\n', stdout); }
RT_PART void rt_print(rt_int v) { rt_out(std::to_string(static_cast<long long>(v))); }
RT_PART void rt_print(double v) {
  char buf[64];
  auto r = std::to_chars(buf, buf + sizeof buf, v); // 最短の表記
  std::string s(buf, r.ptr);
  if (s.find_first_of(".eEn") == std::string::npos) s += ".0"; // double だと分かるようにする
  rt_out(s);
}
RT_PART void rt_print(bool v) { rt_out(v ? "true" : "false"); }
RT_PART void rt_print(const rt_str& v) { rt_out(rt_utf8(v)); }

#include "rt_stdlib.hpp"
#include "rt_fast.hpp"
#include "rt_parallel.hpp"
#include "rt_gpu.hpp"
#include "rt_stage.hpp"
#include "rt_3d.hpp"
#ifdef RT_WATCH
#include "rt_watch.hpp"
#endif
RT_PART rt_int rt_frame_count(const char*) { return static_cast<rt_int>(rt_st().frame); }

// ---- コルーチン ----
// 1スレッド。1フレームで全スクリプトが次の中断点まで進む (設計書 第6章)。
inline std::vector<std::coroutine_handle<>>& rt_pending() {
  static std::vector<std::coroutine_handle<>> v;
  return v;
}
struct rt_next_frame_t {
  bool await_ready() const noexcept { return false; }
  void await_suspend(std::coroutine_handle<> h) const { rt_pending().push_back(h); }
  void await_resume() const noexcept {}
};
RT_PART rt_next_frame_t rt_next_frame() { return {}; } // co_await rt_next_frame(); = 次のフレームまで待つ

struct rt_final_awaiter {
  bool await_ready() const noexcept { return false; }
  template <class P> std::coroutine_handle<> await_suspend(std::coroutine_handle<P> h) const noexcept {
    std::coroutine_handle<> c = h.promise().cont;
    if (c) return c;
    return std::noop_coroutine();
  }
  void await_resume() const noexcept {}
};
template <class T> struct rt_promise {
  std::coroutine_handle<> cont;
  std::exception_ptr err; // 中で投げられて catch されなかった例外。待っている側へ伝える
  std::optional<T> value; // 引数なしでは作れないクラスも返せるように
  void return_value(T v) { value.emplace(std::move(v)); }
};
template <> struct rt_promise<void> {
  std::coroutine_handle<> cont;
  std::exception_ptr err;
  void return_void() {}
};
template <class T> struct rt_task {
  struct promise_type : rt_promise<T> {
    rt_task get_return_object() { return rt_task{std::coroutine_handle<promise_type>::from_promise(*this)}; }
    std::suspend_always initial_suspend() noexcept { return {}; }
    rt_final_awaiter final_suspend() noexcept { return {}; }
    void unhandled_exception() { this->err = std::current_exception(); }
  };
  std::coroutine_handle<promise_type> h;
  explicit rt_task(std::coroutine_handle<promise_type> hh) : h(hh) {}
  rt_task(rt_task&& o) noexcept : h(std::exchange(o.h, {})) {}
  rt_task(const rt_task&) = delete;
  ~rt_task() { if (h) h.destroy(); }
  bool await_ready() const noexcept { return false; }
  std::coroutine_handle<> await_suspend(std::coroutine_handle<> c) {
    h.promise().cont = c;
    return h;
  }
  T await_resume() {
    if (h.promise().err) std::rethrow_exception(h.promise().err);
    if constexpr (std::is_void_v<T>) return;
    else return std::move(*h.promise().value);
  }
};

// 途中で待たない main を、ほかと同じように動かす
RT_PART rt_task<void> rt_plain(void (*f)()) {
  f();
  co_return;
}

// 最後まで catch されなかった例外を、日本語のエラーにして止める。
// 確認用 (-O0) では、エラーの場所を C++ の行番号で出す (rt_debug.hpp が rt_cur_line に記録する)。
RT_PART void rt_report(std::exception_ptr e) {
  std::string msg, where;
  if (rt_cur_line > 0) where = " (C++ " + std::to_string(rt_cur_line) + "行目)";
  try { std::rethrow_exception(e); }
  catch (const std::out_of_range& x) {
    const std::string w = x.what();
    const auto a = w.find("(which is "), b = a == std::string::npos ? a : w.find("(which is ", a + 1);
    msg = "範囲外アクセス: 番号かキーが、中身の範囲にありません";
    if (b != std::string::npos) {
      std::string n = w.substr(a + 10, w.find(')', a) - a - 10);
      if (n.size() >= 19) n = std::to_string(static_cast<long long>(std::strtoull(n.c_str(), nullptr, 10))); // 負の番号
      msg = "範囲外アクセス: 番号 " + n + " / 長さ " + w.substr(b + 10, w.find(')', b) - b - 10);
    } else if (w.find("map") != std::string::npos || w.find("_Map") != std::string::npos) msg = "辞書にないキーです";
    else if (w == "stoi" || w == "stod" || w == "stol" || w == "stoll" || w == "stof") msg = "数が大きすぎて、その型に入りません";
    else if (w.find("::") == std::string::npos) msg = "例外が起きました: " + w; // 自分で投げた out_of_range
    msg += where;
  }
  catch (const std::bad_function_call&) { msg = "中身のない関数を呼び出しました" + where; }
  catch (const std::invalid_argument& x) {
    const std::string w = x.what();
    msg = (w == "stoi" || w == "stod" || w == "stol" || w == "stoll" || w == "stof" ? "文字列を数として読めません" : "例外が起きました: " + w) + where;
  }
  catch (const std::exception& x) { msg = std::string("例外が起きました: ") + x.what() + where; }
  catch (const std::string& x) { msg = "throw が catch されませんでした: " + x; }
  catch (const char* x) { msg = std::string("throw が catch されませんでした: ") + x; }
  catch (int x) { msg = "throw が catch されませんでした: " + std::to_string(x); }
  catch (...) { msg = "throw が catch されませんでした"; }
  rt_fail(msg.c_str(), "");
}
template <class Tasks> inline void rt_check_tasks(Tasks& tasks) {
  for (auto& t : tasks) if (t.h && t.h.promise().err) rt_report(t.h.promise().err);
}

// 全スクリプトを開始し、フレームごとに待っているものを再開する。
// 1フレーム = 入力の更新 -> 全スクリプトが次の中断点まで進む -> 溜めた描画をまとめて塗る -> 画面へ。
// ステージを使うときは、スクリプトが終わってもウィンドウを閉じるまで続ける。
// maxFrames >= 0 なら、そのフレーム数で止める (試作用)。
RT_PART int rt_run(std::vector<rt_task<void>>& tasks, long maxFrames) {
  rt_fast_streams();
  rt_st().frame = 0;
  rt_stage_begin_frame();
  for (auto& t : tasks) t.h.resume();
  rt_check_tasks(tasks);
  std::cout.flush(); // エディタのコンソールに、すぐ出るようにする (ためたままだと、終わるまで見えない)
  rt_stage_end_frame();
  long frame = 0;
  while ((!rt_pending().empty() || rt_stage_open()) && !rt_st().quit && (maxFrames < 0 || frame < maxFrames)) {
#ifdef RT_WATCH
    rt_w_frame(); // フレームの切れ目
#endif
    ++frame;
    rt_st().frame = frame;
    rt_stage_begin_frame();
    auto cur = std::move(rt_pending());
    rt_pending().clear();
    for (auto h : cur) h.resume();
    rt_check_tasks(tasks);
    std::cout.flush();
    rt_stage_end_frame();
  }
  // スクリプトの変数を、窓を片付ける前に消す (デストラクタの中で絵をかいても落ちないように)
  rt_pending().clear();
  tasks.clear();
  std::cout.flush();
  rt_stage_shutdown();
  std::fflush(stdout);
  return 0;
}
#if defined(RT_QUICK) && (defined(RT_LIGHT) || !defined(RT_PARTS_READY)) // 「速い」では、その場に埋めこむほうが速いので、使わない
#include "rt_ready.hpp"
#endif
