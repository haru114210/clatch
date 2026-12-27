// CLatch 標準ライブラリ拡張 (C++20)。rt.hpp から include される。
// 数学・文字列・コレクション/アルゴリズム・ビット操作・時間・デバッグ・I/O・ファイル操作。
#pragma once
#include <algorithm>
#include <array>
#include <bit>
#include <cctype>
#include <charconv>
#include <cmath>
#include <cstdint>
#include <cstring>
#include <cstdio>
#include <cstdlib>
#include <filesystem>
#include <fstream>
#include <iostream>
#include <limits>
#include <map>
#include <numbers>
#include <numeric>
#include <sstream>
#include <string>
#include <tuple>
#include <type_traits>
#include <utility>
#include <vector>

// ---- 1. 数学・数値 (<cmath>, <algorithm>) ----
RT_PART double rt_tan(double x, const char* bid) { return rt_fin(std::tan(x), bid); }
inline double rt_asin(double x, const char* bid) {
  if (x < -1.0 || x > 1.0) rt_fail("asin の引数が -1〜1 の範囲外です", bid);
  return rt_fin(std::asin(x), bid);
}
inline double rt_acos(double x, const char* bid) {
  if (x < -1.0 || x > 1.0) rt_fail("acos の引数が -1〜1 の範囲外です", bid);
  return rt_fin(std::acos(x), bid);
}
RT_PART double rt_atan(double x, const char* bid) { return rt_fin(std::atan(x), bid); }
RT_PART double rt_sinh(double x, const char* bid) { return rt_fin(std::sinh(x), bid); }
RT_PART double rt_cosh(double x, const char* bid) { return rt_fin(std::cosh(x), bid); }
RT_PART double rt_tanh(double x, const char* bid) { return rt_fin(std::tanh(x), bid); }
RT_PART double rt_exp(double x, const char* bid) { return rt_fin(std::exp(x), bid); }
inline double rt_log(double x, const char* bid) {
  if (x <= 0.0) rt_fail("log の引数は正の数である必要があります", bid);
  return rt_fin(std::log(x), bid);
}
inline double rt_log10(double x, const char* bid) {
  if (x <= 0.0) rt_fail("log10 の引数は正の数である必要があります", bid);
  return rt_fin(std::log10(x), bid);
}
inline double rt_log2(double x, const char* bid) {
  if (x <= 0.0) rt_fail("log2 の引数は正の数である必要があります", bid);
  return rt_fin(std::log2(x), bid);
}
// 整数どうしの累乗 (10 の 3 乗など) と、2 乗。小数で正確に表せる答えだけ自分で出し、ほかは本物に任せる
inline double rt_pow_fast(double x, double y) {
  if (y == 2) return x * x;
  if (y >= 0 && y <= 64 && y == static_cast<int>(y)) {
    double r = 1, b = x;
    for (int n = static_cast<int>(y);;) {
      if (n & 1) r *= b;
      n >>= 1;
      if (!n) break;
      b *= b;
    }
    if (x == std::trunc(x) && std::fabs(r) <= 9007199254740992.0) return r; // 途中もここまでなら、誤差は出ない
  }
  return std::pow(x, y);
}
template <class A, class B> auto rt_quick_pow(const A& a, const B& b) {
  if constexpr (std::is_arithmetic_v<A> && std::is_arithmetic_v<B> && std::is_same_v<decltype(std::pow(a, b)), double>) return rt_pow_fast(static_cast<double>(a), static_cast<double>(b));
  else return std::pow(a, b);
}
namespace std { using ::rt_quick_pow; }
RT_PART double rt_pow(double a, double b, const char* bid) { return rt_fin(rt_pow_fast(a, b), bid); }
RT_PART double rt_hypot(double x, double y, const char* bid) { return rt_fin(std::hypot(x, y), bid); }
RT_PART double rt_fabs(double x, const char*) { return std::fabs(x); }
RT_PART rt_int rt_iabs(rt_int x, const char*) { return x < 0 ? static_cast<rt_int>(0ULL - static_cast<std::uint64_t>(x)) : x; }
RT_PART double rt_floor(double x, const char*) { return std::floor(x); }
RT_PART double rt_ceil(double x, const char*) { return std::ceil(x); }
RT_PART double rt_round(double x, const char*) { return std::round(x); }
RT_PART double rt_trunc(double x, const char*) { return std::trunc(x); }
// 小数の余り。答えは std::fmod とぴったり同じで、割り算のかわりに逆数をかけるので、2 倍ほど速い。
// 何回分引くか (q) は、逆数の端数で 1 だけずれることがある。そのときは答えが 0 以上 b 未満に入らないので、std::fmod に任せる。とても大きい数も任せる
[[gnu::cold, gnu::noinline]] inline double rt_rem_far(double a, double b) { return std::fmod(a, b); }
[[gnu::always_inline]] inline double rt_rem_pos(double a, double b) {
#ifdef __FMA__
  const double q = __builtin_trunc(a * (1.0 / b)), r = __builtin_fma(-q, b, a); // 途中で端数を捨てない引き算 (FMA)
  if (a > 0 && a < b * 0x1p50 && r >= 0 && r < b) [[likely]] return r;
#else
  if (a > 0 && b >= 1 && b <= 0x1p20 && b == static_cast<int>(b) && a < b * 0x1p30) [[likely]] { // b が整数なら、q * b に端数が出ない
    const double r = a - static_cast<int>(a * (1.0 / b)) * b;
    if (r >= 0 && r < b) [[likely]] return r;
  }
#endif
  return rt_rem_far(a, b);
}
[[gnu::noinline]] inline double rt_rem_neg(double a, double b) { return -rt_rem_pos(-a, b); }
[[gnu::always_inline]] inline double rt_rem(double a, double b) { return a < 0 ? rt_rem_neg(a, b) : rt_rem_pos(a, b); }
inline double rt_fmod(double a, double b, const char* bid) {
  if (b == 0.0) rt_fail("fmod の第2引数がゼロです", bid);
  return rt_fin(rt_rem(a, b), bid);
}
// about は a / b のだいたいの値。a と同時に計算しておけるので、待ち時間が減る (src/gen.ts の nearly)。ずれていれば答えが範囲に入らないので、計算し直す。b は 0 ではない
[[gnu::noinline]] inline double rt_fmod_again(double a, double b, const char* bid) { return rt_fmod(a, b, bid); }
[[gnu::always_inline]] inline double rt_fmod_near(double a, [[maybe_unused]] double about, double b, const char* bid) {
#ifdef __FMA__
  const double r = __builtin_fma(-__builtin_trunc(about), b, a);
  if (a > 0 && a < b * 0x1p50 && r >= 0 && r < b) [[likely]] return r;
  return rt_fmod_again(a, b, bid);
#else
  return rt_fmod(a, b, bid);
#endif
}
RT_PART double rt_sign(double x, const char*) { return x > 0.0 ? 1.0 : (x < 0.0 ? -1.0 : 0.0); }
RT_PART double rt_min_d(double a, double b, const char*) { return a < b ? a : b; }
RT_PART double rt_max_d(double a, double b, const char*) { return a > b ? a : b; }
inline double rt_clamp_d(double x, double lo, double hi, const char* bid) {
  if (lo > hi) rt_fail("clamp_d の最小値が最大値より大きいです", bid);
  return std::clamp(x, lo, hi);
}
RT_PART rt_int rt_min_i(rt_int a, rt_int b, const char*) { return a < b ? a : b; }
RT_PART rt_int rt_max_i(rt_int a, rt_int b, const char*) { return a > b ? a : b; }
inline rt_int rt_clamp_i(rt_int x, rt_int lo, rt_int hi, const char* bid) {
  if (lo > hi) rt_fail("clamp_i の最小値が最大値より大きいです", bid);
  return std::clamp(x, lo, hi);
}
inline double rt_lerp(double a, double b, double t, const char* bid) {
  return rt_fin(a + (b - a) * t, bid);
}
RT_PART bool rt_is_nan(double x, const char*) { return std::isnan(x); }
RT_PART bool rt_is_inf(double x, const char*) { return std::isinf(x); }
RT_PART bool rt_is_finite(double x, const char*) { return std::isfinite(x); }
RT_PART double rt_to_double(rt_int x, const char*) { return static_cast<double>(x); }
RT_PART std::uint32_t rt_to_uint(rt_int x, const char*) { return static_cast<std::uint32_t>(x); }

// ---- 2. 文字列操作 (<string>, <cctype>) ----
RT_PART rt_int rt_str_len(const rt_str& s, const char*) { return static_cast<rt_int>(s.size()); }
RT_PART rt_str rt_str_sub(const rt_str& s, rt_int pos, rt_int count, const char* bid) {
  if (pos < 0 || count < 0 || static_cast<std::size_t>(pos) > s.size()) {
    rt_fail("substr の場所か文字数が、文字列の範囲にありません", bid);
  }
  return s.substr(static_cast<std::size_t>(pos), static_cast<std::size_t>(count));
}
RT_PART rt_int rt_str_find(const rt_str& s, const rt_str& needle, const char*) {
  const std::size_t p = s.find(needle);
  return p == rt_str::npos ? -1 : static_cast<rt_int>(p);
}
RT_PART rt_int rt_str_rfind(const rt_str& s, const rt_str& needle, const char*) {
  const std::size_t p = s.rfind(needle);
  return p == rt_str::npos ? -1 : static_cast<rt_int>(p);
}
RT_PART bool rt_str_contains(const rt_str& s, const rt_str& needle, const char*) {
  return s.find(needle) != rt_str::npos;
}
RT_PART bool rt_str_starts_with(const rt_str& s, const rt_str& prefix, const char*) {
  return s.starts_with(prefix);
}
RT_PART bool rt_str_ends_with(const rt_str& s, const rt_str& suffix, const char*) {
  return s.ends_with(suffix);
}
RT_PART rt_str rt_str_replace(const rt_str& s, const rt_str& from, const rt_str& to, const char* bid) {
  if (from.empty()) rt_fail("置きかえる前の文字列が空です", bid);
  rt_str res = s;
  std::size_t pos = 0;
  while ((pos = res.find(from, pos)) != rt_str::npos) {
    res.replace(pos, from.size(), to);
    pos += to.size();
  }
  return res;
}
RT_PART rt_str rt_str_upper(rt_str s, const char*) {
  for (char& c : s) c = static_cast<char>(std::toupper(static_cast<unsigned char>(c)));
  return s;
}
RT_PART rt_str rt_str_lower(rt_str s, const char*) {
  for (char& c : s) c = static_cast<char>(std::tolower(static_cast<unsigned char>(c)));
  return s;
}
RT_PART rt_str rt_str_trim(const rt_str& s, const char*) {
  std::size_t a = 0;
  while (a < s.size() && std::isspace(static_cast<unsigned char>(s[a]))) ++a;
  std::size_t b = s.size();
  while (b > a && std::isspace(static_cast<unsigned char>(s[b - 1]))) --b;
  return s.substr(a, b - a);
}
RT_PART rt_str rt_str_repeat(const rt_str& s, rt_int n, const char* bid) {
  if (n < 0) rt_fail("くり返す回数が負です", bid);
  rt_str res;
  res.reserve(s.size() * static_cast<std::size_t>(n));
  for (rt_int i = 0; i < n; ++i) res += s;
  return res;
}
RT_PART rt_str rt_str_concat(const rt_str& a, const rt_str& b, const char*) { return a + b; }
RT_PART rt_str rt_str_from_int(rt_int x, const char*) { return std::to_string(static_cast<long long>(x)); }
RT_PART rt_str rt_str_from_uint(std::uint32_t x, const char*) { return std::to_string(x); }
RT_PART rt_str rt_str_from_double(double x, const char*) {
  char buf[64];
  auto r = std::to_chars(buf, buf + sizeof buf, x);
  return rt_str(buf, r.ptr);
}
RT_PART rt_str rt_str_from_bool(bool x, const char*) { return x ? "true" : "false"; }
RT_PART rt_int rt_str_to_int(const rt_str& s, const char* bid) {
  long long v = 0;
  const auto [ptr, ec] = std::from_chars(s.data(), s.data() + s.size(), v);
  if (ec != std::errc{} || ptr != s.data() + s.size()) rt_fail(("「" + s + "」は整数として読めません").c_str(), bid);
  return static_cast<rt_int>(v);
}
RT_PART double rt_str_to_double(const rt_str& s, const char* bid) {
  try {
    std::size_t idx = 0;
    double v = std::stod(s, &idx);
    if (idx != s.size() || !std::isfinite(v)) rt_fail(("「" + s + "」は数として読めません").c_str(), bid);
    return v;
  } catch (...) {
    rt_fail(("「" + s + "」は数として読めません").c_str(), bid);
  }
}
RT_PART rt_int rt_char_code(const rt_str& s, rt_int i, const char* bid) {
  if (i < 0 || static_cast<std::size_t>(i) >= s.size()) rt_fail_index(i, s.size(), bid);
  return static_cast<rt_int>(static_cast<unsigned char>(s[static_cast<std::size_t>(i)]));
}
RT_PART rt_str rt_char_from_code(rt_int c, const char* bid) {
  if (c < 0 || c > 255) rt_fail("文字コードは 0〜255 にしてください", bid);
  return rt_str(1, static_cast<char>(c));
}
RT_PART rt_list<rt_str> rt_str_split(const rt_str& s, const rt_str& sep, const char* bid) {
  if (sep.empty()) rt_fail("区切りの文字列が空です", bid);
  rt_list<rt_str> out;
  std::size_t pos = 0;
  while (true) {
    const std::size_t next = s.find(sep, pos);
    if (next == rt_str::npos) {
      out.push_back(s.substr(pos));
      break;
    }
    out.push_back(s.substr(pos, next - pos));
    pos = next + sep.size();
  }
  return out;
}
RT_PART rt_str rt_str_join(const rt_list<rt_str>& xs, const rt_str& sep, const char*) {
  rt_str out;
  for (std::size_t i = 0; i < xs.size(); ++i) {
    if (i > 0) out += sep;
    out += xs[i];
  }
  return out;
}

// ---- 3. コレクション・アルゴリズム (<algorithm>, <numeric>) ----
RT_PART rt_list<int> rt_sorted_int(rt_list<int> xs, const char*) {
  std::sort(xs.begin(), xs.end());
  return xs;
}
RT_PART rt_list<int> rt_reversed_int(rt_list<int> xs, const char*) {
  std::reverse(xs.begin(), xs.end());
  return xs;
}
RT_PART rt_list<int> rt_unique_int(rt_list<int> xs, const char*) {
  std::sort(xs.begin(), xs.end());
  xs.erase(std::unique(xs.begin(), xs.end()), xs.end());
  return xs;
}
RT_PART rt_list<int> rt_range_int(rt_int start, rt_int end, const char*) {
  rt_list<int> out;
  if (end > start) {
    out.reserve(static_cast<std::size_t>(end - start));
    for (rt_int i = start; i < end; ++i) out.push_back(static_cast<int>(i));
  }
  return out;
}
RT_PART rt_int rt_sum_int(const rt_list<int>& xs, const char*) {
  return std::accumulate(xs.begin(), xs.end(), rt_int{0});
}
RT_PART rt_int rt_min_list_i(const rt_list<int>& xs, const char* bid) {
  if (xs.empty()) rt_fail("min_list_i: 空のリストです", bid);
  return *std::min_element(xs.begin(), xs.end());
}
RT_PART rt_int rt_max_list_i(const rt_list<int>& xs, const char* bid) {
  if (xs.empty()) rt_fail("max_list_i: 空のリストです", bid);
  return *std::max_element(xs.begin(), xs.end());
}
RT_PART rt_int rt_find_int(const rt_list<int>& xs, rt_int val, const char*) {
  auto it = std::find(xs.begin(), xs.end(), static_cast<int>(val));
  return it == xs.end() ? -1 : static_cast<rt_int>(it - xs.begin());
}
RT_PART bool rt_contains_int(const rt_list<int>& xs, rt_int val, const char*) {
  return std::find(xs.begin(), xs.end(), static_cast<int>(val)) != xs.end();
}
RT_PART rt_int rt_count_int(const rt_list<int>& xs, rt_int val, const char*) {
  return static_cast<rt_int>(std::count(xs.begin(), xs.end(), static_cast<int>(val)));
}
RT_PART rt_list<double> rt_sorted_double(rt_list<double> xs, const char*) {
  std::sort(xs.begin(), xs.end());
  return xs;
}
RT_PART rt_list<double> rt_reversed_double(rt_list<double> xs, const char*) {
  std::reverse(xs.begin(), xs.end());
  return xs;
}
RT_PART double rt_sum_double(const rt_list<double>& xs, const char* bid) {
  return rt_fin(std::accumulate(xs.begin(), xs.end(), 0.0), bid);
}
RT_PART double rt_min_list_d(const rt_list<double>& xs, const char* bid) {
  if (xs.empty()) rt_fail("min_list_d: 空のリストです", bid);
  return *std::min_element(xs.begin(), xs.end());
}
RT_PART double rt_max_list_d(const rt_list<double>& xs, const char* bid) {
  if (xs.empty()) rt_fail("max_list_d: 空のリストです", bid);
  return *std::max_element(xs.begin(), xs.end());
}
RT_PART rt_list<rt_str> rt_sorted_str(rt_list<rt_str> xs, const char*) {
  std::sort(xs.begin(), xs.end());
  return xs;
}
RT_PART rt_list<rt_str> rt_reversed_str(rt_list<rt_str> xs, const char*) {
  std::reverse(xs.begin(), xs.end());
  return xs;
}
RT_PART rt_int rt_find_str(const rt_list<rt_str>& xs, const rt_str& val, const char*) {
  auto it = std::find(xs.begin(), xs.end(), val);
  return it == xs.end() ? -1 : static_cast<rt_int>(it - xs.begin());
}
RT_PART bool rt_contains_str(const rt_list<rt_str>& xs, const rt_str& val, const char*) {
  return std::find(xs.begin(), xs.end(), val) != xs.end();
}

// ---- 4. ビット演算ユーティリティ (C++20 <bit>) ----
RT_PART rt_int rt_bit_popcount(std::uint32_t x, const char*) { return std::popcount(x); }
RT_PART rt_int rt_bit_clz(std::uint32_t x, const char*) { return std::countl_zero(x); }
RT_PART rt_int rt_bit_ctz(std::uint32_t x, const char*) { return std::countr_zero(x); }
RT_PART rt_int rt_bit_width(std::uint32_t x, const char*) { return std::bit_width(x); }
RT_PART std::uint32_t rt_bit_rotl(std::uint32_t x, rt_int k, const char*) { return std::rotl(x, static_cast<int>(k)); }
RT_PART std::uint32_t rt_bit_rotr(std::uint32_t x, rt_int k, const char*) { return std::rotr(x, static_cast<int>(k)); }

// ---- 5. 時間・デバッグ・I/O・ファイル・環境変数 ----
RT_PART std::chrono::steady_clock::time_point rt_boot_time() {
  static const auto t0 = std::chrono::steady_clock::now();
  return t0;
}
inline const auto rt_boot_init = rt_boot_time(); // プログラムの始まりを 0 にする
RT_PART rt_int rt_time_ms(const char*) {
  return std::chrono::duration_cast<std::chrono::milliseconds>(std::chrono::steady_clock::now() - rt_boot_time()).count();
}
RT_PART double rt_time_sec(const char*) {
  return std::chrono::duration<double>(std::chrono::steady_clock::now() - rt_boot_time()).count();
}
RT_PART rt_int rt_unix_time(const char*) {
  return std::chrono::duration_cast<std::chrono::seconds>(std::chrono::system_clock::now().time_since_epoch()).count();
}
RT_PART void rt_assert_true(bool cond, const rt_str& msg, const char* bid) {
  if (!cond) rt_fail(msg.empty() ? "アサーションに失敗しました" : msg.c_str(), bid);
}
[[noreturn]] RT_PART void rt_panic(const rt_str& msg, const char* bid) {
  rt_fail(msg.empty() ? "panic が呼ばれました" : msg.c_str(), bid);
}
RT_PART void rt_print_inline(const rt_str& s, const char*) {
  std::fwrite(s.data(), 1, s.size(), stdout);
  std::fflush(stdout);
}
RT_PART rt_str rt_read_line(const char*) {
  rt_str line;
  std::getline(std::cin, line);
  return line;
}
RT_PART rt_int rt_input_int(const char* bid) {
  rt_str line;
  if (!std::getline(std::cin, line)) rt_fail("入力が終わっているので読めません", bid);
  return rt_str_to_int(rt_str_trim(line, bid), bid);
}
RT_PART double rt_input_double(const char* bid) {
  rt_str line;
  if (!std::getline(std::cin, line)) rt_fail("入力が終わっているので読めません", bid);
  return rt_str_to_double(rt_str_trim(line, bid), bid);
}
// ファイルの場所と環境変数。文字列はどこでも UTF-8 だが、Windows の ifstream や getenv は PC の文字コード (日本語なら Shift_JIS) で
// やりとりするので、そのまま渡すと日本語の名前を扱えない。ここで直してから使う
RT_PART std::filesystem::path rt_path(const rt_str& s) {
  try { return std::filesystem::path(std::u8string(reinterpret_cast<const char8_t*>(s.data()), s.size())); }
  catch (const std::exception&) { return std::filesystem::path(s); } // UTF-8 になっていない文字列
}
template <class P> requires std::same_as<P, std::filesystem::path> inline const P& rt_path(const P& p) { return p; }
RT_PART bool rt_env(const rt_str& name, rt_str& out) {
#ifdef _WIN32
  try {
    const wchar_t* w = _wgetenv(rt_path(name).wstring().c_str());
    if (!w) return false;
    const std::u8string u = std::filesystem::path(w).u8string();
    out.assign(reinterpret_cast<const char*>(u.data()), u.size());
    return true;
  } catch (const std::exception&) { /* 下のふつうの方法で読む */ }
#endif
  const char* v = std::getenv(name.c_str());
  if (v) out = v;
  return v != nullptr;
}
RT_PART bool rt_file_exists(const rt_str& path, const char*) {
  std::error_code ec;
  return std::filesystem::exists(rt_path(path), ec);
}
RT_PART rt_str rt_read_text_file(const rt_str& path, const char* bid) {
  std::ifstream ifs(rt_path(path), std::ios::binary);
  if (!ifs) rt_fail(("ファイル「" + path + "」を開けません").c_str(), bid);
  std::ostringstream ss;
  ss << ifs.rdbuf();
  return ss.str();
}
RT_PART void rt_write_text_file(const rt_str& path, const rt_str& text, const char* bid) {
  std::ofstream ofs(rt_path(path), std::ios::binary | std::ios::trunc);
  if (!ofs) rt_fail(("ファイル「" + path + "」に書けません").c_str(), bid);
  ofs.write(text.data(), static_cast<std::streamsize>(text.size()));
}
RT_PART void rt_append_text_file(const rt_str& path, const rt_str& text, const char* bid) {
  std::ofstream ofs(rt_path(path), std::ios::binary | std::ios::app);
  if (!ofs) rt_fail(("ファイル「" + path + "」に書けません").c_str(), bid);
  ofs.write(text.data(), static_cast<std::streamsize>(text.size()));
}
RT_PART rt_str rt_env_get(const rt_str& name, const char*) {
  rt_str v;
  rt_env(name, v);
  return v;
}

// ---- 標準の変換を速くする ----
// codes には std::stoi のまま出し、rt_debug.hpp がこの名前に読みかえる。よくある形だけ自分で読み、ほかは本物に任せる (答えもエラーも、本物と同じ)
namespace std {
inline int rt_quick_stoi(const string& s) {
  const char* p = s.data();
  const size_t n = s.size(), i = n && *p == '-';
  if (n - i - 1 >= 9) return stoi(s); // 空か、10 けた以上
  unsigned v = 0;
  for (size_t k = i; k < n; k++) {
    const unsigned d = static_cast<unsigned char>(p[k]) - unsigned{'0'};
    if (d > 9) return stoi(s);
    v = v * 10 + d;
  }
  return i ? -static_cast<int>(v) : static_cast<int>(v);
}
RT_PART double rt_quick_stod(const string& s) {
  const char *p = s.data(), *e = p + s.size(), *q = p + (p != e && *p == '-');
  double v;
  if (q != e && static_cast<unsigned char>(*q - '0') < 10) {
    const auto [r, ec] = from_chars(p, e, v);
    if (ec == errc() && r == e && (v > 1e-300 || v < -1e-300)) return v; // とても小さい数は、本物の stod だとエラーになることがある
  }
  return stod(s);
}
inline int rt_quick_stoi(const wstring& s) { return stoi(s); }
inline double rt_quick_stod(const wstring& s) { return stod(s); }
template <class... A> requires(sizeof...(A) > 1) auto rt_quick_stoi(A&&... a) { return stoi(static_cast<A&&>(a)...); } // stoi(s, &pos) など。1 つだけのときも受けると、const でない string がこちらに来てしまう
template <class... A> requires(sizeof...(A) > 1) auto rt_quick_stod(A&&... a) { return stod(static_cast<A&&>(a)...); }
}

// cout などに小数を出す所。元は printf を通るので遅い。to_chars の「けた数を決めた形」は、printf と同じ文字になると決まっている
struct rt_num_put : std::num_put<char> {
  using std::num_put<char>::do_put;
  iter_type do_put(iter_type out, std::ios_base& io, char fill, double v) const override {
    const auto f = io.flags();
    const auto shape = f & std::ios_base::floatfield;
    const std::streamsize n = io.precision();
    if ((f & (std::ios_base::showpos | std::ios_base::showpoint | std::ios_base::uppercase)) || (shape != std::ios_base::fmtflags{} && shape != std::ios_base::fixed) || io.width() > 0 || n < 0 || n > 17 || !(v < 1e15 && v > -1e15)) return std::num_put<char>::do_put(out, io, fill, v);
    const auto& mark = std::use_facet<std::numpunct<char>>(io.getloc()); // 「1,234.5」のように区切る設定のときは、本物に任せる
    if (mark.decimal_point() != '.' || !mark.grouping().empty()) return std::num_put<char>::do_put(out, io, fill, v);
    char b[64];
    const auto r = std::to_chars(b, b + sizeof b, v, shape == std::ios_base::fixed ? std::chars_format::fixed : std::chars_format::general, n ? static_cast<int>(n) : shape == std::ios_base::fixed ? 0 : 1);
    io.width(0);
    return std::copy(b, r.ptr, out);
  }
};
RT_PART void rt_fast_streams() { // main の始めに呼ぶ。このあとに作る stringstream などにも効く
  std::locale::global(std::locale(std::locale(), new rt_num_put));
  for (std::ios* s : {static_cast<std::ios*>(&std::cout), static_cast<std::ios*>(&std::cerr), static_cast<std::ios*>(&std::clog)}) s->imbue(std::locale());
}

// ---- 6. 型に合わせて働く関数 (generics.ts / methods.ts から使う) ----
template <class T> inline rt_str rt_to_string(const T& x) {
  if constexpr (std::is_same_v<T, bool>) return x ? "true" : "false";
  else if constexpr (std::is_same_v<T, char>) return rt_str(1, x);
  else if constexpr (std::is_floating_point_v<T>) { // 0.1 は "0.1" (std::to_string だと "0.100000")
    char buf[64];
    auto r = std::to_chars(buf, buf + sizeof buf, x);
    return rt_str(buf, r.ptr);
  } else if constexpr (std::is_integral_v<T>) return std::to_string(x);
  else return rt_str(x);
}
template <class S> auto rt_copy_list(const S& xs) { return std::vector<typename S::value_type>(xs.begin(), xs.end()); }
template <class S> auto rt_sorted(const S& xs) { auto v = rt_copy_list(xs); std::sort(v.begin(), v.end()); return v; }
template <class S> auto rt_reversed(const S& xs) { auto v = rt_copy_list(xs); std::reverse(v.begin(), v.end()); return v; }
template <class S> auto rt_unique(const S& xs) { auto v = rt_sorted(xs); v.erase(std::unique(v.begin(), v.end()), v.end()); return v; }
template <class R, class S> R rt_sum(const S& xs) { return std::accumulate(xs.begin(), xs.end(), R{}); }
template <class S> typename S::value_type rt_min_of(const S& xs, const char* bid) {
  if (xs.empty()) rt_fail("空のリストには最小の値がありません", bid);
  return *std::min_element(xs.begin(), xs.end());
}
template <class S> typename S::value_type rt_max_of(const S& xs, const char* bid) {
  if (xs.empty()) rt_fail("空のリストには最大の値がありません", bid);
  return *std::max_element(xs.begin(), xs.end());
}
// 数の並びからさがす。CPU の、16 バイトか 32 バイトをまとめて比べる命令を使うので、1 つずつ比べる std::find の 3〜7 倍速い。見つからないと n
#if defined(__AVX2__) && defined(__OPTIMIZE__) // 最適化なし (-O0) で 32 バイトの変数を使うと、Windows の g++ 16 が落ちる (internal compiler error)
#define RT_WIDE 32
#else
#define RT_WIDE 16
#endif
template <class T, bool ZERO = false> std::size_t rt_seek(const T* p, std::size_t n, T v) {
  // 中のビットが同じかどうかを、整数の命令で比べる (小数の命令より速い)
  if constexpr (std::is_floating_point_v<T> && !ZERO) {
    if (v != v) return n; // NaN は、何とも等しくない
    if (v == 0) return rt_seek<T, true>(p, n, v); // 0 と -0 は、ビットがちがっても等しい。いちばん上の、符号のビットを落として比べる
  }
  using U = std::conditional_t<sizeof(T) == 8, std::uint64_t, std::conditional_t<sizeof(T) == 4, std::uint32_t, std::conditional_t<sizeof(T) == 2, std::uint16_t, std::uint8_t>>>;
  typedef U pack __attribute__((vector_size(RT_WIDE), aligned(alignof(T)), may_alias));
  typedef long long half __attribute__((vector_size(RT_WIDE)));
  constexpr std::size_t K = RT_WIDE / sizeof(T);
  const pack w = std::bit_cast<U>(v) - pack{};
  std::size_t i = 0;
  const auto same = [&](std::size_t k) __attribute__((always_inline)) {
    const pack x = *reinterpret_cast<const pack*>(p + i + k * K);
    if constexpr (ZERO) return reinterpret_cast<half>(x + x == pack{}); else return reinterpret_cast<half>(x == w);
  };
  const auto hit = [](half h) __attribute__((always_inline)) {
#if RT_WIDE == 32
    return !__builtin_ia32_ptestz256(h, h);
#else
    return (h[0] | h[1]) != 0;
#endif
  };
  for (; i + 8 * K <= n; i += 8 * K) if (hit(same(0) | same(1) | same(2) | same(3) | same(4) | same(5) | same(6) | same(7))) break;
  for (; i + K <= n; i += K) if (hit(same(0))) break; // この中のどれか。下で 1 つずつ見る
  while (i < n && !(p[i] == v)) i++;
  return i;
}
template <class S> auto rt_find(const S& xs, const typename S::value_type& v) {
  using T = typename S::value_type;
  if constexpr (std::is_arithmetic_v<T> && !std::is_same_v<T, bool> && sizeof(T) <= 8 && requires { xs.data(); }) return xs.begin() + static_cast<std::ptrdiff_t>(rt_seek(xs.data(), xs.size(), v));
  else return std::find(xs.begin(), xs.end(), v);
}
template <class S, class V> int rt_index_of(const S& xs, const V& v) { // 見つからないと -1
  auto it = rt_find(xs, static_cast<typename S::value_type>(v));
  return it == xs.end() ? -1 : static_cast<int>(it - xs.begin());
}
template <class S, class V> int rt_count_of(const S& xs, const V& v) {
  return static_cast<int>(std::count(xs.begin(), xs.end(), static_cast<typename S::value_type>(v)));
}
template <class S> void rt_shuffle(S& xs) { // ブロックの乱数と同じ数列を使う (乱数の種を決めれば毎回同じ)
  for (std::size_t i = xs.size(); i > 1; --i) std::swap(xs[i - 1], xs[static_cast<std::size_t>(rt_random_int(0, static_cast<rt_int>(i) - 1, ""))]);
}
template <class M> auto rt_keys(const M& m) { std::vector<typename M::key_type> v; for (const auto& e : m) v.push_back(e.first); return v; }
template <class M> auto rt_values(const M& m) { std::vector<typename M::mapped_type> v; for (const auto& e : m) v.push_back(e.second); return v; }
// 空のリストでは C++ の front() などは壊れるので、先に確かめる
template <class S> decltype(auto) rt_front(S&& xs, const char* bid) { if (xs.empty()) rt_fail("空なので front() できません", bid); return xs.front(); }
template <class S> decltype(auto) rt_back(S&& xs, const char* bid) { if (xs.empty()) rt_fail("空なので back() できません", bid); return xs.back(); }
template <class S> void rt_pop_back(S& xs, const char* bid) { if (xs.empty()) rt_fail("空なので pop_back() できません", bid); xs.pop_back(); }
template <class S> void rt_pop_front(S& xs, const char* bid) { if (xs.empty()) rt_fail("空なので pop_front() できません", bid); xs.pop_front(); }
template <class S> void rt_pop(S& xs, const char* bid) { if (xs.empty()) rt_fail("空なので pop() できません", bid); xs.pop(); }
template <class S> decltype(auto) rt_top(S&& xs, const char* bid) { if (xs.empty()) rt_fail("空なので top() できません", bid); return xs.top(); }
// C の配列 a[i] の番号を確かめる。範囲外なら vector の at() と同じ例外を投げる
// 負の番号は、符号なしにすると必ず n より大きくなるので、1 回比べるだけでよい
[[noreturn]] RT_PART void rt_index_bad(rt_int i, std::size_t n) {
  throw std::out_of_range("array (which is " + std::to_string(i) + ") (which is " + std::to_string(n) + ")");
}
__attribute__((always_inline)) inline std::size_t rt_index(rt_int i, std::size_t n) {
  if (static_cast<std::size_t>(i) >= n) [[unlikely]] rt_index_bad(i, n);
  return static_cast<std::size_t>(i);
}
// 文字列 s[i] の番号。C++ の決まりで、s[s.size()] は終わりの '\0' になる
__attribute__((always_inline)) inline std::size_t rt_upto(rt_int i, std::size_t n) {
  if (static_cast<std::size_t>(i) > n) [[unlikely]] rt_index_bad(i, n);
  return static_cast<std::size_t>(i);
}
// p から n バイトを、後ろへ by バイトずらす。Windows の std::memmove は、後ろの端から写すのが遅い (32 バイトずつ写す形の半分くらいの速さ) ので、自分で写す
RT_PART void rt_shift(char* p, std::size_t n, std::size_t by) {
#if defined(_WIN32) && defined(__x86_64__)
  if (n >= RT_WIDE) {
    typedef unsigned char pack __attribute__((vector_size(RT_WIDE), aligned(1), may_alias));
    constexpr std::size_t W = RT_WIDE;
    const auto get = [](const char* a) __attribute__((always_inline)) { return *reinterpret_cast<const pack*>(a); };
    const auto put = [](char* a, pack x) __attribute__((always_inline)) { *reinterpret_cast<pack*>(a) = x; };
    const pack head = get(p), last = get(p + n - W); // はしは、先に読んでおいて、最後に書く
    const char* s = p + n;
    char* d = p + n + by;
    char* const end = d;
    const std::size_t odd = reinterpret_cast<std::uintptr_t>(d) % W; // 書くほうの番地をそろえる
    s -= odd;
    d -= odd;
    for (; s - p >= static_cast<std::ptrdiff_t>(4 * W); s -= 4 * W, d -= 4 * W) {
      const pack a = get(s - W), b = get(s - 2 * W), c = get(s - 3 * W), e = get(s - 4 * W);
      put(d - W, a);
      put(d - 2 * W, b);
      put(d - 3 * W, c);
      put(d - 4 * W, e);
    }
    for (; s - p >= static_cast<std::ptrdiff_t>(W); s -= W, d -= W) put(d - W, get(s - W));
    put(end - W, last);
    put(p + by, head);
    return;
  }
#endif
  std::memmove(p + by, p, n);
}
// v.insert(at, x) と同じ
template <class T> typename std::vector<T>::iterator rt_put(std::vector<T>& v, typename std::vector<T>::const_iterator at, std::type_identity_t<T> x) {
  if constexpr (std::is_trivially_copyable_v<T> && !std::is_same_v<T, bool>) {
    const std::size_t i = static_cast<std::size_t>(at - v.cbegin()), n = v.size();
    if (i < n && n < v.capacity()) {
      v.push_back(v.back());
      rt_shift(reinterpret_cast<char*>(v.data() + i), (n - 1 - i) * sizeof(T), sizeof(T));
      v[i] = x;
      return v.begin() + static_cast<std::ptrdiff_t>(i);
    }
  }
  return v.insert(at, std::move(x));
}
template <class S> void rt_insert(S& xs, rt_int i, typename S::value_type v, const char* bid) {
  if (i < 0 || static_cast<std::size_t>(i) > xs.size()) rt_fail_index(i, xs.size(), bid);
  if constexpr (std::is_same_v<S, std::vector<typename S::value_type>>) rt_put(xs, xs.begin() + i, std::move(v));
  else xs.insert(xs.begin() + i, std::move(v));
}
template <class S> void rt_erase(S& xs, rt_int i, const char* bid) {
  if (i < 0 || static_cast<std::size_t>(i) >= xs.size()) rt_fail_index(i, xs.size(), bid);
  xs.erase(xs.begin() + i);
}
template <class S> void rt_resize(S& xs, rt_int n, const char* bid) {
  if (n < 0) rt_fail("resize の大きさが負です", bid);
  xs.resize(static_cast<std::size_t>(n));
}
template <class T> void rt_cin(T& x, const char* bid) {
  if constexpr (std::is_same_v<T, bool> || std::is_same_v<T, char> || std::is_arithmetic_v<T>) {
    if (!(std::cin >> x)) rt_fail(std::cin.eof() ? "入力が終わっているので読めません" : "入力された文字を、数として読めません", bid);
  } else if (!(std::cin >> x)) rt_fail("入力が終わっているので読めません", bid);
  if (std::cin.peek() == '\n') std::cin.get(); // 続けて1行入力を使えるように、改行を読み飛ばす
}
[[noreturn]] RT_PART void rt_exit(int code) { std::cout.flush(); std::fflush(stdout); std::exit(code); }

// ---- 表示: リスト・配列・辞書は [1, 2, 3] / {a: 1} の形で出す ----
template <class T> struct rt_shown { const T& v; };
template <class T> rt_shown<T> rt_show(const T& v) { return {v}; }
// 入れ物の表示: [1, 2] / {キー: 値} / (1, 2)。中身の入れ物も同じように出す
template <class T> concept rt_is_map = requires { typename T::mapped_type; };
template <class T> concept rt_is_seq = requires(const T& v) { typename T::value_type; v.begin(); v.end(); } && !std::is_convertible_v<const T&, std::string>;
template <class T> concept rt_is_tuple = requires { std::tuple_size<T>::value; } && !rt_is_seq<T>;
template <class T> concept rt_is_opt = requires(const T& v) { v.has_value(); v.value_or(v.value()); };
template <class T> concept rt_is_adapter = requires(T v) { v.pop(); typename T::container_type; };
template <class T> void rt_show_to(std::ostream& o, const T& v) {
  if constexpr (std::is_enum_v<T>) o << static_cast<int>(v);
  else if constexpr (std::is_array_v<T> && !std::is_same_v<std::remove_cv_t<std::remove_extent_t<T>>, char>) {
    o << "[";
    for (std::size_t i = 0; i < std::size(v); i++) { if (i) o << ", "; rt_show_to(o, v[i]); }
    o << "]";
  } else if constexpr (rt_is_adapter<T>) {
    T c = v; // 中身を順に取り出すので、写しを使う
    o << "[";
    for (bool f = true; !c.empty(); c.pop()) { if (!f) o << ", "; f = false; if constexpr (requires { c.top(); }) rt_show_to(o, c.top()); else rt_show_to(o, c.front()); }
    o << "]";
  } else if constexpr (rt_is_map<T>) {
    o << "{";
    bool f = true;
    for (const auto& e : v) { if (!f) o << ", "; f = false; rt_show_to(o, e.first); o << ": "; rt_show_to(o, e.second); }
    o << "}";
  } else if constexpr (rt_is_seq<T>) {
    constexpr bool set = requires { typename T::key_type; };
    o << (set ? "{" : "[");
    bool f = true;
    for (const auto& x : v) { if (!f) o << ", "; f = false; rt_show_to(o, static_cast<const typename T::value_type&>(x)); }
    o << (set ? "}" : "]");
  } else if constexpr (rt_is_tuple<T>) {
    o << "(";
    std::apply([&](const auto&... x) { bool f = true; ((o << (f ? "" : ", "), f = false, rt_show_to(o, x)), ...); }, v);
    o << ")";
  } else if constexpr (rt_is_opt<T>) { if (v) rt_show_to(o, *v); else o << "nullopt"; }
  else o << v;
}
template <class T> std::ostream& operator<<(std::ostream& o, const rt_shown<T>& s) { rt_show_to(o, s.v); return o; }

// ---- 当たり判定。端がちょうど触れただけのときは、当たりにしない ----
RT_PART void rt_hit_size(double v, const char* bid) { if (v < 0) rt_fail("当たり判定の半径・幅・高さは 0 以上にしてください", bid); }
inline bool rt_hit_circle(double x1, double y1, double r1, double x2, double y2, double r2, const char* bid) {
  rt_hit_size(r1, bid); rt_hit_size(r2, bid);
  const double dx = x2 - x1, dy = y2 - y1, r = r1 + r2;
  return dx * dx + dy * dy < r * r;
}
inline bool rt_hit_rect(double x1, double y1, double w1, double h1, double x2, double y2, double w2, double h2, const char* bid) {
  rt_hit_size(w1, bid); rt_hit_size(h1, bid); rt_hit_size(w2, bid); rt_hit_size(h2, bid);
  return x1 < x2 + w2 && x2 < x1 + w1 && y1 < y2 + h2 && y2 < y1 + h1;
}
inline bool rt_hit_circle_rect(double cx, double cy, double r, double x, double y, double w, double h, const char* bid) {
  rt_hit_size(r, bid); rt_hit_size(w, bid); rt_hit_size(h, bid);
  const double dx = cx - std::clamp(cx, x, x + w), dy = cy - std::clamp(cy, y, y + h); // 四角の中で、円の中心にいちばん近い点まで
  return dx * dx + dy * dy < r * r;
}
inline bool rt_point_in_rect(double px, double py, double x, double y, double w, double h, const char* bid) {
  rt_hit_size(w, bid); rt_hit_size(h, bid);
  return px >= x && px < x + w && py >= y && py < y + h; // 左と上の端は中、右と下の端は外 (画素と同じ数え方)
}
inline bool rt_point_in_circle(double px, double py, double x, double y, double r, const char* bid) {
  rt_hit_size(r, bid);
  return (px - x) * (px - x) + (py - y) * (py - y) < r * r;
}
