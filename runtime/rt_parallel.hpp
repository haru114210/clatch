// 並列ループ (gpu for / gpu forEach) のランタイム。rt.hpp から include される。
// C++20 標準スレッドプールで複数コアに自動分散する (外部GPU SDK不要)。
// 小さいループ・ネストされた並列ループは同期オーバーヘッドを避けてそのまま実行する。
#pragma once
#include <atomic>
#include <condition_variable>
#include <cstdint>
#include <exception>
#include <functional>
#include <mutex>
#include <thread>
#include <vector>

RT_PART std::int64_t rt_gpu_range_count(std::int64_t start, std::int64_t end, std::int64_t step, int op_kind) {
  // op_kind: 0: <, 1: <=, 2: >, 3: >=
  if (step == 0) return 0;
  if (op_kind == 0) { // start + k * step < end (step > 0)
    if (step < 0 || start >= end) return 0;
    return (end - start - 1) / step + 1;
  }
  if (op_kind == 1) { // start + k * step <= end (step > 0)
    if (step < 0 || start > end) return 0;
    return (end - start) / step + 1;
  }
  if (op_kind == 2) { // start + k * step > end (step < 0)
    if (step > 0 || start <= end) return 0;
    const std::int64_t d = -step;
    return (start - end - 1) / d + 1;
  }
  if (op_kind == 3) { // start + k * step >= end (step < 0)
    if (step > 0 || start < end) return 0;
    const std::int64_t d = -step;
    return (start - end) / d + 1;
  }
  return 0;
}

class rt_thread_pool_t {
  std::vector<std::thread> workers_;
  std::mutex mtx_;
  std::condition_variable cv_work_;
  std::condition_variable cv_done_;
  std::function<void(std::int64_t, std::int64_t)> task_;
  std::int64_t total_ = 0;
  std::int64_t chunk_ = 1;
  std::atomic<std::int64_t> next_{0};
  std::size_t active_ = 0;
  std::exception_ptr err_; // 最初に起きたエラー。全員が終わってから、頼んだ側で投げ直す
  int err_line_ = 0;
  std::uint64_t epoch_ = 0;
  bool stop_ = false;
  std::size_t nthreads_ = 1;

 public:
  rt_thread_pool_t() {
    const unsigned hw = std::thread::hardware_concurrency();
    nthreads_ = hw > 1 ? static_cast<std::size_t>(hw) : 1;
    if (nthreads_ > 1) {
      workers_.reserve(nthreads_ - 1);
      for (std::size_t i = 0; i < nthreads_ - 1; i++) {
        workers_.emplace_back([this]() { worker_loop(); });
      }
    }
  }
  ~rt_thread_pool_t() {
    {
      std::lock_guard<std::mutex> lk(mtx_);
      stop_ = true;
      ++epoch_;
    }
    cv_work_.notify_all();
    for (auto& w : workers_) {
      if (w.joinable()) w.join();
    }
  }
  std::size_t size() const noexcept { return nthreads_; }

  template <class Fn>
  void parallel_for(std::int64_t n, Fn&& fn, bool heavy) {
    if (n <= 0) return;
    if (nthreads_ <= 1) {
      for (std::int64_t i = 0; i < n; i++) fn(i);
      return;
    }
    const std::int64_t chunk = std::max<std::int64_t>(heavy ? 1 : 64, n / static_cast<std::int64_t>(nthreads_ * 4));
    {
      std::lock_guard<std::mutex> lk(mtx_);
      task_ = [&](std::int64_t lo, std::int64_t hi) {
        for (std::int64_t i = lo; i < hi; i++) fn(i);
      };
      total_ = n;
      chunk_ = chunk;
      next_.store(0, std::memory_order_relaxed);
      active_ = workers_.size();
      ++epoch_;
    }
    cv_work_.notify_all();
    // 呼び出し元のスレッド自身も計算に参加する
    rt_in_parallel = true;
    run_chunks();
    rt_in_parallel = false;
    std::unique_lock<std::mutex> lk(mtx_);
    cv_done_.wait(lk, [this]() { return active_ == 0; });
    task_ = nullptr;
    if (err_) {
      const auto e = std::exchange(err_, nullptr);
      rt_cur_line = err_line_;
      lk.unlock();
      try { std::rethrow_exception(e); }
      catch (const rt_stop& s) { rt_fail(s.msg.c_str(), s.bid.c_str()); }
    }
  }

 private:
  void run_chunks() {
    for (;;) {
      const std::int64_t lo = next_.fetch_add(chunk_, std::memory_order_relaxed);
      if (lo >= total_) break;
      const std::int64_t hi = std::min(lo + chunk_, total_);
      try { task_(lo, hi); }
      catch (...) {
        next_.store(total_, std::memory_order_relaxed); // 残りは計算しない
        std::lock_guard<std::mutex> lk(mtx_);
        if (!err_) { err_ = std::current_exception(); err_line_ = rt_cur_line; }
        return;
      }
    }
  }
  void worker_loop() {
    rt_in_parallel = true;
    std::uint64_t my_epoch = 0;
    for (;;) {
      {
        std::unique_lock<std::mutex> lk(mtx_);
        cv_work_.wait(lk, [this, my_epoch]() { return stop_ || epoch_ != my_epoch; });
        if (stop_) return;
        my_epoch = epoch_;
      }
      run_chunks();
      {
        std::lock_guard<std::mutex> lk(mtx_);
        if (--active_ == 0) cv_done_.notify_one();
      }
    }
  }
};

RT_PART rt_thread_pool_t& rt_pool() { // プログラム全体で1つ
  static rt_thread_pool_t pool;
  return pool;
}
template <class Fn>
inline void rt_parallel_for(std::int64_t n, Fn&& fn, bool heavy = false) { // heavy: 1 回分の中に、くり返しや関数の呼び出しがある
  if (n <= 0) return;
  if (rt_in_parallel || n < (heavy ? 2 : 1024)) { // 少ないときと、手分けの中の手分けは、そのまま回す
    for (std::int64_t i = 0; i < n; i++) fn(i);
    return;
  }
  // 手分けの係は 1 組だけ。ほかの thread が使っている間は、そのまま回す
  static std::mutex one;
  const std::unique_lock<std::mutex> mine(one, std::try_to_lock);
  if (!mine) {
    for (std::int64_t i = 0; i < n; i++) fn(i);
    return;
  }
  rt_pool().parallel_for(n, std::forward<Fn>(fn), heavy);
}
