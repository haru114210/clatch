// 待ち行列と乱数を使わないシミュレーション、書式、時刻の計算
struct Customer { int id; int arrive; int need; };
class Clock { private: int m; public: explicit Clock(int m = 0) : m(m % 1440) {} int hour() const { return m / 60; } int minute() const { return m % 60; } Clock operator+(int d) const { return Clock(m + d); } int operator-(const Clock& o) const { return m - o.m; } friend ostream& operator<<(ostream& os, const Clock& c); };
ostream& operator<<(ostream& os, const Clock& c) { return os << setw(2) << setfill('0') << c.hour() << ':' << setw(2) << setfill('0') << c.minute() << setfill(' '); }
int main() {
  queue<Customer> line; int t[] = {0, 3, 4, 10, 30}, n[] = {5, 4, 6, 1, 2};
  for (int i = 0; i < 5; ++i) line.push(Customer{i + 1, t[i], n[i]});
  Clock open(9 * 60 + 58); int now = 0, wait = 0, longest = 0;
  while (!line.empty()) { const Customer c = line.front(); line.pop(); now = max(now, c.arrive); int w = now - c.arrive; wait += w; longest = max(longest, w); cout << "No." << left << setw(4) << c.id << right << open + now << " - "; now += c.need; cout << open + now << setw(4) << w << "\n"; }
  cout << fixed << setprecision(2) << static_cast<double>(wait) / 5 << " " << longest << endl;
  cout << (open + 5) - open << " " << scientific << setprecision(3) << 12345.678 << defaultfloat << " " << 0.5 << endl;
  cout << showpos << 5 << noshowpos << " " << uppercase << hex << 48879 << dec << nouppercase << " " << setw(6) << internal << -42 << endl;
}
