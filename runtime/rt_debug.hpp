// 範囲外アクセスなどの場所を調べるための仕掛け。確認用 (-O0) のときだけ働く。
// 生成コードの .at(i) を .at(rt_ix(i, 行番号)) に読みかえて、最後に使った行を覚えておく。
// (生成コードの見た目は、普通の C++ のまま。標準ヘッダを全部読んだ後に include すること)
#pragma once
#define stoi rt_quick_stoi // 速い版 (rt_stdlib.hpp)。どの最適化でも使う
#define stod rt_quick_stod
#define pow rt_quick_pow
#if !defined(__OPTIMIZE__) || defined(RT_LIGHT) // RT_LIGHT: 「確認用」で、先に作った部品 (pch.cjs) を使うとき。軽い最適化 (-O1) でコンパイルしている
#ifndef RT_FILE_NO // codes で、いくつかのファイルに分かれた C++ を動かすとき、何番目のファイルか (runner.cjs が決める)
#define RT_FILE_NO 0
#endif
#define RT_LINE (__LINE__ + RT_FILE_NO * 100000)
template <class T> T&& rt_ix(T&& i, int line) { rt_cur_line = line; return static_cast<T&&>(i); }
#define at(...) at(rt_ix((__VA_ARGS__), RT_LINE))
// 下の 3 つは、行を覚えるのは範囲外のときだけ。よく通るので、呼ばずに、その場に埋めこむ
#define RT_HERE inline __attribute__((always_inline))
RT_HERE std::size_t rt_index_l(int line, rt_int i, std::size_t n) { if (__builtin_expect(static_cast<std::size_t>(i) >= n, 0)) { rt_cur_line = line; rt_index_bad(i, n); } return static_cast<std::size_t>(i); }
RT_HERE std::size_t rt_upto_l(int line, rt_int i, std::size_t n) { if (__builtin_expect(static_cast<std::size_t>(i) > n, 0)) { rt_cur_line = line; rt_index_bad(i, n); } return static_cast<std::size_t>(i); }
#define rt_index(...) rt_index_l(RT_LINE, __VA_ARGS__)
#define rt_upto(...) rt_upto_l(RT_LINE, __VA_ARGS__)
#endif
