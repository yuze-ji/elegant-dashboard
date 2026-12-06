import { Setting } from "obsidian";
import type { DashboardSettingTab } from "../settings";
import { numberSetting } from "./shared";

export function renderStudySettings(tab: DashboardSettingTab, containerEl: HTMLElement, cn: boolean) {
  const s = tab.plugin.settings;
  const save = async () => {
    await tab.plugin.saveSettings();
    tab.plugin.refreshViews();
  };
  new Setting(containerEl).setName(cn ? "学习监控" : "Study tracking").setHeading();

  new Setting(containerEl)
    .setName(cn ? "课程根目录" : "Courses folder")
    .setDesc(
      cn
        ? "它下面的每个子文件夹算一门课，课程里的子文件夹（或按编号分组的笔记）算章节；进度 = 章节笔记里已勾选的 - [x] 比例"
        : "Each subfolder is a course; its subfolders (or numbered notes) are chapters; progress = share of checked - [x] items"
    )
    .addText((tx) =>
      tx.setValue(s.coursesRoot).onChange(async (v) => {
        s.coursesRoot = v.trim().replace(/\/+$/, "") || "Courses";
        await save();
      })
    );

  new Setting(containerEl)
    .setName(cn ? "记录课程阅读时间" : "Track reading time")
    .setDesc(
      cn
        ? "打开课程笔记时在后台计时：仅在 Obsidian 窗口在前台、且 3 分钟内有键盘/鼠标/滚动操作时计入；只存在本地 data.json"
        : "Counts time with a course note open — only while Obsidian is focused and you've touched the keyboard / mouse in the last 3 minutes; stored locally in data.json"
    )
    .addToggle((tg) =>
      tg.setValue(s.readingTrackEnabled).onChange(async (v) => {
        s.readingTrackEnabled = v;
        await save();
      })
    );

  numberSetting(
    tab,
    containerEl,
    cn ? "冷却天数" : "Cooling after (days)",
    cn ? "课程或章节这么多天没编辑就标为 🧊 冷却中" : "A course / chapter untouched this long is flagged 🧊",
    () => s.courseColdDays,
    (n) => (s.courseColdDays = n),
    1,
    365
  );

  new Setting(containerEl)
    .setName(cn ? "周报文件夹" : "Weekly report folder")
    .addText((tx) =>
      tx.setValue(s.weeklyReportFolder).onChange(async (v) => {
        s.weeklyReportFolder = v.trim().replace(/\/+$/, "") || "学习周报";
        await save();
      })
    );

  new Setting(containerEl)
    .setName(cn ? "自动生成上周周报" : "Auto-generate last week's report")
    .setDesc(
      cn
        ? "每周第一次打开 Obsidian 时生成上一周的周报；也可以用命令「Generate weekly study report」随时生成"
        : "On the first start of a week; or run the “Generate weekly study report” command any time"
    )
    .addToggle((tg) =>
      tg.setValue(s.weeklyReportAuto).onChange(async (v) => {
        s.weeklyReportAuto = v;
        await save();
      })
    );
}
