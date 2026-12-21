import ExcelJS from "exceljs";
import { ID_HOLIDAY_PRESETS } from "@/constants/holidays";
import { translate } from "@/constants/i18n";
import { fmtISO, formatRangeLabel } from "@/engine/calendar";
import { buildTimelineModel, type TaskItem } from "@/engine/layoutModel";
import type { LangCode, ProjectData, StatusKey } from "@/types/timeline";

export interface XlsxExportOptions {
  lang: LangCode;
  showDuration: boolean;
  showStatus: boolean;
  showOwner: boolean;
  showDeps: boolean;
  pageIds: number[];
}

const STATUS_STYLE: Record<
  StatusKey,
  { fill: string; text: string; bar: string }
> = {
  done: { fill: "DCFCE7", text: "166534", bar: "16A34A" },
  inprogress: { fill: "DBEAFE", text: "1E40AF", bar: "2563EB" },
  atrisk: { fill: "FEE2E2", text: "991B1B", bar: "DC2626" },
  notstarted: { fill: "F3F4F6", text: "374151", bar: "94A3B8" },
};

const THIN_BORDER: Partial<ExcelJS.Borders> = {
  top: { style: "thin", color: { argb: "FFE2E8F0" } },
  bottom: { style: "thin", color: { argb: "FFE2E8F0" } },
  left: { style: "thin", color: { argb: "FFE2E8F0" } },
  right: { style: "thin", color: { argb: "FFE2E8F0" } },
};

function colLetter(colNumber: number): string {
  let n = colNumber;
  let out = "";
  while (n > 0) {
    const rem = (n - 1) % 26;
    out = String.fromCharCode(65 + rem) + out;
    n = Math.floor((n - 1) / 26);
  }
  return out;
}

function toExcelDate(d: Date): Date {
  return new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()));
}

function isoToExcelDate(iso: string): Date {
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(Date.UTC(y, (m || 1) - 1, d || 1));
}

function isStandardMonFri(workDays: number[]): boolean {
  if (workDays.length !== 5) return false;
  const set = new Set(workDays);
  return set.has(1) && set.has(2) && set.has(3) && set.has(4) && set.has(5);
}

/**
 * Builds Excel 7-char weekend mask (Mon..Sun, '1'=off, '0'=workday) for WORKDAY.INTL.
 */
function excelWeekendMask(workDays: number[]): string {
  const set = new Set(workDays);
  // Excel mask order: Mon(1), Tue(2), Wed(3), Thu(4), Fri(5), Sat(6), Sun(0)
  return [1, 2, 3, 4, 5, 6, 0].map((wd) => (set.has(wd) ? "0" : "1")).join("");
}

function workdayExpr(
  baseDateExpr: string,
  daysExpr: string,
  holidayRange: string,
  workDays: number[]
): string {
  if (isStandardMonFri(workDays)) {
    return `WORKDAY(${baseDateExpr},${daysExpr},${holidayRange})`;
  }
  return `WORKDAY.INTL(${baseDateExpr},${daysExpr},"${excelWeekendMask(workDays)}",${holidayRange})`;
}

function networkdaysExpr(
  startExpr: string,
  endExpr: string,
  holidayRange: string,
  workDays: number[]
): string {
  if (isStandardMonFri(workDays)) {
    return `NETWORKDAYS(${startExpr},${endExpr},${holidayRange})`;
  }
  return `NETWORKDAYS.INTL(${startExpr},${endExpr},"${excelWeekendMask(workDays)}",${holidayRange})`;
}

function isWorkdayDate(
  d: Date,
  workDaysSet: Set<number>,
  holidaySet: Set<string>
): boolean {
  if (!workDaysSet.has(d.getDay())) return false;
  return !holidaySet.has(fmtISO(d));
}

/**
 * Counts signed working-day steps from `fromDate` to `toDate` so that
 * WORKDAY(fromDate, steps, holidays) reproduces `toDate`.
 */
function workingDaySteps(
  fromDate: Date,
  toDate: Date,
  workDaysSet: Set<number>,
  holidaySet: Set<string>
): number {
  const a = new Date(fromDate.getFullYear(), fromDate.getMonth(), fromDate.getDate());
  const b = new Date(toDate.getFullYear(), toDate.getMonth(), toDate.getDate());
  const diffMs = b.getTime() - a.getTime();
  if (diffMs === 0) return 0;

  const dir = diffMs > 0 ? 1 : -1;
  let steps = 0;
  const cur = new Date(a);
  let guard = 0;
  while (cur.getTime() !== b.getTime() && guard < 1500) {
    cur.setDate(cur.getDate() + dir);
    if (isWorkdayDate(cur, workDaysSet, holidaySet)) {
      steps += dir;
    }
    guard++;
  }
  return steps;
}

function uniqueSheetName(raw: string, used: Set<string>): string {
  const cleaned =
    (raw || "Timeline")
      .replace(/[\\/*?:[\]]/g, " ")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 31) || "Timeline";

  if (!used.has(cleaned)) {
    used.add(cleaned);
    return cleaned;
  }
  for (let i = 2; i < 100; i++) {
    const suffix = ` (${i})`;
    const candidate = `${cleaned.slice(0, 31 - suffix.length)}${suffix}`;
    if (!used.has(candidate)) {
      used.add(candidate);
      return candidate;
    }
  }
  return `Sheet_${used.size + 1}`;
}

function formatDeps(
  item: TaskItem,
  byIdName: Map<string, string>
): string {
  return (item.row.deps || [])
    .map((d) => `[${d.type}] ${byIdName.get(d.id) || d.id}`)
    .join("; ");
}

interface MergedHoliday {
  date: string;
  name: string;
  kind: string;
}

function collectMergedHolidays(
  project: ProjectData,
  pages: ProjectData["pages"],
  lang: LangCode
): MergedHoliday[] {
  const byDate = new Map<string, MergedHoliday>();

  // Always include official Indonesian national holidays & cuti bersama for 2026 & 2027
  for (const h of ID_HOLIDAY_PRESETS) {
    byDate.set(h.d, {
      date: h.d,
      name: h.n,
      kind:
        h.k === "nasional"
          ? lang === "en"
            ? "National Holiday"
            : "Libur Nasional"
          : lang === "en"
            ? "Joint Leave"
            : "Cuti Bersama",
    });
  }

  // Merge custom holidays configured on exported pages
  for (const page of pages) {
    for (const h of page.holidays || []) {
      if (!h.date || !/^\d{4}-\d{2}-\d{2}$/.test(h.date)) continue;
      if (!byDate.has(h.date)) {
        byDate.set(h.date, {
          date: h.date,
          name: h.name || (lang === "en" ? "Custom Holiday" : "Libur Tambahan"),
          kind: lang === "en" ? "Custom" : "Kustom",
        });
      }
    }
  }

  return Array.from(byDate.values()).sort((a, b) =>
    a.date.localeCompare(b.date)
  );
}

/**
 * Builds an interactive ExcelJS Workbook where:
 * - Sheet "Hari Libur" / "Holidays" stores official 2026–2027 Indonesian holidays + custom holidays.
 * - Each timeline sheet uses live WORKDAY / NETWORKDAYS formulas so editing Start Date or Duration (HK)
 *   automatically recalculates End Date, cascades dependent/subsequent tasks below, and skips weekends & holidays.
 * - Start Date cells enforce workday-only Data Validation (rejects weekends & 2026–2027 holidays).
 * - Gantt chart bars update dynamically via Conditional Formatting referencing hidden column date bounds.
 */
export function buildProjectXlsxWorkbook(
  project: ProjectData,
  opts: XlsxExportOptions
): ExcelJS.Workbook {
  const { lang, showStatus, showOwner, showDeps, pageIds } = opts;
  const targetPages = project.pages.filter((p) => pageIds.includes(p.id));
  const pages = targetPages.length > 0 ? targetPages : project.pages;

  const workbook = new ExcelJS.Workbook();
  workbook.creator = "Timeline Builder Online";
  workbook.created = new Date();
  workbook.calcProperties.fullCalcOnLoad = true;

  const usedNames = new Set<string>();

  // 1. Holidays sheet (2026 & 2027 Indonesian national holidays + custom holidays)
  const holidaySheetName = uniqueSheetName(
    lang === "en" ? "Holidays 2026-2027" : "Hari Libur 2026-2027",
    usedNames
  );
  const holidays = collectMergedHolidays(project, pages, lang);
  const holidaySet = new Set(holidays.map((h) => h.date));
  const hs = workbook.addWorksheet(holidaySheetName);
  hs.getColumn(1).width = 14;
  hs.getColumn(2).width = 42;
  hs.getColumn(3).width = 18;

  const hHeader = hs.addRow(
    lang === "en"
      ? ["Date", "Holiday Name", "Category"]
      : ["Tanggal", "Nama Hari Libur", "Kategori"]
  );
  hHeader.height = 20;
  hHeader.eachCell((cell) => {
    cell.fill = {
      type: "pattern",
      pattern: "solid",
      fgColor: { argb: "FF7C2D12" },
    };
    cell.font = {
      name: "Calibri",
      size: 10,
      bold: true,
      color: { argb: "FFFFFFFF" },
    };
    cell.alignment = { vertical: "middle", horizontal: "center" };
    cell.border = THIN_BORDER;
  });

  for (const h of holidays) {
    const row = hs.addRow([isoToExcelDate(h.date), h.name, h.kind]);
    row.getCell(1).numFmt = "yyyy-mm-dd";
    row.getCell(1).alignment = { horizontal: "center", vertical: "middle" };
    row.eachCell((cell) => {
      cell.font = { name: "Calibri", size: 9.5, color: { argb: "FF1E293B" } };
      cell.border = THIN_BORDER;
    });
  }

  const lastHolidayRow = Math.max(2, holidays.length + 1);
  const holidayRange = `'${holidaySheetName}'!$A$2:$A$${lastHolidayRow}`;

  const allTableRows: (string | number | Date)[][] = [];

  // 2. Per-page interactive Gantt Chart sheets
  for (const page of pages) {
    const model = buildTimelineModel(page, project.mode, lang);
    const byIdName = new Map(page.rows.map((r) => [r.id, r.name]));
    const workDays =
      page.workDays && page.workDays.length > 0
        ? page.workDays
        : [1, 2, 3, 4, 5];
    const workDaysSet = new Set(workDays);

    const sheetName = uniqueSheetName(page.name || page.title, usedNames);
    const ws = workbook.addWorksheet(sheetName, {
      views: [{ showGridLines: true }],
    });

    // Always include Start, End, and HK (WD) so live WORKDAY & cascade formulas work transparently
    const metaCols: { key: string; header: string; width: number }[] = [
      {
        key: "task",
        header: lang === "en" ? "Group / Task" : "Grup / Task",
        width: 34,
      },
    ];
    if (showOwner) {
      metaCols.push({ key: "owner", header: "PIC", width: 16 });
    }
    metaCols.push(
      { key: "start", header: lang === "en" ? "Start" : "Mulai", width: 13 },
      { key: "end", header: lang === "en" ? "End" : "Selesai", width: 13 },
      { key: "hk", header: lang === "en" ? "WD" : "HK", width: 8 },
      { key: "prog", header: "Progress", width: 10 }
    );
    if (showStatus) {
      metaCols.push({ key: "status", header: "Status", width: 17 });
    }
    if (showDeps) {
      metaCols.push({
        key: "deps",
        header: lang === "en" ? "Dependencies" : "Dependensi",
        width: 22,
      });
    }

    const colIdxByKey = new Map<string, number>();
    metaCols.forEach((c, idx) => {
      colIdxByKey.set(c.key, idx + 1);
      ws.getColumn(idx + 1).width = c.width;
    });

    const metaCount = metaCols.length;
    const totalCols = metaCount + model.cols.length;

    const startColL = colLetter(colIdxByKey.get("start")!);
    const endColL = colLetter(colIdxByKey.get("end")!);
    const hkColL = colLetter(colIdxByKey.get("hk")!);
    const progColL = colLetter(colIdxByKey.get("prog")!);
    const statusColIdx = colIdxByKey.get("status");
    const statusColL = statusColIdx ? colLetter(statusColIdx) : null;

    for (let i = 0; i < model.cols.length; i++) {
      ws.getColumn(metaCount + i + 1).width =
        project.mode === "day" || project.mode === "3day" ? 4.5 : 5.2;
    }

    // Row 1: Title
    const titleText = page.title || project.name || "Timeline Project";
    const r1 = ws.getRow(1);
    r1.height = 24;
    r1.getCell(1).value = titleText;
    r1.getCell(1).font = {
      name: "Calibri",
      size: 14,
      bold: true,
      color: { argb: "FF7C2D12" },
    };
    if (totalCols > 1) {
      ws.mergeCells(1, 1, 1, Math.min(totalCols, metaCount + 6));
    }

    // Row 2: Subtitle + Interactive formula hint
    const subParts = [
      page.subtitle,
      page.tgt,
      lang === "en"
        ? "Dynamic Gantt: edit Start or WD (auto-skips weekends & 2026–2027 national holidays)"
        : "Gantt Dinamis: ubah Mulai atau HK (otomatis melewati akhir pekan & libur nasional 2026–2027)",
    ].filter(Boolean);
    const r2 = ws.getRow(2);
    r2.height = 18;
    r2.getCell(1).value = subParts.join("  •  ");
    r2.getCell(1).font = {
      name: "Calibri",
      size: 9.5,
      italic: true,
      color: { argb: "FF64748B" },
    };
    if (totalCols > 1) {
      ws.mergeCells(2, 1, 2, Math.min(totalCols, metaCount + 8));
    }

    // Row 3 & Row 4 (HIDDEN): Exact column Start Date (ds) and End Date (de) for live Conditional Formatting
    const colStartDateRow = ws.getRow(3);
    const colEndDateRow = ws.getRow(4);
    colStartDateRow.hidden = true;
    colEndDateRow.hidden = true;
    model.cols.forEach((col, i) => {
      const c1 = colStartDateRow.getCell(metaCount + i + 1);
      const c2 = colEndDateRow.getCell(metaCount + i + 1);
      c1.value = toExcelDate(col.ds);
      c1.numFmt = "yyyy-mm-dd";
      c2.value = toExcelDate(col.de);
      c2.numFmt = "yyyy-mm-dd";
    });

    // Row 5 & 6: Visible Month & Column headers
    const headerRowMonth = ws.getRow(5);
    const headerRowCol = ws.getRow(6);
    headerRowMonth.height = 20;
    headerRowCol.height = 20;

    metaCols.forEach((mc, idx) => {
      const colNum = idx + 1;
      const topCell = headerRowMonth.getCell(colNum);
      const botCell = headerRowCol.getCell(colNum);
      topCell.value = mc.header;
      ws.mergeCells(5, colNum, 6, colNum);
      for (const cell of [topCell, botCell]) {
        cell.fill = {
          type: "pattern",
          pattern: "solid",
          fgColor: { argb: "FF7C2D12" },
        };
        cell.font = {
          name: "Calibri",
          size: 10,
          bold: true,
          color: { argb: "FFFFFFFF" },
        };
        cell.alignment = {
          vertical: "middle",
          horizontal: idx === 0 ? "left" : "center",
        };
        cell.border = THIN_BORDER;
      }
    });

    // Month Group merged headers (Row 5)
    for (const mg of model.monthGroups) {
      const startCol = metaCount + mg.i0 + 1;
      const endCol = metaCount + mg.i0 + mg.n;
      const cell = headerRowMonth.getCell(startCol);
      cell.value = mg.label;
      if (endCol > startCol) {
        ws.mergeCells(5, startCol, 5, endCol);
      }
      for (let c = startCol; c <= endCol; c++) {
        const mc = headerRowMonth.getCell(c);
        mc.fill = {
          type: "pattern",
          pattern: "solid",
          fgColor: { argb: "FF9A3412" },
        };
        mc.font = {
          name: "Calibri",
          size: 9.5,
          bold: true,
          color: { argb: "FFFFFFFF" },
        };
        mc.alignment = { vertical: "middle", horizontal: "center" };
        mc.border = THIN_BORDER;
      }
    }

    // Sub-column headers (Row 6)
    const todayColIdx = model.tu != null ? Math.floor(model.tu) : -1;
    model.cols.forEach((col, i) => {
      const cell = headerRowCol.getCell(metaCount + i + 1);
      cell.value = col.label;
      const isToday = i === todayColIdx;
      cell.fill = {
        type: "pattern",
        pattern: "solid",
        fgColor: {
          argb: isToday
            ? "FFEA580C"
            : col.hasHoliday
              ? "FFFEE2E2"
              : col.off
                ? "FFE2E8F0"
                : "FFFFF7ED",
        },
      };
      cell.font = {
        name: "Calibri",
        size: 9,
        bold: true,
        color: { argb: isToday ? "FFFFFFFF" : "FF7C2D12" },
      };
      cell.alignment = { vertical: "middle", horizontal: "center" };
      cell.border = THIN_BORDER;
    });

    // Freeze metadata columns and header rows
    ws.views = [
      {
        state: "frozen",
        xSplit: metaCount,
        ySplit: 6,
        showGridLines: true,
      },
    ];

    // Pre-map each item's Excel row number so dependencies & group rollups can reference exact rows
    const firstDataRow = 7;
    const rowNumberById = new Map<string, number>();
    const groupChildRows = new Map<string, number[]>();
    let currentGroupId: string | null = null;

    model.items.forEach((item, idx) => {
      const rNum = firstDataRow + idx;
      rowNumberById.set(item.row.id, rNum);
      if (item.kind === "group") {
        currentGroupId = item.row.id;
        groupChildRows.set(currentGroupId, []);
      } else if (currentGroupId) {
        groupChildRows.get(currentGroupId)?.push(rNum);
      }
    });

    let prevTaskMeta: { rowNum: number; sd: Date; ed: Date } | null = null;

    // Data rows starting at row 7
    model.items.forEach((item, idx) => {
      const rNum = firstDataRow + idx;
      const r = ws.getRow(rNum);
      r.height = item.kind === "group" ? 21 : 20;

      if (item.kind === "group") {
        const childRows = groupChildRows.get(item.row.id) || [];
        const firstChild = childRows[0];
        const lastChild = childRows[childRows.length - 1];

        metaCols.forEach((mc, cIdx) => {
          const cell = r.getCell(cIdx + 1);
          if (mc.key === "task") {
            cell.value = item.row.name;
          } else if (mc.key === "start" && firstChild && lastChild) {
            cell.value = {
              formula: `MIN(${startColL}${firstChild}:${startColL}${lastChild})`,
              result: item.sd ? toExcelDate(item.sd) : undefined,
            };
            cell.numFmt = "yyyy-mm-dd";
          } else if (mc.key === "end" && firstChild && lastChild) {
            cell.value = {
              formula: `MAX(${endColL}${firstChild}:${endColL}${lastChild})`,
              result: item.ed ? toExcelDate(item.ed) : undefined,
            };
            cell.numFmt = "yyyy-mm-dd";
          } else if (mc.key === "hk" && firstChild && lastChild) {
            cell.value = {
              formula: `IF(AND(ISNUMBER(${startColL}${rNum}),ISNUMBER(${endColL}${rNum})),${networkdaysExpr(`${startColL}${rNum}`, `${endColL}${rNum}`, holidayRange, workDays)},"")`,
            };
            cell.numFmt = "0";
          } else if (mc.key === "prog" && firstChild && lastChild) {
            cell.value = {
              formula: `AVERAGE(${progColL}${firstChild}:${progColL}${lastChild})`,
              result: item.prog != null ? item.prog / 100 : undefined,
            };
            cell.numFmt = "0%";
          } else {
            cell.value = "";
          }

          cell.fill = {
            type: "pattern",
            pattern: "solid",
            fgColor: { argb: "FFF1F5F9" },
          };
          cell.font = {
            name: "Calibri",
            size: 10,
            bold: true,
            color: { argb: "FF0F172A" },
          };
          cell.alignment = {
            vertical: "middle",
            horizontal: cIdx === 0 ? "left" : "center",
          };
          cell.border = THIN_BORDER;
        });

        // Base grid cells for group row (Conditional Formatting paints the dynamic rollup bar)
        for (let i = 0; i < model.cols.length; i++) {
          const cell = r.getCell(metaCount + i + 1);
          cell.fill = {
            type: "pattern",
            pattern: "solid",
            fgColor: { argb: "FFF1F5F9" },
          };
          cell.border = THIN_BORDER;
        }
      } else {
        const depsStr = formatDeps(item, byIdName);
        const statusLabel = translate(lang, `st.${item.st}.label`);
        const stStyle = STATUS_STYLE[item.st];
        const hkVal = Math.max(1, item.hk || 1);

        // Compute dynamic Start Date formula (explicit deps first, then sequential cascade from previous task)
        let startFormula: string | null = null;
        if (item.bd) {
          const depExprs: string[] = [];
          for (const dep of item.row.deps || []) {
            const pRow = rowNumberById.get(dep.id);
            const pModel = model.byId.get(dep.id);
            if (!pRow || !pModel || pModel.kind !== "task" || !pModel.bd) {
              continue;
            }
            if (dep.type === "FS") {
              const gap = Math.max(
                1,
                workingDaySteps(pModel.bd.ed, item.bd.sd, workDaysSet, holidaySet)
              );
              depExprs.push(
                workdayExpr(`${endColL}${pRow}`, String(gap), holidayRange, workDays)
              );
            } else if (dep.type === "SS") {
              const lag = workingDaySteps(
                pModel.bd.sd,
                item.bd.sd,
                workDaysSet,
                holidaySet
              );
              depExprs.push(
                lag === 0
                  ? `${startColL}${pRow}`
                  : workdayExpr(`${startColL}${pRow}`, String(lag), holidayRange, workDays)
              );
            } else if (dep.type === "FF") {
              depExprs.push(
                workdayExpr(
                  `${endColL}${pRow}`,
                  `-(MAX(1,${hkColL}${rNum})-1)`,
                  holidayRange,
                  workDays
                )
              );
            } else if (dep.type === "SF") {
              depExprs.push(
                workdayExpr(
                  `${startColL}${pRow}`,
                  `-(MAX(1,${hkColL}${rNum})-1)`,
                  holidayRange,
                  workDays
                )
              );
            }
          }

          if (depExprs.length === 1) {
            startFormula = depExprs[0];
          } else if (depExprs.length > 1) {
            startFormula = `MAX(${depExprs.join(",")})`;
          } else if (prevTaskMeta) {
            // Sequential cascade: keep relative working-day offset from previous task above
            if (item.bd.sd.getTime() > prevTaskMeta.ed.getTime()) {
              const gap = Math.max(
                1,
                workingDaySteps(prevTaskMeta.ed, item.bd.sd, workDaysSet, holidaySet)
              );
              startFormula = workdayExpr(
                `${endColL}${prevTaskMeta.rowNum}`,
                String(gap),
                holidayRange,
                workDays
              );
            } else if (item.bd.sd.getTime() >= prevTaskMeta.sd.getTime()) {
              const lag = workingDaySteps(
                prevTaskMeta.sd,
                item.bd.sd,
                workDaysSet,
                holidaySet
              );
              startFormula =
                lag === 0
                  ? `${startColL}${prevTaskMeta.rowNum}`
                  : workdayExpr(
                      `${startColL}${prevTaskMeta.rowNum}`,
                      String(lag),
                      holidayRange,
                      workDays
                    );
            }
          }
        }

        metaCols.forEach((mc, cIdx) => {
          const cell = r.getCell(cIdx + 1);
          cell.border = THIN_BORDER;
          cell.alignment = {
            vertical: "middle",
            horizontal:
              mc.key === "task" || mc.key === "deps" ? "left" : "center",
          };

          if (mc.key === "task") {
            cell.value = `  ${item.ms ? "★ " : ""}${item.row.name}`;
          } else if (mc.key === "owner") {
            cell.value = item.row.owner || "";
          } else if (mc.key === "start") {
            if (item.bd) {
              cell.value = startFormula
                ? { formula: startFormula, result: toExcelDate(item.bd.sd) }
                : toExcelDate(item.bd.sd);
              cell.numFmt = "yyyy-mm-dd";
            } else {
              cell.value = "";
            }
            // Enforce workday-only input (rejects weekends & 2026–2027 national holidays)
            cell.dataValidation = {
              type: "custom",
              allowBlank: true,
              formulae: [
                `${networkdaysExpr(`${startColL}${rNum}`, `${startColL}${rNum}`, holidayRange, workDays)}=1`,
              ],
              showErrorMessage: true,
              errorStyle: "stop",
              errorTitle:
                lang === "en" ? "Non-Working Day" : "Bukan Hari Kerja",
              error:
                lang === "en"
                  ? "Please enter a valid working day (excludes weekends and 2026–2027 national holidays)."
                  : "Tanggal jatuh pada akhir pekan atau hari libur nasional 2026–2027. Silakan pilih hari kerja.",
            };
          } else if (mc.key === "end") {
            if (item.bd) {
              cell.value = {
                formula: `IF(ISNUMBER(${startColL}${rNum}),${workdayExpr(`${startColL}${rNum}-1`, `MAX(1,${hkColL}${rNum})`, holidayRange, workDays)},"")`,
                result: toExcelDate(item.bd.ed),
              };
              cell.numFmt = "yyyy-mm-dd";
            } else {
              cell.value = "";
            }
          } else if (mc.key === "hk") {
            cell.value = hkVal;
            cell.numFmt = "0";
          } else if (mc.key === "prog") {
            cell.value = (item.prog || 0) / 100;
            cell.numFmt = "0%";
          } else if (mc.key === "status") {
            cell.value = statusLabel;
          } else if (mc.key === "deps") {
            cell.value = depsStr;
          }

          if (mc.key === "status") {
            cell.fill = {
              type: "pattern",
              pattern: "solid",
              fgColor: { argb: `FF${stStyle.fill}` },
            };
            cell.font = {
              name: "Calibri",
              size: 9.5,
              bold: true,
              color: { argb: `FF${stStyle.text}` },
            };
          } else {
            cell.fill = {
              type: "pattern",
              pattern: "solid",
              fgColor: { argb: "FFFFFFFF" },
            };
            cell.font = {
              name: "Calibri",
              size: 9.5,
              color: { argb: "FF1E293B" },
            };
          }
        });

        // Base Gantt grid cells (light holiday/weekend tint only; Conditional Formatting paints active bars live)
        for (let i = 0; i < model.cols.length; i++) {
          const col = model.cols[i];
          const gridColNum = metaCount + i + 1;
          const gridColL = colLetter(gridColNum);
          const cell = r.getCell(gridColNum);

          if (item.ms) {
            const isStartCol =
              item.bd != null &&
              item.bd.sd.getTime() >= col.ds.getTime() &&
              item.bd.sd.getTime() <= col.de.getTime();
            cell.value = {
              formula: `IF(AND(ISNUMBER($${startColL}${rNum}),$${startColL}${rNum}>=${gridColL}$3,$${startColL}${rNum}<=${gridColL}$4),"★","")`,
              result: isStartCol ? "★" : "",
            };
            cell.alignment = { vertical: "middle", horizontal: "center" };
            cell.font = {
              name: "Calibri",
              size: 10,
              bold: true,
              color: { argb: "FFFFFFFF" },
            };
          }

          if (col.hasHoliday) {
            cell.fill = {
              type: "pattern",
              pattern: "solid",
              fgColor: { argb: "FFFEF2F2" },
            };
          } else if (col.off) {
            cell.fill = {
              type: "pattern",
              pattern: "solid",
              fgColor: { argb: "FFF8FAFC" },
            };
          }
          cell.border = THIN_BORDER;
        }

        if (item.bd) {
          prevTaskMeta = { rowNum: rNum, sd: item.bd.sd, ed: item.bd.ed };
        }

        allTableRows.push([
          page.name,
          item.group?.row.name || "",
          item.row.name,
          item.row.owner || "",
          item.bd ? formatRangeLabel(item.bd, lang) : "",
          item.bd ? toExcelDate(item.bd.sd) : "",
          item.bd ? toExcelDate(item.bd.ed) : "",
          hkVal,
          item.prog,
          statusLabel,
          item.ms ? (lang === "en" ? "Yes" : "Ya") : "",
          depsStr,
          item.baseBd ? toExcelDate(item.baseBd.ed) : "",
        ]);
      }
    });

    // Dynamic Conditional Formatting for Gantt Grid (bars automatically move/resize when Start or End changes!)
    const lastDataRow = firstDataRow + model.items.length - 1;
    if (model.items.length > 0 && model.cols.length > 0) {
      const firstGridL = colLetter(metaCount + 1);
      const lastGridL = colLetter(totalCols);
      const gridRef = `${firstGridL}${firstDataRow}:${lastGridL}${lastDataRow}`;
      const overlap = `AND(ISNUMBER($${startColL}${firstDataRow}),ISNUMBER($${endColL}${firstDataRow}),$${startColL}${firstDataRow}<=${firstGridL}$4,$${endColL}${firstDataRow}>=${firstGridL}$3)`;

      const cfRules: ExcelJS.ConditionalFormattingRule[] = [
        // 1. Milestone bar (gold)
        {
          type: "expression",
          priority: 1,
          formulae: [
            `AND(${overlap},LEFT(TRIM($A${firstDataRow}),1)="★")`,
          ],
          style: {
            fill: {
              type: "pattern",
              pattern: "solid",
              fgColor: { argb: "FFF59E0B" },
              bgColor: { argb: "FFF59E0B" },
            },
            font: { color: { argb: "FFFFFFFF" }, bold: true },
          },
        },
      ];

      if (statusColL) {
        const doneLabel = translate(lang, "st.done.label");
        const inProgLabel = translate(lang, "st.inprogress.label");
        const atRiskLabel = translate(lang, "st.atrisk.label");
        const notStartedLabel = translate(lang, "st.notstarted.label");

        cfRules.push(
          // 2. Done / On-track (green)
          {
            type: "expression",
            priority: 2,
            formulae: [
              `AND(${overlap},$${statusColL}${firstDataRow}="${doneLabel}")`,
            ],
            style: {
              fill: {
                type: "pattern",
                pattern: "solid",
                fgColor: { argb: `FF${STATUS_STYLE.done.bar}` },
                bgColor: { argb: `FF${STATUS_STYLE.done.bar}` },
              },
            },
          },
          // 3. In Progress (blue)
          {
            type: "expression",
            priority: 3,
            formulae: [
              `AND(${overlap},$${statusColL}${firstDataRow}="${inProgLabel}")`,
            ],
            style: {
              fill: {
                type: "pattern",
                pattern: "solid",
                fgColor: { argb: `FF${STATUS_STYLE.inprogress.bar}` },
                bgColor: { argb: `FF${STATUS_STYLE.inprogress.bar}` },
              },
            },
          },
          // 4. At Risk (red)
          {
            type: "expression",
            priority: 4,
            formulae: [
              `AND(${overlap},$${statusColL}${firstDataRow}="${atRiskLabel}")`,
            ],
            style: {
              fill: {
                type: "pattern",
                pattern: "solid",
                fgColor: { argb: `FF${STATUS_STYLE.atrisk.bar}` },
                bgColor: { argb: `FF${STATUS_STYLE.atrisk.bar}` },
              },
            },
          },
          // 5. Not Started (slate)
          {
            type: "expression",
            priority: 5,
            formulae: [
              `AND(${overlap},$${statusColL}${firstDataRow}="${notStartedLabel}")`,
            ],
            style: {
              fill: {
                type: "pattern",
                pattern: "solid",
                fgColor: { argb: `FF${STATUS_STYLE.notstarted.bar}` },
                bgColor: { argb: `FF${STATUS_STYLE.notstarted.bar}` },
              },
            },
          },
          // 6. Group rollup bar (status cell is blank on group rows)
          {
            type: "expression",
            priority: 6,
            formulae: [
              `AND(${overlap},$${statusColL}${firstDataRow}="")`,
            ],
            style: {
              fill: {
                type: "pattern",
                pattern: "solid",
                fgColor: { argb: "FFCBD5E1" },
                bgColor: { argb: "FFCBD5E1" },
              },
            },
          }
        );
      } else {
        // Fallback when Status column is hidden: default blue bar for tasks / slate for groups
        cfRules.push(
          {
            type: "expression",
            priority: 2,
            formulae: [
              `AND(${overlap},LEFT($A${firstDataRow},2)="  ")`,
            ],
            style: {
              fill: {
                type: "pattern",
                pattern: "solid",
                fgColor: { argb: `FF${STATUS_STYLE.inprogress.bar}` },
                bgColor: { argb: `FF${STATUS_STYLE.inprogress.bar}` },
              },
            },
          },
          {
            type: "expression",
            priority: 3,
            formulae: [overlap],
            style: {
              fill: {
                type: "pattern",
                pattern: "solid",
                fgColor: { argb: "FFCBD5E1" },
                bgColor: { argb: "FFCBD5E1" },
              },
            },
          }
        );
      }

      ws.addConditionalFormatting({
        ref: gridRef,
        rules: cfRules,
      });
    }
  }

  // 3. Consolidated native Excel Table sheet (for filtering / sorting / pivot)
  const tableSheetName = uniqueSheetName(
    lang === "en" ? "Task Table" : "Data Tabel",
    usedNames
  );
  const ts = workbook.addWorksheet(tableSheetName);
  const tableHeaders =
    lang === "en"
      ? [
          "Slide",
          "Group",
          "Task",
          "PIC",
          "Period",
          "Start Date",
          "End Date",
          "Duration (WD)",
          "Progress (%)",
          "Status",
          "Milestone",
          "Dependencies",
          "Baseline End",
        ]
      : [
          "Halaman",
          "Grup",
          "Task",
          "PIC",
          "Periode",
          "Tanggal Mulai",
          "Tanggal Selesai",
          "Durasi (HK)",
          "Progress (%)",
          "Status",
          "Milestone",
          "Dependensi",
          "Target Baseline",
        ];

  const tableWidths = [16, 22, 34, 16, 20, 14, 14, 13, 13, 16, 11, 24, 15];
  tableWidths.forEach((w, idx) => {
    ts.getColumn(idx + 1).width = w;
  });

  if (allTableRows.length > 0) {
    ts.addTable({
      name: "TimelineTasks",
      ref: "A1",
      headerRow: true,
      totalsRow: false,
      style: {
        theme: "TableStyleMedium2",
        showRowStripes: true,
      },
      columns: tableHeaders.map((name) => ({ name, filterButton: true })),
      rows: allTableRows,
    });
    // Format date columns (F, G, M) as yyyy-mm-dd
    for (let r = 2; r <= allTableRows.length + 1; r++) {
      for (const colIdx of [6, 7, 13]) {
        const cell = ts.getRow(r).getCell(colIdx);
        if (cell.value instanceof Date) {
          cell.numFmt = "yyyy-mm-dd";
        }
      }
    }
  } else {
    const hdr = ts.addRow(tableHeaders);
    hdr.font = { bold: true };
  }

  return workbook;
}

/**
 * Exports selected pages to a dynamic, formula-driven Excel (.xlsx) workbook.
 */
export async function exportProjectToXlsx(
  project: ProjectData,
  opts: XlsxExportOptions,
  fileName = "timeline.xlsx"
): Promise<void> {
  const workbook = buildProjectXlsxWorkbook(project, opts);
  const buffer = await workbook.xlsx.writeBuffer();
  const blob = new Blob([buffer], {
    type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = fileName;
  link.click();
  URL.revokeObjectURL(url);
}
