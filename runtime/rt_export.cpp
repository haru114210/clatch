// 書き出したゲームにだけ入れる部品 (エディタからの「実行」では使わない)。exporter.cjs が一緒にコンパイルする。
//  - どこから起動しても、exe のあるフォルダで動く (画像は data フォルダ)
//  - エラーで止まったときは、窓を出して知らせる (コンソールが見えないため)
//  - 画面を使わないプログラムは、終わったあとに結果を読めるように、すぐには閉じない
#ifndef _WIN32
#include <cstdlib>
#include <string>
#include <unistd.h>
#ifdef RT_SDL3
#include <SDL3/SDL.h>
void rt_export_error(const char* msg) { SDL_ShowSimpleMessageBox(SDL_MESSAGEBOX_ERROR, "エラーで止まりました", msg, nullptr); }
#else
void rt_export_error(const char*) {} // ターミナルに出ている
#endif
static const int rt_export_init = [] {
  std::string p(32768, '\0');
  const auto n = readlink("/proc/self/exe", p.data(), p.size());
  p.resize(n > 0 ? static_cast<std::size_t>(n) : 0);
  if (const auto cut = p.rfind('/'); cut != std::string::npos && chdir(p.substr(0, cut + 1).c_str()) != 0) {} // 動けなくても、ゲームは始める
  setenv("CLATCH_ASSETS", "data", 1);
  return 0;
}();
#else
#include <windows.h>
#include <conio.h>
#include <cstdio>
#include <cstdlib>
#include <iostream>
#include <streambuf>
#include <string>

static std::wstring wide(const char* s) {
  const int n = MultiByteToWideChar(CP_UTF8, 0, s, -1, nullptr, 0);
  std::wstring w(n > 0 ? n : 1, L'\0');
  if (n > 0) MultiByteToWideChar(CP_UTF8, 0, s, -1, w.data(), n);
  w.resize(w.size() - 1);
  return w;
}

void rt_export_error(const char* msg) {
#ifdef RT_SDL3
  MessageBoxW(nullptr, wide(msg).c_str(), L"エラーで止まりました", MB_OK | MB_ICONERROR | MB_SETFOREGROUND);
#else
  (void)msg; // コンソールに出ている
#endif
}

#ifndef RT_SDL3
// 窓で打った文字を UTF-8 で読む。そのままだと、日本語が Shift_JIS で届いて文字化けする
struct console_in : std::streambuf {
  HANDLE h;
  std::string buf;
  explicit console_in(HANDLE x) : h(x) {}
  int_type underflow() override {
    std::cout.flush();
    std::wstring w;
    do { // 1 行分
      wchar_t b[512];
      DWORD n = 0;
      if (!ReadConsoleW(h, b, 512, &n, nullptr) || !n) break;
      w.append(b, n);
    } while (w.back() != L'\n');
    if (w.empty() || w[0] == L'\x1a') return traits_type::eof(); // Ctrl+Z
    if (const auto cr = w.rfind(L"\r\n"); cr != std::wstring::npos) w.erase(cr, 1);
    buf.resize(static_cast<std::size_t>(WideCharToMultiByte(CP_UTF8, 0, w.data(), static_cast<int>(w.size()), nullptr, 0, nullptr, nullptr)));
    WideCharToMultiByte(CP_UTF8, 0, w.data(), static_cast<int>(w.size()), buf.data(), static_cast<int>(buf.size()), nullptr, nullptr);
    setg(buf.data(), buf.data(), buf.data() + buf.size());
    return traits_type::to_int_type(buf[0]);
  }
};
#endif

static const int rt_export_init = [] {
  std::wstring p(32768, L'\0');
  p.resize(GetModuleFileNameW(nullptr, p.data(), static_cast<DWORD>(p.size())));
  const auto cut = p.find_last_of(L"\\/");
  if (cut != std::wstring::npos) SetCurrentDirectoryW(p.substr(0, cut).c_str());
  _putenv("CLATCH_ASSETS=data");
#ifndef RT_SDL3
  DWORD mode;
  const HANDLE in = GetStdHandle(STD_INPUT_HANDLE);
  if (GetConsoleMode(in, &mode)) std::cin.rdbuf(new console_in(in)); // ファイルなどから読むときは、そのまま
  std::atexit([] {
    DWORD ids[2];
    if (GetConsoleProcessList(ids, 2) != 1) return; // PowerShell などから動かしたときは待たない
    std::fflush(stdout);
    std::printf("\n何かキーを押すと閉じます");
    std::fflush(stdout);
    FlushConsoleInputBuffer(GetStdHandle(STD_INPUT_HANDLE));
    _getwch(); // getchar だと、cin >> の読み残した改行ですぐに閉じてしまう
  });
#endif
  return 0;
}();
#endif
