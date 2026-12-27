// C の書き方: printf・文字の配列・ポインタの計算・2 次元配列・ビット
struct Student { char name[16]; int score[3]; double avg; };
void fill(int m[][4], int h) { for (int y = 0; y < h; y++) for (int x = 0; x < 4; x++) m[y][x] = y * 4 + x; }
void average(Student* s, int n) { for (int i = 0; i < n; i++, s++) { int t = 0; for (int j = 0; j < 3; j++) t += s->score[j]; s->avg = t / 3.0; } }
size_t length(const char* s) { const char* p = s; while (*p) p++; return p - s; }
void reverse(char* s) { char* e = s + strlen(s) - 1; while (s < e) { char t = *s; *s++ = *e; *e-- = t; } }
unsigned rotate(unsigned x, int k) { return (x << k) | (x >> (32 - k)); }
int main() {
  Student s[2] = {{"Aoi", {80, 90, 70}, 0}, {"Ren", {55, 60, 66}, 0}}; average(s, 2); for (const auto& x : s) printf("%-6s|%6.2f|%03d\n", x.name, x.avg, x.score[0]);
  int m[3][4]; fill(m, 3); int sum = 0; for (auto& r : m) for (int x : r) sum += x; printf("%d %d %zu\n", sum, m[2][1], sizeof(m) / sizeof(m[0]));
  char t[] = "stressed"; reverse(t); printf("%s %zu %c%%\n", t, length(t), t[0]); int a[5] = {1, 2, 3}; int* p = a + 1; *(p + 1) = 7; p[2] += 5; printf("%d %d %d %td\n", a[2], a[3], *p, (a + 4) - p);
  printf("%x %u %d %o\n", rotate(0x80000001u, 4), 0u - 1, ~5, 64); unsigned char c = 250; c += 10; short h = 32767; h++; printf("%d %d %d\n", c, h, -7 / 2 + -7 % 3); printf("%5.1e|%+d|%g|%s\n", 12345.678, 7, 0.1 + 0.2, true ? "yes" : "no");
  int i = 5; do { i -= 2; if (i == 1) continue; printf("%d,", i); } while (i > 0); printf("\n"); for (int x = 0, y = 10; x < y; x += 3, --y) printf("%d-%d ", x, y); puts("");
}
