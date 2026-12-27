// src/gen.ts が裏で使うもの (rapid)。codes の C++ には出ない。答えは変わらない。
#pragma once
#include <algorithm>
#include <bit>
#include <cmath>
#include <cstddef>
#include <cstdint>
#include <functional>
#include <iterator>
#include <limits>
#include <memory>
#include <string>
#include <string_view>
#include <type_traits>
#include <utility>
#include <vector>

// くり返しの間だけ、リストや文字列の「終わりの場所」を手元に持っておく。1 つ足すたびにメモリへ書き戻さないので、後ろに足すのが速い。
// くり返しが終わるとき (break や例外でも)、本物に書き戻す。だから、くり返しの中で、ほかの使い方をしていないものにだけ使う
template <class S> struct rt_tail;
template <class T> struct rt_tail<std::vector<T>> { // T は数だけ
  struct __attribute__((may_alias)) in { T* b; T* e; T* c; }; // libstdc++ の決まった並び方
  std::vector<T>& v;
  T* e;
  T* c;
  // 値を見る C++ のくり返しで使う形 (RT_ROOM): 入りきるかを先に見て、足すほう (fit) では見ない
  [[gnu::always_inline]] bool tight(std::size_t) const { return e == c; }
  void room(std::size_t) { e = more(v, e); c = reinterpret_cast<in&>(v).c; }
  template <class X> [[gnu::always_inline]] void fit(X x) { *e = static_cast<T>(x); ++e; }
  explicit rt_tail(std::vector<T>& x) : v(x), e(reinterpret_cast<in&>(x).e), c(reinterpret_cast<in&>(x).c) {}
  rt_tail(const rt_tail&) = delete;
  ~rt_tail() { show(); }
  [[gnu::always_inline]] void show() const { reinterpret_cast<in&>(v).e = e; } // 値を見る C++ で、今の中身を見せる前に呼ぶ
  [[gnu::cold, gnu::noinline]] static T* more(std::vector<T>& v, T* e) { // 入りきらないので、2 倍の場所に引っこす
    in& s = reinterpret_cast<in&>(v);
    s.e = e;
    v.reserve(std::max<std::size_t>(1, v.size() * 2));
    return s.e;
  }
  [[gnu::always_inline]] void push_back(T x) {
    if (e == c) [[unlikely]] { e = more(v, e); c = reinterpret_cast<in&>(v).c; }
    *e = x;
    ++e;
  }
};
template <> struct rt_tail<std::string> {
  struct __attribute__((may_alias)) in { char* p; std::size_t n; };
  std::string& s;
  char* p;
  std::size_t n, c;
  [[gnu::always_inline]] bool tight(std::size_t k) const { return c - n < k; }
  void room(std::size_t k) { p = more(s, n, k); c = s.capacity(); }
  template <std::size_t N> [[gnu::always_inline]] void fit(const char (&x)[N]) { __builtin_memcpy(p + n, x, N - 1); n += N - 1; }
  [[gnu::always_inline]] void fit(char x) { p[n++] = x; }
  explicit rt_tail(std::string& x) : s(x), p(x.data()), n(x.size()), c(x.capacity()) {}
  rt_tail(const rt_tail&) = delete;
  ~rt_tail() { show(); }
  [[gnu::always_inline]] void show() const { close(s, n); }
  [[gnu::always_inline]] static void close(std::string& s, std::size_t n) { in& i = reinterpret_cast<in&>(s); i.p[n] = '\0'; i.n = n; }
  [[gnu::cold, gnu::noinline]] static char* more(std::string& s, std::size_t n, std::size_t k) {
    close(s, n);
    s.reserve(std::max(n + k, n * 2));
    return s.data();
  }
  [[gnu::always_inline]] void put(const char* x, std::size_t k) {
    if (c - n < k) [[unlikely]] { p = more(s, n, k); c = s.capacity(); }
    __builtin_memcpy(p + n, x, k);
    n += k;
  }
  template <std::size_t N> [[gnu::always_inline]] rt_tail& operator+=(const char (&x)[N]) { put(x, N - 1); return *this; }
  [[gnu::always_inline]] rt_tail& operator+=(const std::string& x) { put(x.data(), x.size()); return *this; }
  [[gnu::always_inline]] rt_tail& operator+=(char x) { put(&x, 1); return *this; }
};
#define RT_TAIL(n, S, v) if (auto& rt_o##n = v; true) if (rt_tail<S> v(rt_o##n); true)

// 同じリストから何度もさがすくり返しで使う。はじめは 1 つずつ見て、たくさん見たら「値 → 番号」の索引を作り、あとはすぐに見つける。
// くり返しの間、中身が変わらないリストにだけ使う
template <class T> struct rt_finder { // T は数か文字列
  static constexpr bool NUM = std::is_arithmetic_v<T>;
  const std::vector<T>& v;
  std::size_t seen = 0; // 今までに見た個数
  int shift = 0;
  std::vector<int> t; // 索引。空いている所は -1
  int soon; // 0 でなければ、何回分さがしたら索引を作るか
  explicit rt_finder(const std::vector<T>& x, int k) : v(x), soon(k) {}
  rt_finder(const rt_finder&) = delete;
  [[gnu::always_inline]] std::size_t home(const T& x) const {
    std::uint64_t k;
    if constexpr (!NUM) k = std::hash<std::string_view>{}(x);
    else if constexpr (std::is_floating_point_v<T>) k = std::bit_cast<std::uint64_t>(static_cast<double>(x) + 0.0); // -0 は 0 にそろえる
    else k = static_cast<std::uint64_t>(x);
    return static_cast<std::size_t>((k * 0x9E3779B97F4A7C15ull) >> shift);
  }
  [[gnu::noinline]] int scan(const T& x) {
    const int r = rt_index_of(v, x);
    const std::size_t n = v.size();
    seen += r < 0 ? n : static_cast<std::size_t>(r) + 1;
    if (n >= 32 && n < (1u << 28) && seen > n * static_cast<std::size_t>(soon ? soon : NUM ? 24 : 6)) build();
    return r;
  }
  void build() {
    const std::size_t size = std::bit_ceil(v.size() * 2), mask = size - 1;
    shift = 64 - std::countr_zero(size);
    t.assign(size, -1);
    for (int i = 0; i < static_cast<int>(v.size()); i++) {
      const T& x = v[static_cast<std::size_t>(i)];
      if (x != x) continue; // NaN は、何とも等しくない
      std::size_t h = home(x);
      while (t[h] >= 0 && !(v[static_cast<std::size_t>(t[h])] == x)) h = (h + 1) & mask;
      if (t[h] < 0) t[h] = i; // 同じ値が 2 つあれば、前のほう
    }
  }
  [[gnu::always_inline]] int look(const T& x) const {
    if (x != x) return -1;
    const std::size_t mask = t.size() - 1;
    for (std::size_t h = home(x);; h = (h + 1) & mask) if (t[h] < 0 || v[static_cast<std::size_t>(t[h])] == x) return t[h];
  }
  [[gnu::always_inline]] int at(const T& x) { return t.empty() ? scan(x) : look(x); }
};
#define RT_FIND(n, S, v, soon) if (rt_finder<S::value_type> rt_f##n(v, soon); true) // soon: 何度も回ると分かっているくり返しでは、何回分さがしたら索引を作るか

// (a * K + C) % M。答えは int で計算したものと同じ。a * K + C を待たずに、a から直接「M で割った端数」(2 の 64 乗倍) を出すので、くり返し使う乱数の式などで待ちが減る
template <int K, int C, int M> [[gnu::cold, gnu::noinline]] int rt_lcg_far(int a) { return static_cast<int>(static_cast<unsigned>(a) * static_cast<unsigned>(K) + static_cast<unsigned>(C)) % M; }
template <int K, int C, int M> [[gnu::always_inline]] inline int rt_lcg(int a) { // K は 2 から、M は 3 から
  constexpr std::uint64_t R = ~std::uint64_t{0} / static_cast<unsigned>(M) + 1; // 1 / M を 2 の 64 乗倍したもの (切り上げ)
  constexpr std::uint64_t k = static_cast<std::uint64_t>(K), c = static_cast<std::uint64_t>(static_cast<std::int64_t>(C));
  const std::uint64_t x = static_cast<unsigned>(a), n = x * k + c; // a が負なら、x が 2 の 31 乗より大きくなるので、下で分かれる
  if (n >> 31) [[unlikely]] return rt_lcg_far<K, C, M>(a); // 負の数や、int に入りきらないとき
  return static_cast<int>(static_cast<std::uint64_t>((static_cast<unsigned __int128>(x * (R * k) + R * c) * static_cast<unsigned>(M)) >> 64)); // n * R の下 64 ビットが端数。それに M をかけると余りになる
}

// for (int i = A; i < n; i++) f(i) を、K 回分ずつまとめて回す。f の 1 つ目は i を K で割った余りで、ビルドのときに決まっているので、i % 3 で分かれる if が消える
template <int K, int A, class F, int... R> [[gnu::always_inline]] inline void rt_lap(const F& f, int i, std::integer_sequence<int, R...>) { (f(std::integral_constant<int, (A + R) % K>{}, i + R), ...); }
template <int K, int A, int N, class F> [[gnu::always_inline]] inline void rt_by(const F& f) { // 回数が数字で書いてあるとき
  if constexpr (N > A) {
    constexpr int last = N - (N - A) % K;
    for (int i = A; i < last; i += K) rt_lap<K, A>(f, i, std::make_integer_sequence<int, K>{});
    rt_lap<K, A>(f, last, std::make_integer_sequence<int, N - last>{});
  }
}
template <int K, int A, class F> [[gnu::always_inline]] inline void rt_by(int n, bool same, const F& f) { // same: i <= n
  if (n < A) return;
  int i = A;
  for (; n - i >= K - same; i += K) rt_lap<K, A>(f, i, std::make_integer_sequence<int, K>{});
  [&]<int... R>(std::integer_sequence<int, R...>) __attribute__((always_inline)) { (void)((n - i >= R + 1 - same && (f(std::integral_constant<int, (A + R) % K>{}, i + R), true)) && ...); }(std::make_integer_sequence<int, K - 1>{});
}

#define RT_RARE __asm__ volatile("") // めったに成り立たない if の中に置く。何もしないが、g++ が if をなくして「両方計算してから選ぶ」形にするのを止める

// a % b。答えは同じ。同じ a を、いろいろな b で割るときに使う (a を小数に直すのは 1 度ですむ)。x64 では、整数の割り算より小数の割り算のほうが、続けて何度もできる
[[gnu::always_inline]] inline int rt_imod(int a, int b) {
#ifdef __x86_64__
  if (static_cast<unsigned>(b) + 1 <= 1) [[unlikely]] return a % b; // 0 と -1
  const int q = static_cast<int>(static_cast<double>(a) / static_cast<double>(b)); // int どうしなら、小数の割り算でも、切り捨てた答えはぴったり合う
  return static_cast<int>(static_cast<unsigned>(a) - static_cast<unsigned>(q) * static_cast<unsigned>(b));
#else
  return a % b;
#endif
}

// x * c + y。c が 2・4・0.5・0.25 のような数のときは、かけ算で端数が出ないので、1 つの命令 (FMA) にまとめても答えは同じ。待ち時間が半分になる
#ifdef __FMA__
[[gnu::always_inline]] constexpr double rt_mad(double x, double c, double y) { return __builtin_fma(x, c, y); }
#else
[[gnu::always_inline]] constexpr double rt_mad(double x, double c, double y) { return x * c + y; }
#endif

// ---- std::sort(はじめ, 終わり) と同じ答えの並べかえ ----
// 「基準より小さいか」の if は、CPU が先を読みまちがえて待たされる。if をなくして、いつも写してから、小さいときだけ番号を進める。ばらばらのデータで 2 倍ほど速い
template <class T> void rt_order_few(T* a, std::size_t n) { // 少ないとき: 前から順に、入る所へ差しこむ
  for (std::size_t i = 1; i < n; i++) {
    const T x = a[i];
    std::size_t j = i;
    if (x < a[0]) { for (; j > 0; j--) a[j] = a[j - 1]; } else { for (; x < a[j - 1]; j--) a[j] = a[j - 1]; }
    a[j] = x;
  }
}
template <class T> std::size_t rt_order_split(T* a, std::size_t n, T p) { // p より小さいものを前に集めて、その数を返す
  const T hold = a[0];
  std::size_t k = 0;
  for (std::size_t r = 1; r < n; r++) {
    a[r - 1] = a[k];
    a[k] = a[r];
    k += a[k] < p;
  }
  a[n - 1] = a[k];
  a[k] = hold;
  return k + (hold < p);
}
template <class T> void rt_order_part(T* a, std::size_t n, int deep, const T* low) { // low: a のすぐ前の区切り。a の中に、これより小さいものはない
  const auto mid = [](T x, T y, T z) { return std::max(std::min(x, y), std::min(std::max(x, y), z)); };
  while (n > 24) {
    if (!deep--) { std::make_heap(a, a + n); std::sort_heap(a, a + n); return; } // うまく半分に分かれないデータでも、遅くなりすぎないように
    const std::size_t h = n / 2, q = n / 8;
    const T p = n > 128 ? mid(mid(a[0], a[q], a[2 * q]), mid(a[h - q], a[h], a[h + q]), mid(a[n - 1 - 2 * q], a[n - 1 - q], a[n - 1])) : mid(a[0], a[h], a[n - 1]);
    const std::size_t k = low && !(*low < p) ? 0 : rt_order_split(a, n, p);
    if (!k) { // p がいちばん小さい: 同じものを前に集めて、そこは終わりにする
      std::size_t same = 0;
      for (std::size_t i = 0; i < n; i++) if (!(p < a[i])) std::swap(a[same++], a[i]);
      a += same;
      n -= same;
      continue;
    }
    rt_order_part(a, k, deep, low);
    a += k;
    n -= k;
    const T next = p;
    rt_order_part(a, n, deep, &next);
    return;
  }
  if (n) rt_order_few(a, n);
}
template <class T> void rt_order_all(T* a, std::size_t n) {
  if (n <= 16) return rt_order_few(a, n);
  typedef std::conditional_t<sizeof(T) == 4, std::int32_t, std::int64_t> N; // T と同じ幅で数えると、まとめて計算できる
  std::size_t down = 0;
  bool odd = false; // std::sort と並びがちがうかもしれない小数 (-0 と、数でないもの) がある
  for (std::size_t from = 1; from < n;) {
    const std::size_t to = std::min(n, from + 4096);
    N fall = 0, bad = 0; // fall: となりより小さくなる所の数
    for (std::size_t i = from; i < to; i++) {
      fall += a[i] < a[i - 1];
      if constexpr (std::is_floating_point_v<T>) bad |= N(a[i] != a[i]) | N(std::bit_cast<N>(a[i]) == std::numeric_limits<N>::min());
    }
    down += static_cast<std::size_t>(fall);
    odd |= bad != 0;
    from = to;
  }
  if constexpr (std::is_floating_point_v<T>) odd |= a[0] != a[0] || (a[0] == 0 && std::signbit(a[0]));
  if (odd || down < n * 2 / 5 || n - down < n * 2 / 5) std::sort(a, a + n); // ばらばらなら半分くらい。それより並んでいるときは、std::sort のほうが速い
  else rt_order_part(a, n, 2 * static_cast<int>(std::bit_width(n)), static_cast<const T*>(nullptr));
}
template <class I> inline void rt_order(I from, I to) {
  typedef typename std::iterator_traits<I>::value_type T;
  if constexpr (std::contiguous_iterator<I> && (std::is_same_v<T, int> || std::is_same_v<T, double> || std::is_same_v<T, float> || std::is_same_v<T, long long>)) { if (to - from > 1) rt_order_all<T>(std::to_address(from), static_cast<std::size_t>(to - from)); }
  else std::sort(from, to);
}
