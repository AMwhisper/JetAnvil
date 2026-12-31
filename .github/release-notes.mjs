/** Print the notes of one version from both progress reports. Usage: node .github/release-notes.mjs 0.2.50 */
import { readFileSync } from "node:fs";

const version = process.argv[2];
const repository = "https://github.com/AMwhisper/JetAnvil";

function notes(file) {
  const text = readFileSync(new URL("../docs/" + file, import.meta.url), "utf8");
  const [, title, body] =
    text.match(
      new RegExp("^\\*\\*" + version.replaceAll(".", "\\.") + " · (.+)\\*\\*\\n\\n((?:- .+\\n)+)", "m"),
    ) ?? [];
  if (!title) throw Error("docs/" + file + " has no notes for version " + version + ".");
  // Links are relative to the docs folder of this very version.
  const base = repository + "/blob/v" + version + "/docs/";
  return (
    "### " +
    title +
    "\n\n" +
    body.replace(/\]\((?!https?:)([^)]+)\)/g, (_, link) => "](" + new URL(link, base) + ")")
  );
}

const file = "jetanvil-" + version + ".vsix";
console.log(`${notes("progress.en.md")}
**Install:** download \`${file}\` below, then choose **Extensions → … → Install from VSIX…** in VS Code, or run \`code --install-extension ${file}\`. You need Ubuntu and desktop VS Code 1.150 or later. The [README](${repository}/blob/v${version}/README.md) shows the first steps, and the [progress report](${repository}/blob/v${version}/docs/progress.en.md#recent-versions) lists the versions before this one.

${notes("progress.md")}
**安装：** 下载下面的 \`${file}\`，在 VS Code 选择 **Extensions → … → Install from VSIX…**，或运行 \`code --install-extension ${file}\`。需要 Ubuntu 和桌面版 VS Code 1.150 以上。第一次使用请看 [README](${repository}/blob/v${version}/README.zh-CN.md#图解操作)，更早的版本见[进度报告](${repository}/blob/v${version}/docs/progress.md#最近几版)。`);
