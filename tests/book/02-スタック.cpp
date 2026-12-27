template <typename T> class Stack { private: struct Node { T value; Node* next; }; Node* head = nullptr; int n = 0;
public: ~Stack() { while (head) { Node* t = head; head = head->next; delete t; } }
void push(const T& x) { head = new Node{x, head}; n++; } T pop() { if (!head) throw runtime_error("empty"); T v = head->value; Node* t = head; head = t->next; delete t; n--; return v; }
bool empty() const { return n == 0; } int size() const { return n; } };
int main() { Stack<int> s; for (int i = 0; i < 5; i++) s.push(i * i); while (!s.empty()) cout << s.pop() << " "; cout << endl;
Stack<string> t; t.push("a"); t.push("b"); cout << t.size() << t.pop() << t.pop() << endl; try { t.pop(); } catch (const exception& e) { cout << "error: " << e.what() << endl; } }
