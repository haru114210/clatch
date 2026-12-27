// テストの一時ファイルの置き場所。import するだけで効く (os.tmpdir() と g++ の両方が、ここで決めた場所を使う)。
// ビルドしたものは何 GB にもなるので、Windows でプロジェクトが一時フォルダと別のドライブにあれば、プロジェクトの隣の clatch-tmp に作る (C ドライブを埋めないように)。
import { mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, parse } from "node:path";
import { fileURLToPath } from "node:url";

const project = fileURLToPath(new URL("..", import.meta.url));
if (process.platform === "win32" && parse(project).root.toLowerCase() !== parse(tmpdir()).root.toLowerCase()) {
  const dir = join(project, "..", "clatch-tmp");
  mkdirSync(dir, { recursive: true });
  process.env.TEMP = process.env.TMP = dir;
}
