// 音のランタイム。音を使うプログラム (RT_SOUNDS) のときだけ、rt_stage.hpp から include される。
//   SDL3 のとき: 音ひとつにつき SDL_AudioStream を 1 本作り、足りなくなった分だけ、別スレッドから少しずつ渡す。
//               だから、画面が遅れても音は途切れず、くり返しにも切れ目がない。同じ音も重ねて鳴らせる。
//   確認用のとき: 鳴らさずに、命令を文字で出す。
#pragma once
#include <filesystem>
#include <fstream>
#include <memory>

struct rt_sound_def {
  const char* name;
  const char* path; // 16 ビットなどの WAV。場所の決まりはコスチュームと同じ
  const char* bid;
};
#if defined(RT_EMBED)
bool rt_embedded(const std::string& name, const std::uint8_t*& data, std::size_t& size); // exe の中に入れたファイル (exporter.cjs が作る)
#endif
RT_PART std::vector<std::uint8_t> rt_sound_bytes(const rt_sound_def& d) {
  const std::string p = d.path;
#if defined(RT_EMBED)
  const std::uint8_t* data = nullptr;
  std::size_t size = 0;
  if (!rt_embedded(p, data, size)) rt_fail(("音が exe の中にありません: " + p).c_str(), d.bid);
  return std::vector<std::uint8_t>(data, data + size);
#else
  const std::filesystem::path rel = rt_path(p);
  rt_str assets;
  const bool given = rt_env("CLATCH_ASSETS", assets);
  std::ifstream in(given ? rt_path(assets) / rel : rel, std::ios::binary);
  if (!in && given) { in.clear(); in.open(rel, std::ios::binary); }
  if (!in) rt_fail(("音のファイルを開けません: " + p).c_str(), d.bid);
  return std::vector<std::uint8_t>((std::istreambuf_iterator<char>(in)), std::istreambuf_iterator<char>());
#endif
}
RT_PART void rt_sound_volume_ok(double v, const char* bid) {
  if (!(v >= 0 && v <= 10)) rt_fail("音量は 0〜10 にしてください (1 で元の大きさ)", bid);
}
RT_PART void rt_sound_speed_ok(double v, const char* bid) {
  if (!(v >= 0.05 && v <= 20)) rt_fail("音の速さは 0.05〜20 にしてください (1 で元の速さ)", bid);
}

#ifdef RT_SDL3
struct rt_sound_t {
  std::string name;
  SDL_AudioSpec spec{};
  Uint8* data = nullptr;
  Uint32 len = 0;
};
struct rt_voice_t {
  SDL_AudioStream* stream = nullptr;
  std::size_t sound = 0;
  const Uint8* data = nullptr;
  Uint32 frame = 1; // 1 回分 (左右など) のバイト数。SDL には、この倍数で渡す
  Uint32 len = 0, pos = 0; // pos は音のスレッドだけが変える
  bool loop = false;
  std::atomic<bool> fed{false}; // 最後まで渡し終わった
};
struct rt_sounds_t {
  std::vector<rt_sound_t> list;
  std::vector<std::unique_ptr<rt_voice_t>> voices; // 鳴らした順
  SDL_AudioDeviceID dev = 0;
};
// 終わるときに、音のスレッドがまだ読んでいるかもしれないので、わざと片付けない
RT_PART rt_sounds_t& rt_snd() {
  static rt_sounds_t& s = *new rt_sounds_t;
  return s;
}
RT_PART void SDLCALL rt_sound_feed(void* user, SDL_AudioStream* st, int more, int) {
  auto& v = *static_cast<rt_voice_t*>(user);
  while (more > 0 && !v.fed) {
    const Uint32 n = std::min((static_cast<Uint32>(more) + v.frame - 1) / v.frame * v.frame, v.len - v.pos);
    if (n) SDL_PutAudioStreamData(st, v.data + v.pos, static_cast<int>(n));
    v.pos += n;
    more -= static_cast<int>(n);
    if (v.pos < v.len) continue;
    if (v.loop) { v.pos = 0; continue; }
    SDL_FlushAudioStream(st); // 残りを全部出す
    v.fed = true;
  }
}
RT_PART bool rt_voice_done(const rt_voice_t& v) { return v.fed && SDL_GetAudioStreamAvailable(v.stream) <= 0; }
// 鳴り終わったものと、cond に合うものを片付ける
template <class F> inline void rt_sound_sweep(F cond) {
  auto& vs = rt_snd().voices;
  std::erase_if(vs, [&](const std::unique_ptr<rt_voice_t>& v) {
    if (!rt_voice_done(*v) && !cond(*v)) return false;
    SDL_DestroyAudioStream(v->stream); // 音のスレッドが使い終わるのを待ってから消える
    return true;
  });
}
RT_PART void rt_sounds_load(std::initializer_list<rt_sound_def> defs) {
  auto& s = rt_snd();
  for (const rt_sound_def& d : defs) {
    const std::vector<std::uint8_t> bytes = rt_sound_bytes(d);
    rt_sound_t x;
    x.name = d.name;
    if (!SDL_LoadWAV_IO(SDL_IOFromConstMem(bytes.data(), bytes.size()), true, &x.spec, &x.data, &x.len) || !x.len)
      rt_fail(("音「" + x.name + "」(" + d.path + ") を読めません: " + SDL_GetError()).c_str(), d.bid);
    const Uint32 frame = SDL_AUDIO_FRAMESIZE(x.spec);
    x.len -= x.len % frame;
    s.list.push_back(std::move(x));
  }
  if (SDL_InitSubSystem(SDL_INIT_AUDIO)) s.dev = SDL_OpenAudioDevice(SDL_AUDIO_DEVICE_DEFAULT_PLAYBACK, nullptr);
  if (!s.dev) std::cerr << "音を出す機器が見つからないので、音なしで続けます (" << SDL_GetError() << ")" << std::endl;
}
RT_PART void rt_sound_hold(bool on) { // 止めて値を見ている間は、音も止める
  if (!rt_snd().dev) return;
  if (on) SDL_PauseAudioDevice(rt_snd().dev); else SDL_ResumeAudioDevice(rt_snd().dev);
}
RT_PART void rt_sound_shutdown() {
  auto& s = rt_snd();
  rt_sound_sweep([](const rt_voice_t&) { return true; });
  if (s.dev) SDL_CloseAudioDevice(s.dev);
  s.dev = 0;
}
#else
struct rt_sound_t { std::string name; };
struct rt_sounds_t {
  std::vector<rt_sound_t> list;
  std::vector<std::size_t> loops; // くり返し鳴っている音
};
RT_PART rt_sounds_t& rt_snd() {
  static rt_sounds_t s;
  return s;
}
RT_PART void rt_sounds_load(std::initializer_list<rt_sound_def> defs) {
  for (const rt_sound_def& d : defs) {
    const auto bytes = rt_sound_bytes(d);
    if (bytes.size() < 44 || std::string(bytes.begin(), bytes.begin() + 4) != "RIFF") rt_fail(("音「" + std::string(d.name) + "」(" + d.path + ") は WAV ではありません").c_str(), d.bid);
    rt_snd().list.push_back({d.name});
    rt_out("sound " + std::string(d.name) + " " + std::to_string(bytes.size()));
  }
}
RT_PART void rt_sound_shutdown() {}
RT_PART void rt_sound_hold(bool) {}
#endif

RT_PART std::size_t rt_sound_find(const rt_str& name, const char* bid) {
  const std::string n = rt_utf8(name);
  const auto& l = rt_snd().list;
  for (std::size_t i = 0; i < l.size(); i++) if (l[i].name == n) return i;
  rt_fail(("音「" + n + "」はありません").c_str(), bid);
}

#ifdef RT_SDL3
RT_PART void rt_sound_start(std::size_t i, double volume, double speed, bool loop) {
  auto& s = rt_snd();
  if (!s.dev) return;
  rt_sound_sweep([](const rt_voice_t&) { return false; });
  // 重ねすぎると音が割れて重くなるので、64 個まで。古いものから止める (くり返しの音は残す)
  if (s.voices.size() >= 64) {
    auto it = std::find_if(s.voices.begin(), s.voices.end(), [](const auto& v) { return !v->loop; });
    if (it == s.voices.end()) return;
    SDL_DestroyAudioStream((*it)->stream);
    s.voices.erase(it);
  }
  const rt_sound_t& x = s.list[i];
  auto v = std::make_unique<rt_voice_t>();
  v->stream = SDL_CreateAudioStream(&x.spec, &x.spec);
  if (!v->stream) return;
  v->sound = i;
  v->data = x.data;
  v->len = x.len;
  v->frame = SDL_AUDIO_FRAMESIZE(x.spec);
  v->loop = loop;
  SDL_SetAudioStreamGain(v->stream, static_cast<float>(volume));
  SDL_SetAudioStreamFrequencyRatio(v->stream, static_cast<float>(speed));
  SDL_SetAudioStreamGetCallback(v->stream, rt_sound_feed, v.get());
  if (!SDL_BindAudioStream(s.dev, v->stream)) { SDL_DestroyAudioStream(v->stream); return; }
  s.voices.push_back(std::move(v));
}
RT_PART void rt_sound_play_ex(const rt_str& name, double volume, double speed, const char* bid) {
  const std::size_t i = rt_sound_find(name, bid);
  rt_sound_volume_ok(volume, bid);
  rt_sound_speed_ok(speed, bid);
  rt_sound_start(i, volume, speed, false);
}
RT_PART void rt_sound_play(const rt_str& name, const char* bid) { rt_sound_play_ex(name, 1.0, 1.0, bid); }
// くり返し鳴らす。もうくり返し鳴っている音なら、始めからにせず、音量だけ変える (毎フレーム呼んでもよい)
RT_PART void rt_sound_loop(const rt_str& name, double volume, const char* bid) {
  const std::size_t i = rt_sound_find(name, bid);
  rt_sound_volume_ok(volume, bid);
  for (auto& v : rt_snd().voices) if (v->loop && v->sound == i) { SDL_SetAudioStreamGain(v->stream, static_cast<float>(volume)); return; }
  rt_sound_start(i, volume, 1.0, true);
}
RT_PART void rt_sound_stop(const rt_str& name, const char* bid) {
  const std::size_t i = rt_sound_find(name, bid);
  rt_sound_sweep([i](const rt_voice_t& v) { return v.sound == i; });
}
RT_PART void rt_sound_stop_all(const char*) { rt_sound_sweep([](const rt_voice_t&) { return true; }); }
RT_PART void rt_sound_volume(double volume, const char* bid) {
  rt_sound_volume_ok(volume, bid);
  if (rt_snd().dev) SDL_SetAudioDeviceGain(rt_snd().dev, static_cast<float>(volume));
}
RT_PART bool rt_sound_playing(const rt_str& name, const char* bid) {
  const std::size_t i = rt_sound_find(name, bid);
  for (const auto& v : rt_snd().voices) if (v->sound == i && !rt_voice_done(*v)) return true;
  return false;
}
#else
RT_PART void rt_sound_log(const std::string& s) { rt_out("f" + std::to_string(rt_st().frame) + " " + s); }
RT_PART void rt_sound_play_ex(const rt_str& name, double volume, double speed, const char* bid) {
  const std::size_t i = rt_sound_find(name, bid);
  rt_sound_volume_ok(volume, bid);
  rt_sound_speed_ok(speed, bid);
  rt_sound_log("sound_play " + rt_snd().list[i].name + " " + rt_fmt(volume) + " " + rt_fmt(speed));
}
RT_PART void rt_sound_play(const rt_str& name, const char* bid) { rt_sound_play_ex(name, 1.0, 1.0, bid); }
RT_PART void rt_sound_loop(const rt_str& name, double volume, const char* bid) {
  const std::size_t i = rt_sound_find(name, bid);
  rt_sound_volume_ok(volume, bid);
  auto& l = rt_snd().loops;
  if (std::find(l.begin(), l.end(), i) == l.end()) l.push_back(i);
  rt_sound_log("sound_loop " + rt_snd().list[i].name + " " + rt_fmt(volume));
}
RT_PART void rt_sound_stop(const rt_str& name, const char* bid) {
  const std::size_t i = rt_sound_find(name, bid);
  std::erase(rt_snd().loops, i);
  rt_sound_log("sound_stop " + rt_snd().list[i].name);
}
RT_PART void rt_sound_stop_all(const char*) { rt_snd().loops.clear(); rt_sound_log("sound_stop_all"); }
RT_PART void rt_sound_volume(double volume, const char* bid) { rt_sound_volume_ok(volume, bid); rt_sound_log("sound_volume " + rt_fmt(volume)); }
// 確認用では、くり返しの音だけが鳴り続けていることにする
RT_PART bool rt_sound_playing(const rt_str& name, const char* bid) {
  const std::size_t i = rt_sound_find(name, bid);
  const auto& l = rt_snd().loops;
  return std::find(l.begin(), l.end(), i) != l.end();
}
#endif
