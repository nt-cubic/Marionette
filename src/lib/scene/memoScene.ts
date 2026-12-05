/**
 * Demo memo-box contents for the browser preview (`?scene=ref`).
 *
 * Mirrors canvas board J ("收纳盒"): one pinned text note from a previous
 * day, then a "today" run of a link, an image and a file. Ages are relative
 * to the moment the module loads so the day buckets always read 置顶 / 今天.
 */
import type { MemoEntry } from "../memos";

const CAMERA_NOTE =
  "相机抖动的曲线参数：振幅 0.35、频率 18、衰减用 easeOutCubic；受击时乘以伤害比例，Boss 战再 ×1.4。";

function todayAt(hour: number, minute: number): string {
  const date = new Date();
  date.setHours(hour, minute, 0, 0);
  return String(date.getTime());
}

function pinnedDate(): string {
  const date = new Date();
  date.setMonth(10, 28);
  date.setHours(9, 0, 0, 0);
  return String(date.getTime());
}

export function sceneMemoEntries(): MemoEntry[] {
  return [
    {
      id: "scene-memo-camera-curve",
      kind: "text",
      title: CAMERA_NOTE,
      content: CAMERA_NOTE,
      createdAt: pinnedDate(),
      tags: ["相机"],
      pinned: true,
    },
    {
      id: "scene-memo-screen-shake",
      kind: "link",
      title: "Screen Shake in Games — a practical guide",
      content: "https://gamedeveloper.com/design/screen-shake",
      createdAt: todayAt(14, 20),
      tags: ["参考"],
    },
    {
      id: "scene-memo-combat-shot",
      kind: "image",
      title: "战斗场景镜头对比.png",
      path: "D:\\Seaside\\Docs\\战斗场景镜头对比.png",
      createdAt: todayAt(14, 2),
    },
    {
      id: "scene-memo-savedata-schema",
      kind: "file",
      title: "SaveData_v3_schema.json",
      path: "D:\\Seaside\\Docs\\SaveData_v3_schema.json",
      size: 18 * 1024,
      createdAt: todayAt(10, 45),
      tags: ["存档"],
    },
  ];
}

/** Cards the canvas shows already picked (link + image). */
export const sceneMemoSelectedIds: readonly string[] = [
  "scene-memo-screen-shake",
  "scene-memo-combat-shot",
];

/** Clock/day strings exactly as the canvas board prints them. */
const SCENE_AGES: Record<string, string> = {
  "scene-memo-camera-curve": "11/28",
  "scene-memo-screen-shake": "14:20",
  "scene-memo-combat-shot": "14:02",
  "scene-memo-savedata-schema": "10:45",
};

export function sceneMemoAge(id: string): string | undefined {
  return SCENE_AGES[id];
}
