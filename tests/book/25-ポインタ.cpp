int add(int a, int b) { return a + b; }
int mul(int a, int b) { return a * b; }
int apply(int (*f)(int, int), int x, int y) { return f(x, y); }
void fill(int* a, int n) { for (int i = 0; i < n; i++) *(a + i) = i * 2; }
int sum(const int a[], int n) { int s = 0; for (const int* p = a; p != a + n; ++p) s += *p; return s; }
void swp(int* a, int* b) { int t = *a; *a = *b; *b = t; }
int& at(int* a, int i) { return a[i]; }
struct Node { int v; Node* next; };
Node* push(Node* h, int v) { Node* n = new Node; n->v = v; n->next = h; return n; }
Node* rev(Node* h) { Node* r = nullptr; while (h) { Node* t = h->next; h->next = r; r = h; h = t; } return r; }
int main() { cout << apply(add, 2, 3) << apply(mul, 2, 3) << endl; int a[6]; fill(a, 6); cout << sum(a, 6) << endl; swp(&a[0], &a[5]); cout << a[0] << a[5] << endl; at(a, 1) = 99; cout << a[1] << endl; int* d = new int[3]{1, 2, 3}; cout << d[0] + d[2] << endl; delete[] d; Node* h = nullptr; for (int i = 0; i < 4; i++) h = push(h, i); h = rev(h); for (Node* p = h; p; p = p->next) cout << p->v; cout << endl; while (h) { Node* t = h; h = h->next; delete t; } vector<function<int(int, int)>> fs{add, mul}; cout << fs[1](4, 5) << endl; int x = 5; int& r = x; r++; const int& c = x; int* q = &x; ++*q; cout << x << c << *q << endl; char buf[20]; strcpy(buf, "abc"); strcat(buf, "de"); cout << buf << strlen(buf) << strcmp(buf, "abd") / abs(strcmp(buf, "abd")) << endl;  int g[2][2] = {{1, 2}, {3, 4}}; int* gp = &g[0][0]; cout << gp[3] << endl; }
