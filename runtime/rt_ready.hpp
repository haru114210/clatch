// よく使うひな形 (template) を、先に作る部品 (parts.o。pch.cjs) に入れておく。
// 「実行」のたびにコンパイルしなくてよいのでビルドが速くなり、-O2 で作ってあるので、できたプログラムも速い。
#pragma once
#ifdef RT_PARTS_READY
#define RT_READY extern template // 部品にあるので、ここでは作らない
#else
#define RT_READY template // 部品を作るとき
#endif
#define RT_READY_LIST(T) \
  RT_READY class std::vector<T>; \
  RT_READY void std::sort(std::vector<T>::iterator, std::vector<T>::iterator);
#define RT_READY_ORDER(T) RT_READY void rt_order_all<T>(T*, std::size_t);
RT_READY_ORDER(int)
RT_READY_ORDER(double)
RT_READY_LIST(int)
RT_READY_LIST(double)
RT_READY_LIST(char)
RT_READY_LIST(std::string)
RT_READY class std::vector<std::vector<int>>;
#ifdef RT_WATCH
#define RT_READY_SHOW(...) \
  RT_READY void rt_w_show<__VA_ARGS__>(rt_w_out&, const char*, const void*); \
  RT_READY void rt_w_out::var<__VA_ARGS__>(std::string_view, const __VA_ARGS__&, int);
RT_READY_SHOW(int)
RT_READY_SHOW(double)
RT_READY_SHOW(bool)
RT_READY_SHOW(char)
RT_READY_SHOW(std::string)
RT_READY_SHOW(std::vector<int>)
RT_READY_SHOW(std::vector<double>)
RT_READY_SHOW(std::vector<char>)
RT_READY_SHOW(std::vector<std::string>)
RT_READY_SHOW(std::vector<std::vector<int>>)
#endif
RT_READY std::size_t rt_seek<int>(const int*, std::size_t, int);
RT_READY std::size_t rt_seek<double>(const double*, std::size_t, double);
RT_READY std::size_t rt_seek<double, true>(const double*, std::size_t, double);
