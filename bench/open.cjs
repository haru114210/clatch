// 速さを測るときだけの開き方 (editor.ts が使う)。ふだんの設定と自動保存には触らず、窓は画面の外に出し、ファイルを選ぶ画面は決めた答えを返す。
const { app, dialog } = require("electron");
app.setPath("appData", process.env.B_DATA);
app.setPath("userData", process.env.B_DATA);
dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [process.env.B_OPEN] });
dialog.showSaveDialog = async () => ({ canceled: true });
dialog.showMessageBox = async () => ({ response: 0, checkboxChecked: false });
for (const s of ["disable-backgrounding-occluded-windows", "disable-renderer-backgrounding"]) app.commandLine.appendSwitch(s);
app.commandLine.appendSwitch("disable-features", "CalculateNativeWinOcclusion");
app.on("browser-window-created", (_e, w) => { w.setPosition(-6000, 0); w.setSkipTaskbar(true); w.blur(); });
