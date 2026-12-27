// 依存なしの小さなPNGデコーダ (zlib の展開を含む)。コスチューム用。
// 対応: 全ての色の種類 (グレー / RGB / パレット / グレー+透明 / RGBA)、ビット深度 1〜16、tRNS (透明)。
// 非対応: インターレース (Adam7)。読み込みは常に 8bit の RGBA に変換する (16bit は上位バイト)。
#pragma once
#include <algorithm>
#include <cstddef>
#include <cstdint>
#include <string>
#include <vector>

// 確認用の実行 (-O0) でも、大きい画像で待たせないように、この中だけは速くする。
// 速くなるのは、ここに書いた関数だけなので、画素ごとの所では vector の [ ] や push_back を使わず、ポインタで読み書きする
#pragma GCC push_options
#pragma GCC optimize("O2")

struct rt_image {
  int w = 0, h = 0;
  std::vector<std::uint8_t> rgba; // 行ごと、左から右、上から下。1画素 4バイト (R,G,B,A)
};

namespace rt_png_detail {

struct Bits {
  const std::uint8_t* p;
  std::size_t n;
  std::size_t pos = 0;
  std::uint32_t buf = 0;
  int cnt = 0;
  bool err = false;
  Bits(const std::uint8_t* d, std::size_t len) : p(d), n(len) {}
  void fill() { while (cnt <= 24 && pos < n) { buf |= static_cast<std::uint32_t>(p[pos++]) << cnt; cnt += 8; } }
  int get(int need) {
    while (cnt < need) {
      if (pos >= n) { err = true; return 0; }
      buf |= static_cast<std::uint32_t>(p[pos++]) << cnt;
      cnt += 8;
    }
    int v = static_cast<int>(buf & ((1u << need) - 1));
    buf >>= need;
    cnt -= need;
    return v;
  }
};

struct Huff {
  short count[16]; // 各符号長の個数
  short symbol[288];
  std::uint16_t fast[512]; // 次の 9 ビットから、長さ (上 7 ビット) と記号 (下 9 ビット) がすぐ分かる表。0 なら 1 ビットずつ調べる
};

RT_PART bool build(Huff& h, const short* length, int n) {
  for (short& c : h.count) c = 0;
  for (short& c : h.symbol) c = 0;
  for (std::uint16_t& c : h.fast) c = 0;
  for (int i = 0; i < n; i++) h.count[length[i]]++;
  if (h.count[0] == n) return true;
  int left = 1;
  for (int len = 1; len <= 15; len++) {
    left <<= 1;
    left -= h.count[len];
    if (left < 0) return false; // 過剰に使われている
  }
  int offs[16], next[16];
  offs[1] = 0;
  next[1] = 0;
  for (int len = 1; len < 15; len++) {
    offs[len + 1] = offs[len] + h.count[len];
    next[len + 1] = (next[len] + h.count[len]) << 1;
  }
  for (int i = 0; i < n; i++) {
    const int len = length[i];
    if (len == 0) continue;
    h.symbol[offs[len]++] = static_cast<short>(i);
    int code = next[len]++, rev = 0;
    if (len > 9) continue;
    for (int b = 0; b < len; b++) rev |= ((code >> b) & 1) << (len - 1 - b); // 符号は上のビットから入っている
    for (int k = rev; k < 512; k += 1 << len) h.fast[k] = static_cast<std::uint16_t>((len << 9) | i);
  }
  return true;
}

RT_PART int decode(Bits& b, const Huff& h) {
  if (b.cnt < 15) b.fill();
  const int e = h.fast[b.buf & 511], el = e >> 9;
  if (e != 0 && el <= b.cnt) {
    b.buf >>= el;
    b.cnt -= el;
    return e & 511;
  }
  int code = 0, first = 0, index = 0;
  for (int len = 1; len <= 15; len++) {
    code |= b.get(1);
    if (b.err) return -1;
    const int count = h.count[len];
    if (code - count < first) return h.symbol[index + (code - first)];
    index += count;
    first += count;
    first <<= 1;
    code <<= 1;
  }
  return -1;
}

// 出す先。cap まで入ったら、残りは要らないので、そこで終わる
struct Out {
  std::uint8_t* p;
  std::size_t cap, n = 0;
};

RT_PART bool codes(Bits& b, Out& out, const Huff& lc, const Huff& dc) {
  static const short lbase[29] = {3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258};
  static const short lext[29] = {0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0};
  static const short dbase[30] = {1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769, 1025, 1537, 2049, 3073, 4097, 6145, 8193, 12289, 16385, 24577};
  static const short dext[30] = {0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13};
  for (;;) {
    int sym = decode(b, lc);
    if (sym < 0 || b.err) return false;
    if (sym < 256) {
      if (out.n == out.cap) return true;
      out.p[out.n++] = static_cast<std::uint8_t>(sym);
    } else if (sym == 256) {
      return true;
    } else {
      sym -= 257;
      if (sym >= 29) return false;
      const int len = lbase[sym] + b.get(lext[sym]);
      const int ds = decode(b, dc);
      if (ds < 0 || ds >= 30) return false;
      const std::size_t dist = static_cast<std::size_t>(dbase[ds] + b.get(dext[ds]));
      if (b.err || dist > out.n) return false;
      for (int i = 0; i < len && out.n < out.cap; i++, out.n++) out.p[out.n] = out.p[out.n - dist];
    }
  }
}

// zlib 形式 (先頭2バイトのヘッダ + deflate) を展開する。チェックサムは見ない。
RT_PART bool zlib_inflate(const std::uint8_t* data, std::size_t n, Out& out, std::string& err) {
  if (n < 2 || (data[0] & 0x0F) != 8 || ((data[0] << 8) | data[1]) % 31 != 0 || (data[1] & 0x20)) {
    err = "zlib のヘッダが不正です";
    return false;
  }
  Bits b(data + 2, n - 2);
  int last;
  do {
    last = b.get(1);
    const int type = b.get(2);
    if (b.err) { err = "データが途中で終わっています"; return false; }
    if (type == 0) { // 無圧縮
      b.pos -= static_cast<std::size_t>(b.cnt / 8); // 先に読んでおいた分を戻す
      b.buf = 0;
      b.cnt = 0;
      if (b.pos + 4 > b.n) { err = "データが途中で終わっています"; return false; }
      const unsigned len = b.p[b.pos] | (b.p[b.pos + 1] << 8);
      const unsigned nlen = b.p[b.pos + 2] | (b.p[b.pos + 3] << 8);
      b.pos += 4;
      if (len != (~nlen & 0xFFFF) || b.pos + len > b.n) { err = "無圧縮ブロックが不正です"; return false; }
      for (unsigned i = 0; i < len && out.n < out.cap; i++) out.p[out.n++] = b.p[b.pos + i];
      b.pos += len;
    } else if (type == 1 || type == 2) {
      Huff lc, dc;
      if (type == 1) {
        short l[288];
        int i = 0;
        for (; i < 144; i++) l[i] = 8;
        for (; i < 256; i++) l[i] = 9;
        for (; i < 280; i++) l[i] = 7;
        for (; i < 288; i++) l[i] = 8;
        build(lc, l, 288);
        short d[30];
        for (i = 0; i < 30; i++) d[i] = 5;
        build(dc, d, 30);
      } else {
        const int nlen = b.get(5) + 257, ndist = b.get(5) + 1, ncode = b.get(4) + 4;
        if (b.err || nlen > 286 || ndist > 30) { err = "動的ブロックのヘッダが不正です"; return false; }
        static const short order[19] = {16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15};
        short lengths[320] = {0};
        for (int i = 0; i < ncode; i++) lengths[order[i]] = static_cast<short>(b.get(3));
        Huff cl;
        if (!build(cl, lengths, 19)) { err = "符号表が不正です"; return false; }
        int idx = 0;
        short ll[320] = {0};
        while (idx < nlen + ndist) {
          int sym = decode(b, cl);
          if (sym < 0) { err = "符号表の読み取りに失敗しました"; return false; }
          if (sym < 16) {
            ll[idx++] = static_cast<short>(sym);
          } else {
            int rep, val = 0;
            if (sym == 16) {
              if (idx == 0) { err = "符号表が不正です"; return false; }
              val = ll[idx - 1];
              rep = 3 + b.get(2);
            } else if (sym == 17) rep = 3 + b.get(3);
            else rep = 11 + b.get(7);
            if (b.err || idx + rep > nlen + ndist) { err = "符号表が不正です"; return false; }
            while (rep--) ll[idx++] = static_cast<short>(val);
          }
        }
        if (ll[256] == 0) { err = "符号表が不正です"; return false; }
        if (!build(lc, ll, nlen) || !build(dc, ll + nlen, ndist)) { err = "符号表が不正です"; return false; }
      }
      if (!codes(b, out, lc, dc)) { err = "圧縮データが壊れています"; return false; }
    } else {
      err = "未知のブロックです";
      return false;
    }
  } while (!last && out.n < out.cap);
  return true;
}

RT_PART std::uint32_t be32(const std::uint8_t* p) {
  return (static_cast<std::uint32_t>(p[0]) << 24) | (static_cast<std::uint32_t>(p[1]) << 16) |
         (static_cast<std::uint32_t>(p[2]) << 8) | p[3];
}
RT_PART int paeth(int a, int b, int c) {
  const int p = a + b - c;
  const int pa = p > a ? p - a : a - p, pb = p > b ? p - b : b - p, pc = p > c ? p - c : c - p;
  if (pa <= pb && pa <= pc) return a;
  return pb <= pc ? b : c;
}

} // namespace rt_png_detail

// PNG ファイルの中身 -> 8bit RGBA。失敗したら false と err (日本語のメッセージ)。
RT_PART bool rt_png_decode(const std::vector<std::uint8_t>& f, rt_image& img, std::string& err) {
  using namespace rt_png_detail;
  static const std::uint8_t sig[8] = {0x89, 'P', 'N', 'G', 0x0D, 0x0A, 0x1A, 0x0A};
  if (f.size() < 8) { err = "PNG ではありません"; return false; }
  for (int i = 0; i < 8; i++)
    if (f[static_cast<std::size_t>(i)] != sig[i]) { err = "PNG ではありません"; return false; }

  int w = 0, h = 0, depth = 0, ctype = -1, interlace = 0;
  std::vector<std::uint8_t> plte, trns, idat;
  bool gotHdr = false;
  std::size_t pos = 8;
  while (pos + 12 <= f.size()) {
    const std::uint32_t len = be32(&f[pos]);
    const std::string type(reinterpret_cast<const char*>(&f[pos + 4]), 4);
    if (pos + 12 + static_cast<std::size_t>(len) > f.size()) { err = "ファイルが途中で終わっています"; return false; }
    const std::uint8_t* d = &f[pos + 8];
    if (type == "IHDR") {
      if (len < 13) { err = "IHDR が不正です"; return false; }
      w = static_cast<int>(be32(d));
      h = static_cast<int>(be32(d + 4));
      depth = d[8];
      ctype = d[9];
      interlace = d[12];
      gotHdr = true;
    } else if (type == "PLTE") plte.assign(d, d + len);
    else if (type == "tRNS") trns.assign(d, d + len);
    else if (type == "IDAT") idat.insert(idat.end(), d, d + len);
    else if (type == "IEND") break;
    pos += 12 + static_cast<std::size_t>(len);
  }
  if (!gotHdr) { err = "IHDR がありません"; return false; }
  if (w <= 0 || h <= 0 || w > 16384 || h > 16384) { err = "画像の大きさが不正です (1〜16384)"; return false; }
  int channels = 0;
  switch (ctype) {
    case 0: channels = 1; if (depth != 1 && depth != 2 && depth != 4 && depth != 8 && depth != 16) channels = 0; break;
    case 2: channels = 3; if (depth != 8 && depth != 16) channels = 0; break;
    case 3: channels = 1; if (depth != 1 && depth != 2 && depth != 4 && depth != 8) channels = 0; break;
    case 4: channels = 2; if (depth != 8 && depth != 16) channels = 0; break;
    case 6: channels = 4; if (depth != 8 && depth != 16) channels = 0; break;
  }
  if (channels == 0) { err = "未対応の色の種類・ビット深度です"; return false; }
  if (interlace != 0) { err = "インターレース PNG には未対応です (インターレースなしで保存し直してください)"; return false; }
  if (ctype == 3 && plte.empty()) { err = "パレットがありません"; return false; }

  const std::size_t rowBytes = (static_cast<std::size_t>(w) * static_cast<std::size_t>(channels) * static_cast<std::size_t>(depth) + 7) / 8;
  const std::size_t need = static_cast<std::size_t>(h) * (rowBytes + 1);
  // 圧縮は 1032 倍より小さくはならないので、こわれた PNG の大きさをそのまま信じて、大きなメモリを取らない
  std::vector<std::uint8_t> raw(std::min(need, idat.size() * 1032 + 1));
  Out out{raw.data(), raw.size()};
  if (!zlib_inflate(idat.data(), idat.size(), out, err)) return false;
  if (out.n < need) { err = "画素データが足りません"; return false; }
  const std::size_t bpp = std::max<std::size_t>(1, static_cast<std::size_t>(channels * depth) / 8);

  // フィルタを戻す (その場で)
  std::vector<std::uint8_t> zero(rowBytes, 0);
  for (int y = 0; y < h; y++) {
    std::uint8_t* row = raw.data() + static_cast<std::size_t>(y) * (rowBytes + 1) + 1;
    const std::uint8_t* prev = y == 0 ? zero.data() : &raw[static_cast<std::size_t>(y - 1) * (rowBytes + 1) + 1];
    const int ft = raw[static_cast<std::size_t>(y) * (rowBytes + 1)];
    if (ft > 4) { err = "未知のフィルタです"; return false; }
    for (std::size_t i = 0; i < rowBytes; i++) {
      const int a = i >= bpp ? row[i - bpp] : 0, b = prev[i], c = i >= bpp ? prev[i - bpp] : 0;
      int v = row[i];
      switch (ft) {
        case 1: v += a; break;
        case 2: v += b; break;
        case 3: v += (a + b) / 2; break;
        case 4: v += paeth(a, b, c); break;
      }
      row[i] = static_cast<std::uint8_t>(v);
    }
  }

  // 8bit RGBA へ
  const unsigned maxv = (1u << depth) - 1;
  auto sample = [&](const std::uint8_t* row, std::size_t idx) -> unsigned {
    if (depth == 8) return row[idx];
    if (depth == 16) return (static_cast<unsigned>(row[2 * idx]) << 8) | row[2 * idx + 1];
    const std::size_t per = static_cast<std::size_t>(8 / depth);
    const unsigned byte = row[idx / per];
    const unsigned shift = static_cast<unsigned>(8 - depth * static_cast<int>(idx % per + 1));
    return (byte >> shift) & maxv;
  };
  auto to8 = [&](unsigned s) -> std::uint8_t {
    if (depth == 16) return static_cast<std::uint8_t>(s >> 8);
    if (depth == 8) return static_cast<std::uint8_t>(s);
    return static_cast<std::uint8_t>(s * 255 / maxv);
  };
  img.w = w;
  img.h = h;
  img.rgba.assign(static_cast<std::size_t>(w) * static_cast<std::size_t>(h) * 4, 0);
  const bool keyGray = ctype == 0 && trns.size() >= 2;
  const bool keyRgb = ctype == 2 && trns.size() >= 6;
  const std::uint8_t *pal = plte.data(), *tr = trns.data();
  const std::size_t palN = plte.size(), trN = trns.size();
  std::uint8_t* o = img.rgba.data();
  for (int y = 0; y < h; y++) {
    const std::uint8_t* row = &raw[static_cast<std::size_t>(y) * (rowBytes + 1) + 1];
    for (int x = 0; x < w; x++) {
      std::uint8_t r = 0, g = 0, b = 0, a = 255;
      const std::size_t xi = static_cast<std::size_t>(x);
      switch (ctype) {
        case 0: {
          const unsigned s = sample(row, xi);
          r = g = b = to8(s);
          if (keyGray && s == ((static_cast<unsigned>(tr[0]) << 8) | tr[1])) a = 0;
          break;
        }
        case 2: {
          const unsigned sr = sample(row, xi * 3), sg = sample(row, xi * 3 + 1), sb = sample(row, xi * 3 + 2);
          r = to8(sr); g = to8(sg); b = to8(sb);
          if (keyRgb && sr == ((static_cast<unsigned>(tr[0]) << 8) | tr[1]) &&
              sg == ((static_cast<unsigned>(tr[2]) << 8) | tr[3]) && sb == ((static_cast<unsigned>(tr[4]) << 8) | tr[5]))
            a = 0;
          break;
        }
        case 3: {
          const unsigned s = sample(row, xi);
          if (s * 3 + 2 >= palN) { err = "パレットの範囲外を参照しています"; return false; }
          r = pal[s * 3]; g = pal[s * 3 + 1]; b = pal[s * 3 + 2];
          if (s < trN) a = tr[s];
          break;
        }
        case 4: r = g = b = to8(sample(row, xi * 2)); a = to8(sample(row, xi * 2 + 1)); break;
        case 6:
          r = to8(sample(row, xi * 4)); g = to8(sample(row, xi * 4 + 1));
          b = to8(sample(row, xi * 4 + 2)); a = to8(sample(row, xi * 4 + 3));
          break;
      }
      o[0] = r; o[1] = g; o[2] = b; o[3] = a;
      o += 4;
    }
  }
  return true;
}
#pragma GCC pop_options
