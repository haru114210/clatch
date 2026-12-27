// g++ と SDL3 がないときの案内の文。調べるのは toolcheck.cjs。
export interface ToolState { ok: boolean; gpp: string | null; sdl: boolean; platform: string; msys: boolean; gppOffPath: boolean }
export interface ToolStep { title: string; note?: string; cmd?: string }

const PACKAGES = "mingw-w64-ucrt-x86_64-gcc mingw-w64-ucrt-x86_64-sdl3";
export const CMD_MSYS = "winget install -e --id MSYS2.MSYS2";
export const CMD_PACKAGES = `C:\\msys64\\usr\\bin\\bash.exe -lc "pacman -S --needed --noconfirm ${PACKAGES}"`;
export const CMD_PATH = `[Environment]::SetEnvironmentVariable("Path", [Environment]::GetEnvironmentVariable("Path", "User") + ";C:\\msys64\\ucrt64\\bin", "User")`;

export const CMD_APT = "sudo apt install -y g++";

export function toolSummary(t: ToolState): string {
  if (t.ok) return `g++ ${t.gpp} と SDL3 が使えます。このまま実行できます。`;
  if (t.gppOffPath) return "g++ は入っていますが、PATH に入っていないので使えません。";
  if (t.gpp === null) return "g++ が見つかりません。ブロックは組めますが、「▶ 実行」には g++ が必要です。";
  return "SDL3 が見つかりません。画面を使わないプログラムは動きますが、絵をかくものやゲームは動きません。";
}

// 足りないものだけを、上から順に
export function toolSteps(t: ToolState): ToolStep[] {
  if (t.ok) return [];
  if (t.platform === "linux" && t.gpp === null) return [{ title: "g++ を入れる", note: "Ubuntu や Debian のコマンドです。ほかの Linux では、パッケージ管理で g++ (C++20 が使える版) を入れてください。SDL3 は、ふつうの PC (x64) なら CLatch に入っているものを使います。", cmd: CMD_APT }];
  if (t.platform !== "win32") return [{ title: t.gpp === null ? "g++ と SDL3 を入れる" : "SDL3 を入れる", note: "お使いの OS のパッケージ管理で、g++ (C++20 が使える版) と SDL3 の開発用パッケージを入れてください。" }];
  const out: ToolStep[] = [];
  if (!t.msys && !t.gppOffPath) out.push({ title: "MSYS2 を入れる", note: "g++ と SDL3 を入れるための、無料のソフトです。場所は最初のまま (C:\\msys64) にしてください。winget が使えないときは https://www.msys2.org から入れられます。", cmd: CMD_MSYS });
  if (!t.gppOffPath) out.push({ title: "g++ と SDL3 を入れる", note: "数分かかります。404 のエラーが出たら、MSYS2 が古くなっています。スタートメニューの「MSYS2 UCRT64」で pacman -Syu を実行してから、もう一度試してください。", cmd: CMD_PACKAGES });
  if (t.gpp === null) out.push({ title: "g++ の場所を PATH に入れる", note: "1 回だけ実行してください。", cmd: CMD_PATH });
  else out.push({ title: "それでも SDL3 が見つからないとき", note: "MSYS2 とは別の g++ が先に使われています。PATH で C:\\msys64\\ucrt64\\bin をいちばん上にしてください。" });
  if (t.gpp === null) out.push({ title: "エディタを開き直す", note: "PATH の変更は、開き直すと効きます。" });
  return out;
}
