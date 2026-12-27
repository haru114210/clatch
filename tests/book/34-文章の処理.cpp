// 単語の数・CSV・文字の置きかえ・暗号・書式
vector<string> split(const string& s, char d) { vector<string> r; string x; stringstream ss(s); while (getline(ss, x, d)) r.push_back(x); return r; }
string trim(const string& s) { size_t a = s.find_first_not_of(" \t"), b = s.find_last_not_of(" \t"); return a == string::npos ? "" : s.substr(a, b - a + 1); }
string caesar(string s, int k) { for (char& c : s) { if (isupper(c)) c = 'A' + (c - 'A' + k + 26) % 26; else if (islower(c)) c = 'a' + (c - 'a' + k + 26) % 26; } return s; }
bool palindrome(const string& s) { string t; for (char c : s) if (isalnum(c)) t += tolower(c); return equal(t.begin(), t.begin() + t.size() / 2, t.rbegin()); }
string replaceAll(string s, const string& a, const string& b) { for (size_t p = 0; (p = s.find(a, p)) != string::npos; p += b.size()) s.replace(p, a.size(), b); return s; }
int main() {
  string text = "the cat and the dog and the bird"; map<string, int> n; istringstream in(text); string w; while (in >> w) ++n[w]; vector<pair<string, int>> v(n.begin(), n.end()); stable_sort(v.begin(), v.end(), [](const auto& a, const auto& b) { return a.second > b.second; }); for (const auto& [k, c] : v) cout << k << "=" << c << " "; cout << endl;
  int total = 0; for (const auto& line : {"apple, 3,120", "pear,2 ,90"}) { auto f = split(line, ','); int c = stoi(trim(f[1])), p = stoi(f[2]); total += c * p; cout << left << setw(6) << f[0] << right << setw(4) << c << setw(6) << p << endl; } cout << total << endl;
  cout << caesar("Hello, Xyz", 3) << " " << caesar(caesar("Hello", 3), -3) << " " << palindrome("A man, a plan, a canal: Panama") << palindrome("abc") << endl;
  cout << replaceAll("aXbXc", "X", "--") << " " << string(3, '*') + "|" << " " << text.substr(4, 3) << text.rfind("the") << text.compare(0, 3, "the") << endl;
  string r = "abc"; reverse(r.begin(), r.end()); r.insert(1, "ZZ"); r.erase(0, 1); r += to_string(42); r.push_back('!'); cout << r << r.length() << r.front() << r.back() << (r < "a") << endl;
  ostringstream os; os << hex << 255 << " " << oct << 8 << dec << " " << boolalpha << true; cout << os.str() << endl; int i = 0; for (char c = 'a'; c <= 'e'; ++c, ++i) cout << c << int(c) - 'a' + i; cout << endl;
}
