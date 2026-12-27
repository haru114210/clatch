// codes タブの色分け。C++ と IR の文字列を、色の種類を付けた HTML にする。画面には依存しない。
// 文字は 1 つも増やさず減らさない (後ろに重ねて表示するので、入力欄の文字と位置がそろっていないといけない)

const words = (s: string) => new Set(s.split(/\s+/));
const CPP_KEY = words(`alignas alignof asm break case catch class concept const consteval constexpr constinit const_cast continue co_await co_return co_yield
  decltype default delete do dynamic_cast else enum explicit export extern final for friend goto if inline mutable namespace new noexcept operator override private protected
  public register reinterpret_cast requires return sizeof static static_assert static_cast struct switch template this thread_local throw try typedef typeid typename union
  using virtual volatile while and or not xor bitand bitor compl`);
const CPP_TYPE = words("auto bool char char8_t char16_t char32_t wchar_t double float int long short signed unsigned void");
const IR_KEY = words(`struct class enum global func private protected virtual override static using main cpu gpu on var if else switch case default break continue return wait_frame
  and or not idiv ref const while do for in repeat try catch throw defer assert raw_cpp comment lambda delete fn new move template namespace`);
const IR_TYPE = words(`auto list array dict int unsigned double float bool void str string char short long ushort uchar schar set uset mset udict deque queue stack pqueue pqueue_min pair tuple
  optional carray cptr`);
const CONST = words("true false nullptr NULL null");

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const span = (cls: string, s: string) => `<span class="${cls}">${esc(s)}</span>`;
// コメント。行末の // L12 (元のブロックの場所) は、読むときのじゃまにならないように薄くする
const comment = (s: string) => (/^\/\/\s*L\d+$/.test(s) ? span("hM", s) : span("hC", s));

// 順に: コメント / 生文字列 / 文字列 / 文字 / 数 / IR の番号 (#b12) / 名前 / 空白 / そのほか。閉じていない文字列は行の終わりまで
const TOKEN = /(\/\/[^\n]*|\/\*[\s\S]*?(?:\*\/|$))|((?:u8|[uUL])?R"([^\s()\\"]{0,16})\([\s\S]*?(?:\)\3"|$)|(?:u8|[uUL])?"(?:\\[^\n]|[^"\\\n])*(?:"|\\?(?=\n|$))|(?:u8|[uUL])?'(?:\\[^\n]|[^'\\\n])+')|((?:\d|\.\d)(?:[eEpP][+-]|'(?=\w)|[\w.])*)|(#[A-Za-z_]\w*)|([\p{L}_][\p{L}\p{N}_]*)|([ \t\r\n]+)|([^])/uy;

export const highlight = (src: string, lang: "cpp" | "ir" = "cpp"): string => highlightLines(src, lang).join("");
// 1 行ずつに分けたもの (どれも改行で終わる)。何行にもわたるコメントや文字列は、分けずに 1 つにする
export function highlightLines(src: string, lang: "cpp" | "ir" = "cpp"): string[] {
  const key = lang === "cpp" ? CPP_KEY : IR_KEY, type = lang === "cpp" ? CPP_TYPE : IR_TYPE;
  const lines: string[] = [];
  let out: string[] = [];
  let lineHead = true; // 行の最初か (# の行を見分ける)
  let include = false; // #include の後ろの <...> は、文字列の色にする
  TOKEN.lastIndex = 0;
  for (let m = TOKEN.exec(src); m; m = TOKEN.exec(src)) {
    const s = m[0], head = lineHead;
    if (m[7] !== undefined) {
      if (s.includes("\n")) {
        lineHead = true;
        include = false;
        const parts = s.split("\n"), rest = parts.pop()!;
        for (const p of parts) { out.push(p, "\n"); lines.push(out.join("")); out = []; }
        out.push(rest);
      } else out.push(s);
      continue;
    }
    lineHead = false;
    if (m[1] !== undefined) out.push(comment(s));
    else if (m[2] !== undefined) out.push(span("hS", s));
    else if (m[4] !== undefined) out.push(span("hN", s));
    else if (m[5] !== undefined) {
      if (lang === "cpp" && head) { out.push(span("hP", s)); include = s === "#include"; } else out.push(span("hM", s));
    } else if (m[6] !== undefined) {
      const next = src[TOKEN.lastIndex];
      out.push(CONST.has(s) ? span("hN", s) : key.has(s) ? span("hK", s) : type.has(s) ? span("hT", s)
        : next === "(" || (lang === "ir" && next === "#" && /^#\w+\(/.test(src.slice(TOKEN.lastIndex, TOKEN.lastIndex + 40))) ? span("hF", s) : s);
    } else if (include && s === "<") {
      const end = /^[^>\n]*>?/.exec(src.slice(TOKEN.lastIndex, TOKEN.lastIndex + 200))![0];
      TOKEN.lastIndex += end.length;
      out.push(span("hS", s + end));
    } else out.push(esc(s));
  }
  lines.push(out.join(""));
  return lines;
}
