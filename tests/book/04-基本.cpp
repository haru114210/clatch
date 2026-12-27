int gcd2(int a, int b) { return b == 0 ? a : gcd2(b, a % b); }
void hanoi(int n, char a, char b, char c, int& count) { if (n == 0) return; hanoi(n - 1, a, c, b, count); count++; if (n == 3) cout << a << "->" << c << " "; hanoi(n - 1, b, a, c, count); }
int main() { cout << gcd2(1071, 462) << endl; int c = 0; hanoi(5, 'A', 'B', 'C', c); cout << c << endl;
int a[5] = {5, 3, 1, 4, 2}; int n = sizeof(a) / sizeof(a[0]); for (int i = 0; i < n - 1; i++) for (int j = 0; j < n - 1 - i; j++) if (a[j] > a[j + 1]) swap(a[j], a[j + 1]); for (int x : a) cout << x << ' '; cout << endl;
char s[] = "hello"; for (char* p = s; *p; p++) *p = toupper(*p); cout << s << " " << strlen(s) << endl; int m[2][3] = {{1, 2, 3}, {4, 5, 6}}; int t = 0; for (auto& r : m) for (int x : r) t += x; cout << t << endl;
printf("%05d|%-5s|%5.2f|%x|%c|%%\n", 42, "ab", 3.14159, 255, 'z'); cout << 7 / 2 << " " << -7 / 2 << " " << -7 % 3 << " " << 7.0 / 2 << " " << (1 << 10) << " " << (0xF0 | 0x0F) << " " << ~5 << " " << (6 ^ 3) << endl;
unsigned u = 3; cout << u - 5 << endl; char ch = 'A' + 2; cout << ch << " " << ch + 1 << " " << (char)(ch + 1) << endl; bool b = 5 > 3; cout << b << " " << boolalpha << b << noboolalpha << endl; long long big = 1LL << 40; cout << big << endl; cout << 1e10 << " " << 1.0 << " " << 0.1 + 0.2 << " " << 1e-5 << " " << 123456789.0 << " " << 100000.0 << " " << 1000000.0 << endl; }
